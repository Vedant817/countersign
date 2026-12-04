import { describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { contentSecurityPolicy, securityHeaders } from './security-headers'
import { proxy } from '../proxy'

describe('security response headers', () => {
  it('sets HSTS only in production and grants passkeys only to this origin', () => {
    const headers = Object.fromEntries(securityHeaders(true).map(({ key, value }) => [key, value]))
    expect(headers['Strict-Transport-Security']).toBe('max-age=31536000; includeSubDomains')
    expect(headers['X-Frame-Options']).toBe('DENY')
    expect(headers['X-Content-Type-Options']).toBe('nosniff')
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['Permissions-Policy']).toContain('publickey-credentials-get=(self)')
    expect(securityHeaders(false).some((h) => h.key === 'Strict-Transport-Security')).toBe(false)
  })
  it('uses a new unpredictable nonce and overwrites attacker-supplied nonce/CSP headers', () => {
    vi.stubEnv('NODE_ENV', 'production')
    try {
      const request = new NextRequest('https://example.test', {
        headers: { 'x-nonce': 'attacker', 'Content-Security-Policy': 'script-src *' },
      })
      const a = proxy(request)
      const b = proxy(request)
      const csp = a.headers.get('Content-Security-Policy')!
      expect(csp).toMatch(/'nonce-[A-Za-z0-9+/]{32}'/u)
      expect(csp).not.toEqual(b.headers.get('Content-Security-Policy'))
      expect(csp).not.toMatch(/attacker|unsafe-inline.*script-src|unsafe-eval/u)
      expect(csp).toContain("frame-ancestors 'none'")
      expect(a.headers.get('x-middleware-request-content-security-policy')).toBe(csp)
    } finally {
      vi.unstubAllEnvs()
    }
  })
  it('allows eval only for Next development diagnostics, without wildcard script hosts', () => {
    expect(contentSecurityPolicy('test', false)).toContain("'unsafe-eval'")
    expect(contentSecurityPolicy('test', true)).toContain(
      "script-src 'self' 'nonce-test' 'strict-dynamic'",
    )
    expect(contentSecurityPolicy('test', true).split(';')[1]).not.toContain('https:')
  })
})
