import 'server-only'

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt } from 'drizzle-orm'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { csError, err, ok, type CsError, type Result, type UserId } from '@countersign/core'
import { db, devices, webauthnChallenges, webauthnCredentials, withTx } from '@countersign/db'
import { verifyPendingSessionToken, type PendingAgentSession } from './pending-session-token'
import { securityEvent } from './security-audit'

export interface StepUpProof {
  challengeId: string
  assertion: AuthenticationResponseJSON
}

function relyingParty() {
  // Never derive this trust boundary from Host or X-Forwarded-Host.
  const url = new URL(process.env['PUBLIC_BASE_URL'] ?? '')
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')) {
    throw new Error('WebAuthn requires a configured HTTPS site URL (or localhost).')
  }
  return { origin: url.origin, rpID: url.hostname }
}

const scopeOf = (pending: string) => createHash('sha256').update(pending).digest('hex')
const refused = () =>
  err(csError('CS_FORBIDDEN', 'Passkey verification failed. Start confirmation again.'))
const unavailable = () => err(csError('CS_INTERNAL', 'Passkey verification is unavailable.'))

export async function pendingForStepUp(userId: UserId, pending: string, prepareId: string) {
  const verified = await verifyPendingSessionToken(pending, { userId })
  if (!verified.ok) return verified
  return verified.value.prepareId === prepareId ? verified : refused()
}

/** A challenge is stored before it is returned and is scoped to the sealed mandate and device. */
export async function issueStepUp(userId: UserId, token: string, prepareId: string) {
  const pending = await pendingForStepUp(userId, token, prepareId)
  if (!pending.ok) return pending
  try {
    const { rpID } = relyingParty()
    const device = await db()
      .select()
      .from(devices)
      .where(
        and(
          eq(devices.id, pending.value.deviceId),
          eq(devices.user_id, userId),
          eq(devices.status, 'ACTIVE'),
        ),
      )
    if (!device[0]) return refused()
    const credentials = await db()
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.device_id, pending.value.deviceId))
    const credential = credentials[0]
    const kind = credential ? 'authentication' : 'registration'
    const challenge = randomBytes(32).toString('base64url')
    const options = credential
      ? await generateAuthenticationOptions({
          rpID,
          challenge,
          userVerification: 'required',
          allowCredentials: [{ id: credential.id }],
        })
      : await generateRegistrationOptions({
          rpName: 'Countersign',
          rpID,
          challenge,
          userID: new TextEncoder().encode(userId),
          userName: userId,
          supportedAlgorithmIDs: [-7],
          attestationType: 'none',
          authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        })
    const challengeId = randomUUID()
    await db()
      .insert(webauthnChallenges)
      .values({
        id: challengeId,
        user_id: userId,
        device_id: pending.value.deviceId,
        scope: scopeOf(token),
        kind,
        challenge: options.challenge,
        expires_at: new Date(Math.min(Date.now() + 300_000, pending.value.exp * 1000)),
      })
    return ok({ kind, challengeId, options })
  } catch {
    return unavailable()
  }
}

