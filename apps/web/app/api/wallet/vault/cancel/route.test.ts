import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'

beforeEach(() => vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost'))
afterEach(() => vi.unstubAllEnvs())

describe('vault cancellation destination', () => {
  it.each(['/agent', 'https://evil.test', '//evil.test', '/\\evil.test'])(
    'returns to Wallet and validates next %s',
    async (next) => {
      const response = await GET(
        new Request(`http://localhost/api/wallet/vault/cancel?next=${encodeURIComponent(next)}`),
      )
      expect(response.headers.get('location')).toBe(
        `http://localhost/wallet?${next === '/agent' ? 'next=%2Fagent&' : ''}cancelled=1`,
      )
      expect(response.headers.get('set-cookie')).toContain('Max-Age=0')
    },
  )
})
