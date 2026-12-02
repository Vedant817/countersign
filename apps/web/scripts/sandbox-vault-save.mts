/**
 * Save a real PayPal sandbox wallet using credentials from the environment.
 * Run from the repository root with node --env-file=.env.local and tsx.
 * BASE_URL defaults to http://127.0.0.1:3100; the browser is visible by default.
 * Screenshots are local evidence under the OS temporary directory.
 */
import { mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { chromium, request, type Locator, type Page } from '@playwright/test'
import { desc, eq } from 'drizzle-orm'

import { BUYER, closeDb, db, findUserByEmail, paypalWallets } from '@countersign/db'

const baseUrl = (process.env['BASE_URL'] ?? 'http://127.0.0.1:3100').replace(/\/+$/, '')
const buyerEmail = process.env['BUYER_EMAIL'] ?? BUYER.email
const buyerPassword = process.env['BUYER_PASSWORD'] ?? ''
const paypalBuyerEmail = process.env['PAYPAL_BUYER_EMAIL'] ?? ''
const paypalBuyerPassword = process.env['PAYPAL_BUYER_PASSWORD'] ?? ''
/** A human has to watch this run, so headed is the default and headless needs an explicit opt-out. */
const headed = process.env['HEADED'] !== '0' && process.env['HEADED'] !== 'false'
/** PayPal's own budget: the email page and the consent page both load slowly on a cold sandbox. */
const STEP_TIMEOUT_MS = 60_000
const SHOTS_DIR = path.join(
  os.tmpdir(),
  'countersign-vault-save',
  new Date().toISOString().replace(/[:.]/g, '-'),
)

interface Shot {
  readonly step: string
  readonly file: string
}

const shots: Shot[] = []
let currentPage: Page | null = null
let currentStep = 'init'
const runStartedAt = Date.now()
let paypalResponse: { status: number; debugId: string | null; url: string } | undefined

function step(page: Page, name: string): void {
  currentStep = name
  console.info(`STEP: ${name} URL: ${where(page)}`)
}

function redact(value: string): string {
  for (const secret of [
    buyerPassword,
    paypalBuyerEmail,
    paypalBuyerPassword,
    process.env['DATABASE_URL'],
  ]) {
    if (secret) value = value.split(secret).join('[redacted]')
  }
  return value.replace(/https?:\/\/[^\s"'<>]+/g, (raw) => {
    try {
      const url = new URL(raw)
      return url.origin + url.pathname
    } catch {
      return '[redacted URL]'
    }
  })
}

async function shot(page: Page, step: string): Promise<string> {
  const file = path.join(SHOTS_DIR, `${step}.png`)
  try {
    await page.screenshot({ path: file, fullPage: true })
    shots.push({ step, file })
  } catch {
    // A screenshot that cannot be written must not be the reason a vault save fails.
  }
  return file
}

/** The origin and path of the current page, never a query string: those carry PayPal's own session ids. */
function where(page: Page): string {
  try {
    const u = new URL(page.url())
    if (!u.host) return u.protocol + u.pathname
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return page.url()
  }
}

/** PayPal pre-renders transparent fields that Playwright's basic isVisible() considers visible. */
async function displayed(locator: Locator): Promise<boolean> {
  if (!(await locator.isVisible().catch(() => false))) return false
  return locator
    .evaluate(
      (element) => {
        const rect = element.getBoundingClientRect()
        return (
          element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.right > 0 &&
          rect.top < element.ownerDocument.documentElement.clientHeight &&
          rect.left < element.ownerDocument.documentElement.clientWidth
        )
      },
      undefined,
      { timeout: 1000 },
    )
    .catch(() => false)
}

async function bodyText(page: Page): Promise<string> {
  return redact(
    (await page
      .locator('body')
      .innerText()
      .catch(() => '')) ?? '',
  )
    .replace(/\s+/g, ' ')
    .trim()
}

async function fail(page: Page | null, step: string, reason: string): Promise<never> {
  const file = page ? await shot(page, `failure-${step}`) : 'none (no page)'
  console.error(`FAILED STEP: ${step}`)
  console.error(`URL: ${page ? where(page) : 'n/a'}`)
  console.error(`ERROR: ${redact(reason)}`)
  if (paypalResponse) console.error(`PAYPAL RESPONSE: ${JSON.stringify(paypalResponse)}`)
  if (page) console.error(`VISIBLE TEXT: ${(await bodyText(page)).slice(0, 800)}`)
  console.error(`SCREENSHOT: ${file}`)
  try {
    await closeDb()
  } catch {
    // Nothing useful to do with a close failure on the way out.
  }
  process.exit(1)
}

/** True when one of `names` is a visible, enabled button/link on the page right now. */
async function visibleByName(page: Page, names: readonly string[]): Promise<Locator | undefined> {
  for (const name of names) {
    const pattern = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')
    const candidates = [
      page.getByRole('button', { name: pattern }),
      page.getByRole('link', { name: pattern }),
      page.getByText(pattern),
    ]
    for (const candidate of candidates) {
      if (
        (await displayed(candidate.first())) &&
        (await candidate
          .first()
          .isEnabled()
          .catch(() => false))
      )
        return candidate.first()
    }
  }
  return undefined
}

/** The cookie banner, when PayPal is showing one. Clicked and never waited on. */
async function dismissCookieBanner(page: Page): Promise<void> {
  const banner = page.locator(
    '#acceptAllButton, #acceptAll, button:has-text("Accept All"), button:has-text("Accept all"), button:has-text("Got it")',
  )
  if (
    await banner
      .first()
      .isVisible()
      .catch(() => false)
  ) {
    await banner
      .first()
      .click({ timeout: 3000 })
      .catch(() => {})
    await page.waitForTimeout(250)
  }
}

/** A challenge/OTP/captcha page is a dead end for a script. Name it rather than timing out on it. */
async function assertNoChallenge(page: Page, step: string): Promise<void> {
  const text = (await bodyText(page)).toLowerCase()
  const markers = [
    'unusual activity',
    'security challenge',
    'enter the code',
    'quick security check',
    'we sent a code',
    'verify your identity',
    'captcha',
    "verify you're human",
    'verify you are human',
    "confirm you're human",
    'confirm you are human',
    'one-time code',
    'two-step verification',
    'authentication code',
    'security code',
  ]
  let hit = markers.find((marker) => text.includes(marker))
  if (!hit) {
    // Only visible challenge surfaces count; PayPal can preload hidden captcha infrastructure.
    const challenge = page.locator(
      'input[autocomplete="one-time-code"], #captcha, iframe[title*="challenge" i], iframe[title*="captcha" i]',
    )
    for (const candidate of await challenge.all()) {
      if (await candidate.isVisible().catch(() => false)) {
        hit = 'visible captcha/OTP challenge'
        break
      }
    }
  }
  if (hit !== undefined) {
    return fail(
      page,
      step,
      `PayPal is asking for a challenge ("${hit}"). A script cannot pass this; a human has to finish the login in the visible window.`,
    )
  }
}

const approvalNames = [
  'Agree and Continue',
  'Agree & Continue',
  'Agree and Pay',
  'Save and Continue',
  'Continue',
  'Agree',
  'Pay',
]
const loginNames = ['Log In', 'Login', 'Sign In', 'Continue', 'Pay']

function backOnApp(page: Page): boolean {
  const url = new URL(page.url())
  return (
    url.origin === new URL(baseUrl).origin &&
    (url.pathname === '/api/wallet/vault/return' || url.pathname === '/wallet')
  )
}

type LoginState = 'email' | 'password' | 'login' | 'approval' | 'returned' | 'password_detour'

/** Observe competing states after every navigation instead of waiting for one historical DOM id. */
async function waitForLoginState(
  page: Page,
  options: { email?: boolean; password?: boolean; login?: boolean } = {},
): Promise<LoginState> {
  const deadline = Date.now() + STEP_TIMEOUT_MS
  while (Date.now() < deadline) {
    await assertNoChallenge(page, 'paypal_login_challenge')
    if (backOnApp(page)) return 'returned'
    await dismissCookieBanner(page)
    const passwordVisible = await displayed(
      page.locator('#password, input[name="login_password"], input[type="password"]').first(),
    )
    const emailVisible = await displayed(
      page.locator('#email, input[name="login_email"], input[type="email"]').first(),
    )
    if (options.email && emailVisible) return 'email'
    if (options.password && passwordVisible) return 'password'
    const login = page.locator('#btnLogin').first()
    if (
      options.login &&
      ((await displayed(login)) ||
        ((passwordVisible || !emailVisible) && (await visibleByName(page, loginNames))))
    )
      return 'login'
    if (!emailVisible && !passwordVisible && (await visibleByName(page, approvalNames)))
      return 'approval'
    if (await visibleByName(page, ['Log in with a password instead', 'Log in with password']))
      return 'password_detour'
    await page.waitForTimeout(500)
  }
  return fail(
    page,
    currentStep,
    'No password, login, approval, callback, or human challenge state appeared within 60s; the screenshot and visible text show where PayPal stopped.',
  )
}

async function main(): Promise<void> {
  const missing = [
    ...(process.env['DATABASE_URL'] ? [] : ['DATABASE_URL']),
    ...(buyerPassword ? [] : ['BUYER_PASSWORD']),
    ...(paypalBuyerEmail ? [] : ['PAYPAL_BUYER_EMAIL']),
    ...(paypalBuyerPassword ? [] : ['PAYPAL_BUYER_PASSWORD']),
  ]
  if (missing.length > 0) {
    return fail(null, 'init', `Missing environment: ${missing.join(', ')}`)
  }

  const appOrigin = new URL(baseUrl)
  if (
    !['127.0.0.1', 'localhost'].includes(appOrigin.hostname) ||
    process.env['PAYPAL_ENV'] !== 'sandbox'
  ) {
    return fail(null, 'init', 'This runner requires a local BASE_URL and PAYPAL_ENV=sandbox.')
  }

  // No session or token here: detect Next's server-side origin rewrite before consuming PayPal login.
  currentStep = 'callback_origin_preflight'
  console.info(`STEP: ${currentStep} URL: ${appOrigin.origin}/api/wallet/vault/return`)
  const probe = await request.newContext()
  try {
    const response = await probe.get(`${baseUrl}/api/wallet/vault/return`, {
      maxRedirects: 0,
      timeout: STEP_TIMEOUT_MS,
    })
    const location = response.headers()['location']
    if (response.status() !== 303 || !location) {
      return fail(
        null,
        currentStep,
        `Expected an anonymous callback redirect; got HTTP ${response.status()}.`,
      )
    }
    const redirected = new URL(location, baseUrl)
    console.info(`CALLBACK REDIRECT: ${redirected.origin}${redirected.pathname}`)
    if (redirected.origin !== appOrigin.origin) {
      return fail(
        null,
        currentStep,
        `The app redirects ${appOrigin.origin} to ${redirected.origin}, which loses host-bound buyer/setup cookies. Restart the local app with next dev --hostname ${appOrigin.hostname} -p ${appOrigin.port || '3000'} before another PayPal run.`,
      )
    }
  } finally {
    await probe.dispose()
  }

  mkdirSync(SHOTS_DIR, { recursive: true })

  const browser = await chromium.launch({
    channel: process.env['PW_CHANNEL'] || undefined,
    headless: !headed,
    // A human watches this one; the same run headless is for CI-shaped debugging only.
    slowMo: headed ? 250 : undefined,
  })
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const page = await context.newPage()
  currentPage = page
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) console.info(`NAVIGATION: ${currentStep} URL: ${where(page)}`)
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (
      url.hostname.endsWith('.paypal.com') &&
      (response.status() >= 400 || response.headers()['paypal-debug-id'])
    ) {
      paypalResponse = {
        status: response.status(),
        debugId: response.headers()['paypal-debug-id'] ?? null,
        url: url.origin + url.pathname,
      }
    }
  })
  page.setDefaultTimeout(STEP_TIMEOUT_MS)
  page.setDefaultNavigationTimeout(STEP_TIMEOUT_MS)

  try {
    /* --- 1. Sign in to Countersign as the buyer ---------------------------------------------------- */
    step(page, 'buyer_login')
    await page.goto(`${baseUrl}/buyer-login?next=/wallet`, { waitUntil: 'domcontentloaded' })
    await page.getByLabel('Email').fill(buyerEmail)
    await page.getByLabel('Password').fill(buyerPassword)
    await page.getByRole('button', { name: /sign in/i }).click()
    try {
      await page.waitForURL((url) => url.pathname.startsWith('/wallet'), { timeout: 30_000 })
    } catch (error) {
      // The app answers 503 when a dependency is down (e.g. Postgres), and the form then just sits there.
      return fail(
        page,
        'buyer_login',
        `The buyer sign-in did not reach /wallet: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
      )
    }
    await shot(page, '01-buyer-signed-in')

    /* --- 2. Start PayPal's vault flow from /wallet ------------------------------------------------- */
    step(page, 'vault_start')
    const saveButton = page.getByRole('button', { name: /save a paypal payment method/i })
    await saveButton.waitFor({ state: 'visible', timeout: 20_000 })
    await Promise.all([
      page.waitForURL((url) => url.hostname === 'www.sandbox.paypal.com', {
        timeout: STEP_TIMEOUT_MS,
      }),
      saveButton.click(),
    ])
    await page.waitForLoadState('domcontentloaded')
    await shot(page, '02-paypal-opened')

    /* --- 3. PayPal login: race the actual visible states ------------------------------------------ */
    step(page, 'paypal_login_state')
    let state = await waitForLoginState(page, { email: true, password: true, login: true })
    for (let transitions = 0; state !== 'approval' && state !== 'returned'; transitions++) {
      if (transitions >= 8)
        return fail(
          page,
          currentStep,
          'PayPal repeated its login states eight times without reaching approval.',
        )
      console.info(`PAYPAL STATE: ${state} URL: ${where(page)}`)
      if (state === 'email') {
        step(page, 'paypal_login_email')
        const email = page.locator('#email, input[name="login_email"], input[type="email"]').first()
        await email.fill(paypalBuyerEmail)
        await shot(page, '03-email-filled')
        const password = page
          .locator('#password, input[name="login_password"], input[type="password"]')
          .first()
        if (await displayed(password)) {
          state = 'password'
          continue
        }
        const nextById = page.locator('#btnNext').first()
        const next = (await displayed(nextById))
          ? nextById
          : await visibleByName(page, ['Next', 'Continue', 'Log In'])
        if (!next)
          return fail(
            page,
            currentStep,
            'Email is visible but no Next / Continue / Log In control is available.',
          )
        await next.click()
        step(page, 'paypal_after_next')
        state = await waitForLoginState(page, { password: true, login: true })
      } else if (state === 'password') {
        step(page, 'paypal_login_password')
        await page
          .locator('#password, input[name="login_password"], input[type="password"]')
          .first()
          .fill(paypalBuyerPassword)
        await shot(page, '05-password-filled')
        state = await waitForLoginState(page, { login: true })
      } else if (state === 'password_detour') {
        step(page, 'paypal_password_detour')
        const detour = await visibleByName(page, [
          'Log in with a password instead',
          'Log in with password',
        ])
        if (!detour) return fail(page, currentStep, 'Password option disappeared.')
        await detour.click()
        state = await waitForLoginState(page, { password: true, login: true })
      } else {
        step(page, 'paypal_login_submit')
        const byId = page.locator('#btnLogin').first()
        const login = (await displayed(byId)) ? byId : await visibleByName(page, loginNames)
        if (!login)
          return fail(page, currentStep, 'No Log In / Continue / Pay control is available.')
        await login.click()
        step(page, 'paypal_after_login')
        // Observe authentication, consent or a challenge; a URL alone does not prove login.
        state = await waitForLoginState(page)
      }
    }
    console.info(`PAYPAL STATE: ${state} URL: ${where(page)}`)
    await shot(page, '06-login-result')

    /* --- 4. Consent / approval ---------------------------------------------------------------------- */
    step(page, 'paypal_consent')

    // The approve page can still be the login page if PayPal bounced us: in that case the run failed at
    // login and the consent loop below would just spend 60s looking for a button that is not there.
    await assertNoChallenge(page, 'paypal_login_challenge')

    // The approve page, if we are not already back on the app (PayPal sometimes skips it when the buyer
    // is already fully signed in).
    let approved = backOnApp(page)
    if (!approved) {
      const consentDeadline = Date.now() + STEP_TIMEOUT_MS
      while (Date.now() < consentDeadline) {
        if (backOnApp(page)) {
          approved = true
          break
        }
        await dismissCookieBanner(page)
        await assertNoChallenge(page, 'paypal_consent_challenge')
        const agree = await visibleByName(page, approvalNames)
        if (agree !== undefined) {
          step(page, 'paypal_consent_click')
          await agree.click()
          await shot(page, '07-consent-clicked')
        }
        // Either the click navigates us back, or PayPal stays on the approve page; either way re-check.
        await page.waitForTimeout(1000)
      }
    }

    if (!approved) {
      await page.waitForURL(() => backOnApp(page), { timeout: 30_000 }).catch(() => {})
    }
    if (!backOnApp(page)) {
      const url = new URL(page.url())
      if (url.pathname === '/buyer-login') {
        return fail(
          page,
          'vault_callback_session',
          `The browser returned to ${where(page)} after consent; the buyer session was unavailable to the callback. Started on ${new URL(baseUrl).origin}. Nothing was verified as saved.`,
        )
      }
      return fail(
        page,
        'paypal_consent',
        'PayPal did not return to the app after the approval click. Nothing was saved.',
      )
    }
    await shot(page, '08-back-on-app')

    /* --- 5. The app exchanges the setup token, then we read the row back ----------------------------- */
    await page.waitForURL((url) => url.pathname.startsWith('/wallet'), { timeout: STEP_TIMEOUT_MS })
    await page.waitForLoadState('domcontentloaded')
    const statusText =
      (await page
        .locator('[role="status"]')
        .first()
        .textContent()
        .catch(() => '')) ?? ''
    const errorParam = new URL(page.url()).searchParams.get('vault_error')
    if (errorParam !== null) {
      return fail(page, 'vault_return', `The return route reported vault_error=${errorParam}`)
    }
    await shot(page, '09-wallet-page')

    step(page, 'verify_db')
    const found = await findUserByEmail(buyerEmail)
    if (!found.ok || !found.value) {
      return fail(page, 'verify_db', 'The buyer row is missing after the vault save.')
    }
    // Newest first: a re-run inserts a second token, and the newest real one is the wallet in use.
    const rows = await db()
      .select()
      .from(paypalWallets)
      .where(eq(paypalWallets.user_id, found.value.id))
      .orderBy(desc(paypalWallets.created_at))

    const isPlaceholder = (token: string): boolean =>
      token.startsWith('SEED_PLACEHOLDER') ||
      token.startsWith('DEMO-') ||
      token.startsWith('E2E-FIXTURE-')
    const saved = rows.find(
      (row) =>
        row.created_at.getTime() >= runStartedAt &&
        row.status === 'ACTIVE' &&
        row.payment_token_id.length > 0 &&
        !isPlaceholder(row.payment_token_id),
    )
    if (saved === undefined) {
      return fail(
        page,
        'verify_wallet_row',
        `No wallet row for ${buyerEmail} holds a real PayPal token. Rows seen: ${rows.length}.`,
      )
    }

    if (new URL(page.url()).searchParams.get('saved') !== '1') {
      return fail(page, 'verify_wallet_return', 'Wallet callback did not confirm saved=1.')
    }
    const token = saved.payment_token_id
    // A PayPal vault token is a single opaque value PayPal issued (`5` + 16-ish characters in sandbox).
    // The seed's placeholder and the E2E fixtures are ours, and `isPlaceholder` above already excluded
    // them, so this is a display check rather than a gate.
    const looksLikePaypal = /^[0-9A-Z]{13,40}$/.test(token) && !token.includes('_')
    console.info('vault_saved=true')
    console.info(`wallet_id=${saved.id}`)
    console.info(`wallet_status=${saved.status}`)
    console.info('wallet_token_non_placeholder=true')
    // Shape is diagnostic; the callback and fresh DB row establish provenance. Never print token bytes.
    console.info(`provider_token_shape_matches_paypal=${looksLikePaypal ? 'true' : 'false'}`)
    console.info(`provider_token_length=${token.length}`)
    console.info(`wallet_page_status=${statusText.trim() === '' ? '(none)' : statusText.trim()}`)
    for (const s of shots) console.info(`screenshot ${s.step}: ${s.file}`)
  } catch (error: unknown) {
    return fail(page, currentStep, error instanceof Error ? error.message : String(error))
  } finally {
    await context.close().catch(() => {})
    await browser.close().catch(() => {})
    await closeDb().catch(() => {})
  }
}

void main().catch(async (error: unknown) => {
  return fail(currentPage, currentStep, error instanceof Error ? error.message : String(error))
})
