import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { createVaultState } from '@/lib/vault-state'

import { csError, err, ok } from '@countersign/core'

const auth = vi.hoisted(() => ({ requireBuyer: vi.fn() }))
vi.mock('@/lib/auth', () => auth)

const mockCreatePaymentToken = vi.fn()
const paypal = vi.hoisted(() => ({
  paypalClient: vi.fn(),
}))
vi.mock('@/lib/paypal-client', () => paypal)

const db = vi.hoisted(() => ({
  upsertWalletByToken: vi.fn(),
}))
vi.mock('@countersign/db', () => db)

import { GET } from './route'

const URL = 'http://localhost/api/wallet/vault/return'
const BUYER = { id: 'usr_buyer', persona: 'BUYER', displayName: 'asha', email: 'asha@example.test' }

function req(query = '?approval_token_id=setup_123', cookie?: string): Request {
  const headers = new Headers()
  if (cookie) {
    const token = cookie.slice('cs_vault_setup='.length)
    if (!token.startsWith('v1.')) {
      const state = createVaultState(BUYER.id, token)
      if (!state.ok) throw new Error(state.error.code)
      cookie = `cs_vault_setup=${state.value}`
    }
    headers.set('cookie', cookie)
  }
  return new Request(`${URL}${query}`, {
    method: 'GET',
    headers,
  })
}

beforeEach(() => {
  vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost')
  vi.stubEnv('SESSION_SECRET', randomBytes(32).toString('hex'))
  vi.clearAllMocks()
  auth.requireBuyer.mockResolvedValue(ok(BUYER))
  mockCreatePaymentToken.mockResolvedValue(
    ok({
      id: 'tok_paypal_123',
      customer: { id: 'cust_456' },
      payment_source: {
        paypal: {
          account_id: 'payer_789',
          email_address: 'buyer@example.test',
        },
      },
    }),
  )
  paypal.paypalClient.mockReturnValue(
    ok({
      createPaymentToken: mockCreatePaymentToken,
    }),
  )
  db.upsertWalletByToken.mockResolvedValue(ok({ id: 'wal_test_123' }))
})

afterEach(() => vi.unstubAllEnvs())

describe('GET /api/wallet/vault/return', () => {
  it('rejects an approval started by a different signed-in account before any provider or wallet write', async () => {
    const state = createVaultState('usr_foreign', 'setup_123')
    if (!state.ok) throw new Error(state.error.code)
    const response = await GET(req('?approval_token_id=setup_123', `cs_vault_setup=${state.value}`))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toContain('vault_error=missing_token')
    expect(mockCreatePaymentToken).not.toHaveBeenCalled()
    expect(db.upsertWalletByToken).not.toHaveBeenCalled()
  })
  it('resumes the validated destination alongside PayPal approval parameters', async () => {
    const response = await GET(
      req('?next=%2Fagent&approval_token_id=setup_123', 'cs_vault_setup=setup_123'),
    )
    expect(response.headers.get('location')).toBe('http://localhost/agent')
    expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
  })
  it.each(['https://evil.test', '//evil.test', '/\\evil.test'])(
    'refuses an external callback destination %s',
    async (next) => {
      const response = await GET(
        req(
          `?next=${encodeURIComponent(next)}&approval_token_id=setup_123`,
          'cs_vault_setup=setup_123',
        ),
      )
      expect(response.headers.get('location')).toBe('http://localhost/wallet?saved=1')
    },
  )
  it('preserves the validated next on failure so the buyer can retry', async () => {
    const response = await GET(req('?next=%2Fagent'))
    expect(response.headers.get('location')).toBe(
      'http://localhost/wallet?next=%2Fagent&vault_error=missing_token',
    )
  })
  it('refuses an unauthenticated request with a redirect to buyer sign-in', async () => {
    auth.requireBuyer.mockResolvedValue(
      err(
        csError(
          'CS_UNAUTHENTICATED',
          'Sign in required',
          {},
          {
            userMessage: 'Please sign in first.',
          },
        ),
      ),
    )

    const response = await GET(req())
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('http://localhost/buyer-login?next=%2Fwallet')
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('Max-Age=0')
  })

  it('redirects to /wallet with missing_token when approval_token_id is missing', async () => {
    const response = await GET(req(''))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'http://localhost/wallet?vault_error=missing_token',
    )
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('cs_vault_setup=')
    expect(setCookie).toContain('Max-Age=0')
  })

  it('redirects to /wallet with missing_token and calls neither createPaymentToken nor upsertWalletByToken when cookie is missing', async () => {
    const response = await GET(req('?approval_token_id=setup_123'))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'http://localhost/wallet?vault_error=missing_token',
    )
    expect(mockCreatePaymentToken).not.toHaveBeenCalled()
    expect(db.upsertWalletByToken).not.toHaveBeenCalled()
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('Max-Age=0')
  })

  it('redirects to /wallet with missing_token and saves nothing when cookie does not match approval_token_id', async () => {
    const response = await GET(req('?approval_token_id=setup_123', 'cs_vault_setup=other_token'))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'http://localhost/wallet?vault_error=missing_token',
    )
    expect(mockCreatePaymentToken).not.toHaveBeenCalled()
    expect(db.upsertWalletByToken).not.toHaveBeenCalled()
    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('Max-Age=0')
  })

  it('redirects to /wallet with forbidden when user is not a buyer', async () => {
    auth.requireBuyer.mockResolvedValue(
      err(csError('CS_FORBIDDEN', 'Forbidden', {}, { userMessage: 'Buyer only' })),
    )
    const response = await GET(req())
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('http://localhost/wallet?vault_error=forbidden')
  })

  it('redirects to /wallet with paypal_error when paypalClient fails', async () => {
    paypal.paypalClient.mockReturnValue(err(csError('PP_UNAVAILABLE', 'PayPal unconfigured')))
    const response = await GET(req('?approval_token_id=setup_123', 'cs_vault_setup=setup_123'))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'http://localhost/wallet?vault_error=paypal_error',
    )
  })

  it('saves the wallet, clears the cookie, and 303 redirects on happy path', async () => {
    const response = await GET(req('?approval_token_id=setup_123', 'cs_vault_setup=setup_123'))
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('http://localhost/wallet?saved=1')

    expect(db.upsertWalletByToken).toHaveBeenCalledTimes(1)
    expect(db.upsertWalletByToken).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: BUYER.id,
        payment_token_id: 'tok_paypal_123',
        status: 'ACTIVE',
      }),
    )

    const setCookie = response.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('cs_vault_setup=')
    expect(setCookie).toContain('Max-Age=0')
    expect(setCookie).toContain('Path=/api/wallet/vault')
  })
})
