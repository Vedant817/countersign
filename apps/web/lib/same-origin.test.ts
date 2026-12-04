import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

import { requestOrigin, requireSameOrigin } from './same-origin'

beforeEach(() => vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost:3000'))
afterEach(() => vi.unstubAllEnvs())

const URL = 'http://localhost:3000/api/disputes/dsp_1/decision'

function request(input: { url?: string; headers?: Record<string, string> } = {}): Request {
  return new Request(input.url ?? URL, { method: 'POST', headers: input.headers })
}

describe('requireSameOrigin', () => {
  it('does not accept a browser cross-site request with a missing Origin', () => {
    expect(requireSameOrigin(request({ headers: { 'sec-fetch-site': 'cross-site' } }))?.code).toBe(
      'CS_FORBIDDEN',
    )
  })
  it('pins production CSRF checks to the configured public origin, ignoring forged proxy headers', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PUBLIC_BASE_URL', 'https://trusted.example.test')
    try {
      expect(
        requireSameOrigin(
          request({
            headers: {
              origin: 'https://attacker.example.test',
              'x-forwarded-host': 'attacker.example.test',
              'x-forwarded-proto': 'https',
            },
          }),
        )?.code,
      ).toBe('CS_FORBIDDEN')
      expect(
        requireSameOrigin(
          request({
            headers: {
              origin: 'https://trusted.example.test',
              'x-forwarded-host': 'attacker.example.test',
            },
          }),
        ),
      ).toBeNull()
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('allows a request with no Origin header, because a browser always sends one and curl never does', () => {
    expect(requireSameOrigin(request())).toBeNull()
  })

  it('allows a same-origin request', () => {
    expect(requireSameOrigin(request({ headers: { origin: 'http://localhost:3000' } }))).toBeNull()
  })

  it('refuses a cross-origin request and names both origins', () => {
    const refusal = requireSameOrigin(request({ headers: { origin: 'https://attacker.test' } }))
    expect(refusal?.code).toBe('CS_FORBIDDEN')
    expect(refusal?.message).toContain('https://attacker.test')
    expect(refusal?.message).toContain('http://localhost:3000')
  })

  it('refuses an opaque Origin, which is what a sandboxed frame sends', () => {
    expect(requireSameOrigin(request({ headers: { origin: 'null' } }))?.code).toBe('CS_FORBIDDEN')
  })

  it('refuses a different port, because a sibling service on another port is not this deployment', () => {
    expect(requireSameOrigin(request({ headers: { origin: 'http://localhost:4000' } }))?.code).toBe(
      'CS_FORBIDDEN',
    )
  })
})

describe('requestOrigin', () => {
  it('ignores forged Host, forwarding headers and request URL in every environment', () => {
    expect(
      requestOrigin(
        request({
          url: 'https://attacker.test/api/x',
          headers: {
            host: 'attacker.test',
            'x-forwarded-host': 'attacker.test',
            'x-forwarded-proto': 'https',
          },
        }),
      ),
    ).toBe('http://localhost:3000')
  })
})
