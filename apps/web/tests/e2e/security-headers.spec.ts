import { test, expect } from './security-test'

test('the running app serves nonce CSP and security headers on documents and API errors', async ({
  page,
  request,
}) => {
  const document = await page.goto('/buyer-login')
  expect(document).not.toBeNull()
  for (const response of [document!, await request.post('/api/intent/compile', { data: {} })]) {
    const headers = response.headers()
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['permissions-policy']).toContain('publickey-credentials-get=(self)')
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(headers['content-security-policy']).toMatch(/'nonce-[A-Za-z0-9+/]{32}'/u)
  }
  const csp = document!.headers()['content-security-policy']!
  const nonce = /'nonce-([^']+)'/u.exec(csp)![1]!
  // Inspect every script in the actual server response. Trusted runtime scripts (including dev HMR)
  // inherit strict-dynamic authority and are created after parsing, outside Next's SSR nonce contract.
  const scriptNonces = await page.evaluate(
    (html) => {
      const initial = new DOMParser().parseFromString(html, 'text/html')
      return [...initial.querySelectorAll('script')].map((script) => script.nonce)
    },
    await document!.text(),
  )
  expect(scriptNonces.length).toBeGreaterThan(0)
  expect(scriptNonces).toEqual(Array.from({ length: scriptNonces.length }, () => nonce))
})
