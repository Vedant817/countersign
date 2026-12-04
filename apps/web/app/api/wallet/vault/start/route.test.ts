import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { randomBytes } from 'node:crypto'
import { readVaultState } from '@/lib/vault-state'

import { csError, err, ok } from '@countersign/core'

const auth = vi.hoisted(() => ({ requireBuyer: vi.fn() }))
vi.mock('@/lib/auth', () => auth)

const mockCreateSetupToken = vi.fn()
const paypal = vi.hoisted(() => ({
  paypalClient: vi.fn(),
}))
vi.mock('@/lib/paypal-client', () => paypal)

import { POST } from './route'

const URL = 'http://localhost/api/wallet/vault/start'
const BUYER = { id: 'usr_buyer', persona: 'BUYER', displayName: 'asha', email: 'asha@example.test' }

function req(): Request {
  return new Request(URL, {
    method: 'POST',
  })
}

beforeEach(() => {
  vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost')
  vi.stubEnv('SESSION_SECRET', randomBytes(32).toString('hex'))
  vi.clearAllMocks()
  auth.requireBuyer.mockResolvedValue(ok(BUYER))
  mockCreateSetupToken.mockResolvedValue(
    ok({
      id: 'setup_tok_test_123',
      links: [
        {
          rel: 'approve',
          href: 'https://www.sandbox.paypal.com/setup?token=setup_tok_test_123',
        },
      ],
    }),
  )
  paypal.paypalClient.mockReturnValue(
    ok({
      createSetupToken: mockCreateSetupToken,
    }),
  )
})

afterEach(() => vi.unstubAllEnvs())

describe('POST /api/wallet/vault/start', () => {
  it.each(['/agent', 'https://evil.test', '//evil.test', '/\\evil.test'])(
    'validates next before creating PayPal callback URLs: %s',
    async (next) => {
      await POST(
        new Request('https://attacker.test/api/wallet/vault/start', {
          method: 'POST',
          headers: { host: 'attacker.test', 'x-forwarded-host': 'attacker.test' },
          body: new URLSearchParams({ next }),
        }),
      )
      const query = next === '/agent' ? '?next=%2Fagent' : ''
      expect(mockCreateSetupToken).toHaveBeenCalledWith(
        expect.objectContaining({
          payment_source: {
            paypal: expect.objectContaining({
              experience_context: expect.objectContaining({
                return_url: `${URL.replace('/start', '/return')}${query}`,
                cancel_url: `${URL.replace('/start', '/cancel')}${query}`,
              }),
            }),
          },
        }),
      )
    },
  )
  it('refuses an unauthenticated request with 401 and does not call createSetupToken', async () => {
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

    const response = await POST(req())
    expect(response.status).toBe(401)
    const body = (await response.json()) as { error?: { code: string; message: string } }
    expect(body.error?.code).toBe('CS_UNAUTHENTICATED')
    expect(mockCreateSetupToken).not.toHaveBeenCalled()
  })

  it('redirects with 303 to the approve href and sets the cs_vault_setup cookie on happy path', async () => {
    const response = await POST(req())
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe(
      'https://www.sandbox.paypal.com/setup?token=setup_tok_test_123',
    )
    const setCookie = response.headers.get('set-cookie') ?? ''
    const state = decodeURIComponent(setCookie.split(';')[0]!.slice('cs_vault_setup='.length))
    expect(readVaultState(state, BUYER.id)).toBe('setup_tok_test_123')
    expect(readVaultState(state, 'usr_foreign')).toBeUndefined()
    expect(setCookie.toLowerCase()).toContain('httponly')
    expect(setCookie).toContain('Path=/api/wallet/vault')
    expect(mockCreateSetupToken).toHaveBeenCalledTimes(1)
  })

  it('returns 502/503 JSON error and sets no cookie when startVault fails', async () => {
    mockCreateSetupToken.mockResolvedValue(
      err(
        csError(
          'PP_UNAVAILABLE',
          'PayPal unavailable',
          {},
          { retryable: true, userMessage: 'PayPal is temporarily down.' },
        ),
      ),
    )

    const response = await POST(req())
    expect(response.status).toBe(503)
    const body = (await response.json()) as { error?: { code: string } }
    expect(body.error?.code).toBe('PP_UNAVAILABLE')
    expect(response.headers.get('set-cookie')).toBeNull()
  })
})
