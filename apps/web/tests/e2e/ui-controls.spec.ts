import { expect, test } from './security-test'
import { signUpBuyer } from './buyer-session'

for (const path of ['/buyer-login', '/login', '/signup', '/merchant-signup']) {
  test(`${path}: password visibility works with the keyboard and keeps form constraints`, async ({
    page,
  }) => {
    await page.goto(path)
    const password = page.getByLabel('Password', { exact: true })
    const toggle = page.getByRole('button', { name: 'Show password', exact: true })
    await expect(password).toHaveAttribute('type', 'password')
    await expect(password).toHaveAttribute('required', '')
    const isSignup = path.includes('signup')
    await expect(password).toHaveAttribute(
      'autocomplete',
      isSignup ? 'new-password' : 'current-password',
    )
    if (isSignup) {
      await expect(password).toHaveAttribute('minlength', '10')
      await expect(password).toHaveAccessibleDescription('At least 10 characters.')
    }
    await password.fill('keyboard visibility check')
    await password.press('Tab')
    await expect(toggle).toBeFocused()
    await toggle.press('Space')
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(password).toHaveAttribute('type', 'text')
    await expect(password).toHaveValue('keyboard visibility check')
    await toggle.press('Enter')
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await expect(password).toHaveAttribute('type', 'password')
    // Neither keyboard press submits the credential form.
    await expect(page).toHaveURL(new RegExp(`${path}$`))
    await expect(page.locator('form').getByRole('alert')).toHaveCount(0)
  })
}

test('planner has one tab stop and arrow keys select exactly one mode', async ({ page }) => {
  await signUpBuyer(page.request)
  await page.goto('/agent')
  const planner = page.getByRole('radiogroup', { name: 'Planner' })
  const model = planner.getByRole('radio', { name: 'Model', exact: true })
  const scripted = planner.getByRole('radio', { name: 'Scripted', exact: true })
  await expect(model).toBeChecked()
  await expect(scripted).not.toBeChecked()
  await model.focus()
  await model.press('ArrowRight')
  await expect(scripted).toBeFocused()
  await expect(scripted).toBeChecked()
  await expect(model).not.toBeChecked()
  await scripted.press('Tab')
  await expect(
    page.getByRole('button', { name: 'Buy inside the limit', exact: true }),
  ).toBeFocused()
  await scripted.focus()
  await scripted.press('ArrowLeft')
  await expect(model).toBeFocused()
  await expect(model).toBeChecked()
  await expect(scripted).not.toBeChecked()
})

test('navigation popup supports keyboard dismissal, outside dismissal and real destinations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/shop')
  const navigation = page.getByRole('navigation', { name: 'Main navigation' })
  await expect(navigation.getByRole('link', { name: 'Storefront', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  )
  const trigger = navigation.getByRole('button', { name: 'More', exact: true })
  await trigger.focus()
  await trigger.press('Enter')
  const popup = page.getByRole('dialog', { name: 'Tools and account' })
  await expect(popup).toBeVisible()
  await expect(trigger).toHaveAttribute('aria-expanded', 'true')
  await expect(popup.getByRole('link', { name: 'Buyer sign in', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(popup).not.toBeVisible()
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  await trigger.press('Space')
  await expect(popup).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('heading', { level: 1 }).click()
  await expect(popup).not.toBeVisible()
  await trigger.click()
  await popup.getByRole('link', { name: 'Coverage', exact: true }).click()
  await expect(page).toHaveURL(/\/regions$/)
  await expect(popup).not.toBeVisible()
})

test('working screens fit a narrow viewport and expose one main landmark', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  for (const path of [
    '/',
    '/buyer-login',
    '/login',
    '/signup',
    '/merchant-signup',
    '/shop',
    '/regions',
    '/v/missing-packet',
  ]) {
    await page.goto(path)
    await expect(page.getByRole('main')).toHaveCount(1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      path,
    ).toBe(true)
  }
  await signUpBuyer(page.request)
  for (const path of ['/wallet', '/agent']) {
    await page.goto(path)
    await expect(page.getByRole('main')).toHaveCount(1)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      path,
    ).toBe(true)
  }
})
