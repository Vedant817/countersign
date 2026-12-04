import { createHmac, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { csError, err, ok, type CsError, type Result } from '@countersign/core'
import { sessionSecret } from './session'

export const VAULT_STATE_TTL_SECONDS = 30 * 60
const stateSchema = z.strictObject({
  userId: z
    .string()
    .max(128)
    .regex(/^usr_[A-Za-z0-9_-]+$/u),
  setupTokenId: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/u),
  expires: z.number().int().positive(),
})
const signature = (payload: string, key: string) =>
  createHmac('sha256', key).update('countersign:paypal-vault:v1:').update(payload).digest()

/** A domain-separated MAC binds pending PayPal setup to the initiating account and expiry. */
export function createVaultState(
  userId: string,
  setupTokenId: string,
  nowSec = Math.floor(Date.now() / 1000),
): Result<string, CsError> {
  const key = sessionSecret()
  if (!key.ok) return key
  const parsed = stateSchema.safeParse({
    userId,
    setupTokenId,
    expires: nowSec + VAULT_STATE_TTL_SECONDS,
  })
  if (!parsed.success) return err(csError('CS_VALIDATION', 'The wallet approval state is invalid.'))
  const payload = Buffer.from(JSON.stringify(parsed.data)).toString('base64url')
  return ok(`v1.${payload}.${signature(payload, key.value).toString('base64url')}`)
}

export function readVaultState(
  value: string | undefined,
  userId: string,
  nowSec = Math.floor(Date.now() / 1000),
): string | undefined {
  const key = sessionSecret()
  if (!key.ok || value === undefined || value.length > 2048) return undefined
  const [version, payload, mac, ...extra] = value.split('.')
  if (
    version !== 'v1' ||
    !payload ||
    !mac ||
    extra.length ||
    !/^[A-Za-z0-9_-]+$/u.test(payload) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(mac)
  )
    return undefined
  const actual = Buffer.from(mac, 'base64url')
  const expected = signature(payload, key.value)
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined
  try {
    const parsed = stateSchema.safeParse(
      JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as unknown,
    )
    if (
      !parsed.success ||
      parsed.data.userId !== userId ||
      parsed.data.expires <= nowSec ||
      parsed.data.expires > nowSec + VAULT_STATE_TTL_SECONDS
    )
      return undefined
    return parsed.data.setupTokenId
  } catch {
    return undefined
  }
}