/** Registration attestation is verified; client-provided public keys are never enrolled directly. */
export async function enrollStepUp(
  userId: UserId,
  token: string,
  prepareId: string,
  challengeId: string,
  response: RegistrationResponseJSON,
): Promise<Result<void, CsError>> {
  const pending = await pendingForStepUp(userId, token, prepareId)
  if (!pending.ok) return pending
  try {
    const { origin, rpID } = relyingParty()
    const result = await withTx(async (tx) => {
      const [challenge] = await tx
        .delete(webauthnChallenges)
        .where(
          and(
            eq(webauthnChallenges.id, challengeId),
            eq(webauthnChallenges.user_id, userId),
            eq(webauthnChallenges.device_id, pending.value.deviceId),
            eq(webauthnChallenges.scope, scopeOf(token)),
            eq(webauthnChallenges.kind, 'registration'),
            gt(webauthnChallenges.expires_at, new Date()),
          ),
        )
        .returning()
      if (!challenge) return refused()
      const [device] = await tx
        .select()
        .from(devices)
        .where(
          and(
            eq(devices.id, pending.value.deviceId),
            eq(devices.user_id, userId),
            eq(devices.status, 'ACTIVE'),
          ),
        )
        .for('update')
      if (!device) return refused()
      const [existing] = await tx
        .select()
        .from(webauthnCredentials)
        .where(eq(webauthnCredentials.device_id, device.id))
      if (existing) return refused() // No key replacement through enrollment.
      let verified
      try {
        verified = await verifyRegistrationResponse({
          response,
          expectedChallenge: challenge.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
        })
      } catch {
        return refused()
      }
      if (!verified.verified || !verified.registrationInfo) return refused()
      const { credential } = verified.registrationInfo
      await tx.insert(webauthnCredentials).values({
        id: credential.id,
        user_id: userId,
        device_id: device.id,
        public_key: Buffer.from(credential.publicKey),
        counter: credential.counter,
      })
      await tx
        .update(devices)
        .set({ webauthn_credential_id: credential.id, updated_at: new Date() })
        .where(eq(devices.id, device.id))
      return ok(undefined)
    })
    return result.ok ? result.value : unavailable()
  } catch {
    return unavailable()
  }
}

/** Verify under a credential row lock, atomically consume the challenge, and advance the counter. */
export async function verifyStepUp(
  pending: PendingAgentSession,
  token: string,
  proof: StepUpProof | undefined,
): Promise<Result<void, CsError>> {
  const result = await verifyStepUpImpl(pending, token, proof)
  await securityEvent(
    'passkey.step_up',
    pending.deviceId,
    result.ok ? 'SUCCESS' : result.error.code === 'CS_FORBIDDEN' ? 'DENIED' : 'FAILURE',
    pending.userId,
  )
  return result
}

async function verifyStepUpImpl(
  pending: PendingAgentSession,
  token: string,
  proof: StepUpProof | undefined,
): Promise<Result<void, CsError>> {
  if (!proof) return refused()
  try {
    const { origin, rpID } = relyingParty()
    const result = await withTx(async (tx) => {
      const [challenge] = await tx
        .delete(webauthnChallenges)
        .where(
          and(
            eq(webauthnChallenges.id, proof.challengeId),
            eq(webauthnChallenges.user_id, pending.userId),
            eq(webauthnChallenges.device_id, pending.deviceId),
            eq(webauthnChallenges.scope, scopeOf(token)),
            eq(webauthnChallenges.kind, 'authentication'),
            gt(webauthnChallenges.expires_at, new Date()),
          ),
        )
        .returning()
      if (!challenge) return refused()
      const [device] = await tx
        .select()
        .from(devices)
        .where(
          and(
            eq(devices.id, pending.deviceId),
            eq(devices.user_id, pending.userId),
            eq(devices.status, 'ACTIVE'),
          ),
        )
        .for('update')
      if (!device) return refused()
      const [credential] = await tx
        .select()
        .from(webauthnCredentials)
        .where(
          and(
            eq(webauthnCredentials.id, proof.assertion.id),
            eq(webauthnCredentials.device_id, pending.deviceId),
            eq(webauthnCredentials.user_id, pending.userId),
          ),
        )
        .for('update')
      if (!credential || device.webauthn_credential_id !== credential.id) return refused()
      let verified
      try {
        verified = await verifyAuthenticationResponse({
          response: proof.assertion,
          expectedChallenge: challenge.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: true,
          credential: {
            id: credential.id,
            publicKey: new Uint8Array(credential.public_key),
            counter: credential.counter,
          },
        })
      } catch {
        return refused()
      }
      if (!verified.verified) return refused()
      await tx
        .update(webauthnCredentials)
        .set({ counter: verified.authenticationInfo.newCounter, updated_at: new Date() })
        .where(eq(webauthnCredentials.id, credential.id))
      return ok(undefined)
    })
    return result.ok ? result.value : unavailable()
  } catch {
    return unavailable()
  }
}
