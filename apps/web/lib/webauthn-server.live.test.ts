/** Real ES256 signatures and PostgreSQL transactions; no PayPal calls or verifier doubles. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import { eq } from 'drizzle-orm'
import { newId } from '@countersign/core'
import { db, devices, users, webauthnChallenges, webauthnCredentials } from '@countersign/db'
import { signPendingSessionToken, type PendingAgentSession } from './pending-session-token'
import { enrollStepUp, issueStepUp, verifyStepUp } from './webauthn-server'

const hash = (data: string | Buffer) => createHash('sha256').update(data).digest()
const b64 = (data: Uint8Array) => Buffer.from(data).toString('base64url')
const origin = 'https://passkey.countersign.test'
const rpID = 'passkey.countersign.test'
let userId = newId('usr')
let deviceId = newId('dev')
let pending: PendingAgentSession
let token: string
let keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
let credentialId: string
let cose: Uint8Array
let oldOrigin: string | undefined
let oldSecret: string | undefined

beforeEach(async () => {
  oldOrigin = process.env['PUBLIC_BASE_URL']
  oldSecret = process.env['SESSION_SECRET']
  process.env['PUBLIC_BASE_URL'] = origin
  process.env['SESSION_SECRET'] = randomBytes(32).toString('hex')
  userId = newId('usr')
  deviceId = newId('dev')
  keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  credentialId = randomBytes(32).toString('base64url')
  const jwk = keys.publicKey.export({ format: 'jwk' })
  cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, 'base64url')],
      [-3, Buffer.from(jwk.y!, 'base64url')],
    ]),
  )
  await db()
    .insert(users)
    .values({
      id: userId,
      persona: 'BUYER',
      country: 'US',
      display_name: 'Passkey test',
      email: `${userId}@example.test`,
    })
  await db()
    .insert(devices)
    .values({
      id: deviceId,
      user_id: userId,
      public_jwk: { kty: 'EC', crv: 'P-256', x: jwk.x!, y: jwk.y! },
      jkt: deviceId,
      label: 'Passkey test',
    })
  pending = {
    prepareId: 'prepare-test',
    mandateId: newId('mdt'),
    userId,
    deviceId,
    agentId: newId('agt'),
    agentKid: 'test-agent',
    walletId: newId('wal'),
    l2Payload: {},
    intent: 'Buy shoes',
    readback: 'Shoes',
    constraints: [],
    nonce: 'nonce',
    aud: 'test',
    capMinor: '5000',
    compilerModel: 'test',
    expiresAtEpochSec: Math.floor(Date.now() / 1000) + 600,
    exp: Math.floor(Date.now() / 1000) + 600,
  }
  const signed = await signPendingSessionToken(pending)
  if (!signed.ok) throw new Error('Could not seal test pending state')
  token = signed.value
})

afterEach(async () => {
  await db().delete(devices).where(eq(devices.id, deviceId))
  await db().delete(users).where(eq(users.id, userId))
  if (oldOrigin === undefined) delete process.env['PUBLIC_BASE_URL']
  else process.env['PUBLIC_BASE_URL'] = oldOrigin
  if (oldSecret === undefined) delete process.env['SESSION_SECRET']
  else process.env['SESSION_SECRET'] = oldSecret
})

function authenticatorData(counter: number, flags = 5, rp = rpID) {
  const count = Buffer.alloc(4)
  count.writeUInt32BE(counter)
  return Buffer.concat([hash(rp), Buffer.from([flags]), count])
}

async function enroll(overrides: { origin?: string; challenge?: string; flags?: number } = {}) {
  const issued = await issueStepUp(userId, token, pending.prepareId)
  if (!issued.ok) throw new Error('Could not issue registration challenge')
  expect(issued.value.kind).toBe('registration')
  const id = Buffer.from(credentialId, 'base64url')
  const length = Buffer.alloc(2)
  length.writeUInt16BE(id.length)
  const authData = Buffer.concat([
    authenticatorData(0, overrides.flags ?? 0x45),
    Buffer.alloc(16),
    length,
    id,
    cose,
  ])
  const response: RegistrationResponseJSON = {
    id: credentialId,
    rawId: credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64(
        Buffer.from(
          JSON.stringify({
            type: 'webauthn.create',
            challenge: overrides.challenge ?? issued.value.options.challenge,
            origin: overrides.origin ?? origin,
          }),
        ),
      ),
      attestationObject: b64(
        isoCBOR.encode(
          new Map<string, string | Uint8Array | Map<string, string>>([
            ['fmt', 'none'],
            ['authData', authData],
            ['attStmt', new Map()],
          ]),
        ),
      ),
    },
  }
  return enrollStepUp(userId, token, pending.prepareId, issued.value.challengeId, response)
}

async function proof(
  overrides: {
    origin?: string
    challenge?: string
    credentialId?: string
    counter?: number
    flags?: number
    rp?: string
    corrupt?: boolean
  } = {},
) {
  const issued = await issueStepUp(userId, token, pending.prepareId)
  if (!issued.ok) throw new Error('Could not issue assertion challenge')
  expect(issued.value.kind).toBe('authentication')
  const clientData = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: overrides.challenge ?? issued.value.options.challenge,
      origin: overrides.origin ?? origin,
    }),
  )
  const authData = authenticatorData(
    overrides.counter ?? 1,
    overrides.flags ?? 5,
    overrides.rp ?? rpID,
  )
  const signature = sign('sha256', Buffer.concat([authData, hash(clientData)]), keys.privateKey)
  if (overrides.corrupt) signature[signature.length - 1] = signature[signature.length - 1]! ^ 1
  const assertion: AuthenticationResponseJSON = {
    id: overrides.credentialId ?? credentialId,
    rawId: overrides.credentialId ?? credentialId,
    type: 'public-key',
    clientExtensionResults: {},
    response: {
      clientDataJSON: b64(clientData),
      authenticatorData: b64(authData),
      signature: b64(signature),
    },
  }
  return { challengeId: issued.value.challengeId, assertion }
}

describe('server WebAuthn enrollment and step-up', () => {
  it('verifies enrollment, persists the COSE public key, verifies a real signature, and advances signCount', async () => {
    expect((await enroll()).ok).toBe(true)
    expect((await verifyStepUp(pending, token, await proof({ counter: 7 }))).ok).toBe(true)
    const [stored] = await db()
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.id, credentialId))
    expect(stored?.counter).toBe(7)
    expect(stored?.public_key).toEqual(Buffer.from(cose))
  })
  it.each([
    ['wrong origin', { origin: 'https://evil.example' }],
    ['wrong challenge', { challenge: b64(randomBytes(32)) }],
    ['unknown credential', { credentialId: b64(randomBytes(32)) }],
    ['wrong rpId', { rp: 'evil.example' }],
    ['missing UV', { flags: 1 }],
    ['bad signature', { corrupt: true }],
  ])('refuses %s before authorizing an action', async (_label, changes) => {
    expect((await enroll()).ok).toBe(true)
    const assertion = await proof(changes)
    expect((await verifyStepUp(pending, token, assertion)).ok).toBe(false)
    const [stored] = await db()
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.id, credentialId))
    expect(stored?.counter).toBe(0)
    expect(
      await db()
        .select()
        .from(webauthnChallenges)
        .where(eq(webauthnChallenges.id, assertion.challengeId)),
    ).toHaveLength(0)
  })
  it('allows only one concurrent use of a challenge, including counterless passkeys', async () => {
    expect((await enroll()).ok).toBe(true)
    const assertion = await proof({ counter: 0 })
    const outcomes = await Promise.all([
      verifyStepUp(pending, token, assertion),
      verifyStepUp(pending, token, assertion),
    ])
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1)
    expect((await verifyStepUp(pending, token, assertion)).ok).toBe(false)
  })
  it('refuses a stale signCount even with a fresh server challenge', async () => {
    expect((await enroll()).ok).toBe(true)
    expect((await verifyStepUp(pending, token, await proof({ counter: 2 }))).ok).toBe(true)
    expect((await verifyStepUp(pending, token, await proof({ counter: 2 }))).ok).toBe(false)
    expect((await verifyStepUp(pending, token, await proof({ counter: 1 }))).ok).toBe(false)
  })
  it('refuses expired challenges, missing proofs, and a challenge bound to another mandate', async () => {
    expect((await enroll()).ok).toBe(true)
    const assertion = await proof()
    expect((await verifyStepUp(pending, `${token}other`, assertion)).ok).toBe(false)
    await db()
      .update(webauthnChallenges)
      .set({ expires_at: new Date(0) })
      .where(eq(webauthnChallenges.id, assertion.challengeId))
    expect((await verifyStepUp(pending, token, assertion)).ok).toBe(false)
    expect((await verifyStepUp(pending, token, undefined)).ok).toBe(false)
  })
  it.each([
    { origin: 'https://evil.example' },
    { challenge: b64(randomBytes(32)) },
    { flags: 0x41 },
  ])('refuses invalid enrollment %j', async (changes) => {
    expect((await enroll(changes)).ok).toBe(false)
    expect(
      await db()
        .select()
        .from(webauthnCredentials)
        .where(eq(webauthnCredentials.device_id, deviceId)),
    ).toHaveLength(0)
  })
  it('refuses issuance for a non-owner and for an inactive device', async () => {
    expect((await issueStepUp(newId('usr'), token, pending.prepareId)).ok).toBe(false)
    await db().update(devices).set({ status: 'LOST' }).where(eq(devices.id, deviceId))
    expect((await issueStepUp(userId, token, pending.prepareId)).ok).toBe(false)
  })
})
