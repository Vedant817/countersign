import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SigningState } from './signing-state'

describe('buyer signing prerequisites', () => {
  it('names the no-wallet state and preserves the route back to agent', () => {
    const html = renderToStaticMarkup(
      createElement(SigningState, { hasWallet: false, hasDevice: true }),
    )
    expect(html).toContain('No saved PayPal payment method')
    expect(html).toContain('href="/wallet?next=/agent"')
    expect(html).toContain('Save a PayPal payment method')
    expect(html).not.toContain('No signing key')
  })
  it('names the no-device state and the enrol action', () => {
    const html = renderToStaticMarkup(
      createElement(SigningState, { hasWallet: true, hasDevice: false }),
    )
    expect(html).toContain('No signing key in this browser')
    expect(html).toContain('Enrol this device')
    expect(html).toContain('the private key stays here')
  })
})
