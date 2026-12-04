import { afterEach, describe, expect, it, vi } from 'vitest'
import { publicBaseUrl, relyingParty } from './public-base-url'
import { requestOrigin } from './same-origin'
import { GET as cancel } from '../app/api/wallet/vault/cancel/route'

afterEach(() => vi.unstubAllEnvs())

describe('configured public origin', () => {
  it('defaults only development and test to localhost', () => {
    expect(publicBaseUrl({ NODE_ENV: 'test' })).toBe('http://localhost:3100')
    expect(publicBaseUrl({ NODE_ENV: 'development' })).toBe('http://localhost:3100')
    expect(() => publicBaseUrl({ NODE_ENV: 'production' })).toThrow(/PUBLIC_BASE_URL/)
  })

  it.each([
    'http://localhost:3100',
    'http://shop.test',
    'https://shop.test/',
    'https://shop.test/path',
    'https://shop.test?x=1',
    'https://shop.test#x',
    'https://user:password@shop.test',
    ' https://shop.test',
    'invalid',
  ])('refuses invalid production configuration: %s', (PUBLIC_BASE_URL) => {
    expect(() => publicBaseUrl({ NODE_ENV: 'production', PUBLIC_BASE_URL })).toThrow(
      /PUBLIC_BASE_URL/,
    )
  })

  it('pins redirects, callback bases and WebAuthn to configuration despite hostile request authority', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PUBLIC_BASE_URL', 'https://shop.countersign.test:8443')
    const request = new Request('https://attacker.test/api/wallet/vault/cancel', {
      headers: {
        host: 'attacker.test',
        'x-forwarded-host': 'attacker.test',
        'x-forwarded-proto': 'http',
      },
    })
    expect(requestOrigin(request)).toBe('https://shop.countersign.test:8443')
    expect((await cancel(request)).headers.get('location')).toBe(
      'https://shop.countersign.test:8443/wallet?cancelled=1',
    )
    expect(relyingParty()).toEqual({
      origin: 'https://shop.countersign.test:8443',
      rpID: 'shop.countersign.test',
    })
  })
})
