import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('buyer key custody', () => {
  it('cannot provision or sign a buyer mandate with a server-held demo key', () => {
    const source = readFileSync(new URL('./agent-session.ts', import.meta.url), 'utf8')
    expect(source).not.toContain('createDemoDeviceKey')
    expect(source).not.toContain('provisionAgentSession')
    expect(existsSync(new URL('./demo-device.ts', import.meta.url))).toBe(false)
    expect(existsSync(new URL('./demo-order.ts', import.meta.url))).toBe(false)
    expect(existsSync(new URL('../app/api/agent/session/route.ts', import.meta.url))).toBe(false)
    expect(existsSync(new URL('../app/api/agent/paypal-order/route.ts', import.meta.url))).toBe(
      false,
    )
  })
})
