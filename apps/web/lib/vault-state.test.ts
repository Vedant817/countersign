import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaultState, readVaultState, VAULT_STATE_TTL_SECONDS } from './vault-state'
beforeEach(() => vi.stubEnv('SESSION_SECRET', randomBytes(32).toString('hex')))
afterEach(() => vi.unstubAllEnvs())
function state(): string {
  const result = createVaultState('usr_owner', 'setup_approved', 1000)
  if (!result.ok) throw new Error(result.error.code)
  return result.value
}
describe('account-bound PayPal setup state', () => {
  it('verifies the exact buyer, token and bounded lifetime', () => {
    const value = state()
    expect(readVaultState(value, 'usr_owner', 1000)).toBe('setup_approved')
    expect(readVaultState(value, 'usr_foreign', 1000)).toBeUndefined()
    expect(readVaultState(value, 'usr_owner', 1000 + VAULT_STATE_TTL_SECONDS)).toBeUndefined()
    expect(readVaultState(value, 'usr_owner', 999)).toBeUndefined()
  })
  it('fails closed on tampering, malformed and legacy plaintext state', () => {
    const value = state()
    const fields = value.split('.')
    fields[1] = Buffer.from(
      JSON.stringify({ userId: 'usr_foreign', setupTokenId: 'setup_approved', expires: 2800 }),
    ).toString('base64url')
    for (const invalid of [
      fields.join('.'),
      `${value}.extra`,
      'setup_approved',
      `v1.not-json.${'x'.repeat(43)}`,
      'x'.repeat(2049),
      undefined,
    ])
      expect(readVaultState(invalid, 'usr_owner', 1000)).toBeUndefined()
  })
  it('refuses an unconfigured signing key', () => {
    vi.stubEnv('SESSION_SECRET', '')
    expect(createVaultState('usr_owner', 'setup_approved', 1000)).toMatchObject({
      ok: false,
      error: { code: 'CS_INTERNAL' },
    })
    expect(readVaultState('untrusted', 'usr_owner', 1000)).toBeUndefined()
  })
})
