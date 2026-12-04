import { test as base, expect } from '@playwright/test'

/** Fail every browser flow if its actual document emits a CSP violation. */
export const test = base.extend<{ securityPolicy: void }>({
  securityPolicy: [
    async ({ page }, use) => {
      const violations: string[] = []
      page.on('console', (message) => {
        if (/CSP_VIOLATION|content security policy/iu.test(message.text()))
          violations.push(message.text())
      })
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          console.error(`CSP_VIOLATION ${event.violatedDirective}: ${event.blockedURI}`)
        })
      })
      await use()
      expect(violations, 'The browser must not report a CSP violation.').toEqual([])
    },
    { auto: true },
  ],
})
export { expect } from '@playwright/test'
