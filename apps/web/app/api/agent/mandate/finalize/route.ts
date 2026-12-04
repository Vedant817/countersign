import { httpErrorStatus } from '@/lib/route-boundary'
import { routeBoundary, publicError as toBody } from '@/lib/route-boundary'
/**
 * Finalize an owned buyer mandate. The request carries the browser's device signature and WebAuthn
 * proof. The session service checks the sealed pending state and verifies/consumes the passkey
 * challenge before vi may finalize the L2 or any mandate/budget/cap is written.
 * Same-origin, schema and buyer guards run at this boundary; the body cannot name another buyer.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'

import { csError } from '@countersign/core'
import { readbackSummaryLine } from '@countersign/agent'

import { finalizeAgentSession } from '@/lib/agent-session'
import { requireBuyer } from '@/lib/auth'
import { requireSameOrigin } from '@/lib/same-origin'
import { stepUpProofSchema } from '@/lib/webauthn-schema'

/**
 * An ES256 signature is 64 raw bytes, 86 base64url characters. The ceiling is deliberately generous — a
 * signature that arrives in a slightly different encoding still reaches vi, whose verification is the
 * authority on the bytes — while a megabyte of "signature" is refused at the boundary.
 */
const MAX_SIGNATURE_CHARS = 512

/**
 * Not `.strict()`, for the same reason as the prepare route: the extra key in question is `user_id`, and
 * the rule here is stronger than "refuse it" — **the body gets no vote on whose mandate this is**. An
 * unknown key is ignored rather than argued with, and the buyer id used is `requireBuyer`'s.
 */
const requestSchema = z.strictObject({
  stepUpProof: stepUpProofSchema,
  /** The `pending` token `POST /api/agent/mandate/prepare` returned. */
  pending: z.string().trim().min(1).max(8192),
  /** vi's prepare-record id, the one the prepare phase returned. Must be the one the token names. */
  prepareId: z.string().trim().min(1).max(256),
  /** ES256 over `signingInput`, raw P1363 r‖s, base64url — from the buyer's own device key. */
  signatureB64Url: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/u, 'The signature must be base64url (no padding, no + or /).')
    .min(1)
    .max(MAX_SIGNATURE_CHARS),
})

/** The error → status map of `POST /api/agent/mandate/prepare`, kept identical on purpose. */
function statusFor(code: string): number {
  switch (code) {
    case 'CS_VALIDATION':
      return 400
    case 'CS_NOT_FOUND':
      return 404
    case 'CS_CONFLICT':
      return 409
    case 'CS_FORBIDDEN':
      return 403
    // vi's verdict on the signature itself: the bytes did not verify against the prepare record, which is
    // a client error the browser can retry with a fresh prepare. It is deliberately *not* a 503 — a
    // signature that does not match is not an outage (packages/core/src/errors.ts:139).
    case 'VI_SIGNATURE_MISMATCH':
    case 'VI_EXPIRED':
    case 'VI_NOT_YET_VALID':
    case 'VI_CHAIN_INVALID':
      return 400
    default:
      return 503
  }
}

async function handlePOST(request: Request): Promise<Response> {
  const originRefusal = requireSameOrigin(request)
  if (originRefusal !== null) {
    return NextResponse.json(toBody(originRefusal), { status: statusFor(originRefusal.code) })
  }

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json(toBody(csError('CS_VALIDATION', 'A JSON body is required.')), {
      status: 400,
    })
  }

  const parsed = requestSchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      toBody(
        csError('CS_VALIDATION', 'The finalize request did not match the expected shape.', {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        }),
      ),
      { status: 400 },
    )
  }

  // The cookie decides whose mandate this is, and the row behind it decides whether it may be one
  // (D-060). The token is verified against this id inside `finalizeAgentSession`, so a token minted for
  // another buyer is refused there rather than here — one copy of that rule, not two.
  const buyer = await requireBuyer()
  if (!buyer.ok) {
    return NextResponse.json(toBody(buyer.error), {
      status: httpErrorStatus(buyer.error),
    })
  }

  const finalized = await finalizeAgentSession({
    userId: buyer.value.id,
    pending: parsed.data.pending,
    prepareId: parsed.data.prepareId,
    signatureB64Url: parsed.data.signatureB64Url,
    stepUpProof: parsed.data.stepUpProof,
  })
  if (!finalized.ok) {
    return NextResponse.json(toBody(finalized.error), {
      status: statusFor(finalized.error.code),
    })
  }

  return NextResponse.json({
    user_id: finalized.value.userId,
    mandate_id: finalized.value.mandateId,
    agent_id: finalized.value.agentId,
    agent_kid: finalized.value.agentKid,
    readback: finalized.value.readback,
    // Same one-rule rendering as the prepare route: the chip shows the summary line, not the raw
    // read-back, which starts with a markdown heading rather than a limit (D-040).
    readback_summary: readbackSummaryLine(finalized.value.readback),
    expires_at_epoch_sec: finalized.value.expiresAtEpochSec,
  })
}

export const POST = routeBoundary(handlePOST, {})
