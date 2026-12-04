import { routeBoundary, publicError as toBody } from '@/lib/route-boundary'
/**
 * `POST /api/intent/compile` — a buyer's sentence becomes a proposed spending mandate.
 *
 * The transport, not the compiler: validate the wire shape, call `compileIntent`, serialise the
 * `Result`. Every rule about what a mandate may contain lives in `packages/compiler`, and every rule
 * about which model is in use lives in `lib/llm`.
 *
 * ## Why the response is not just the constraints
 *
 * `readBack` is what the buyer actually signs — the deterministic rendering of the mandate in words,
 * pinned byte-identical across calls (D-008). Returning only the machine constraints would push the
 * UI into inventing prose about them, and the sentence a person approves is the artefact that has to
 * be stable. The ambiguities travel with it because "this is not ready to sign" is a sanctioned
 * outcome, not an error: §8.8 says an intent with no amount cap MUST produce a question rather than a
 * guess.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'

import { csError, HTTP_STATUS_BY_ERROR_CODE, type CsError, type UserId } from '@countersign/core'
import { readBack } from '@countersign/compiler'

import { requireBuyer } from '@/lib/auth'
import { compileIntent } from '@/lib/intent-compiler'
import { intentResponseBody } from '@/lib/intent-response'
import { merchantIdentity } from '@/lib/merchant'
import { requireSameOrigin } from '@/lib/same-origin'

export const dynamic = 'force-dynamic'

const MAX_INTENT_CHARS = 2_000

const requestSchema = z
  .object({
    intent: z.string().min(1).max(MAX_INTENT_CHARS),
    locale: z.enum(['en-IN', 'en-US']).optional(),
  })
  .strict()

/**
 * The status a `CsError` code deserves. Anything unmapped is a 500, never a success.
 *
 * The registry's own map supplies every `CsErrorCode`, so this only has to name the two codes the LLM
 * layer adds on top. It previously listed codes by hand with a `?? 500` fallback, which meant
 * `CS_ROUNDING` and `CS_CURRENCY_MISMATCH` reported as **server faults** — the compiler correctly
 * refusing to round a JPY amount reached the buyer as "we broke". See
 * `HTTP_STATUS_BY_ERROR_CODE` in `@countersign/core` for the full account.
 */
const STATUS_BY_CODE: Readonly<Record<string, number>> = {
  ...HTTP_STATUS_BY_ERROR_CODE,
  // The model is a dependency, not the product: unreachable is 503, and EC-LLM-1's fallback is the
  // manual form rather than a retry storm on the consent screen.
  CS_INTERNAL: 502,
  LLM_UNAVAILABLE: 503,
  LLM_SCHEMA: 502,
}

function statusFor(error: CsError): number {
  return STATUS_BY_CODE[error.code] ?? 502
}

async function handlePOST(request: Request): Promise<Response> {
  const originRefusal = requireSameOrigin(request)
  if (originRefusal !== null) {
    return NextResponse.json(toBody(originRefusal), { status: statusFor(originRefusal) })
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
    const issues = parsed.error.issues.map((issue) => {
      const path = issue.path.join('.')
      return {
        path: path !== '' ? path : issue.code === 'unrecognized_keys' ? issue.keys.join(', ') : '',
        message: issue.message,
      }
    })
    return NextResponse.json(
      toBody(csError('CS_VALIDATION', 'The intent did not match the expected shape.', { issues })),
      { status: 400 },
    )
  }

  const buyer = await requireBuyer()
  if (!buyer.ok) {
    return NextResponse.json(toBody(buyer.error), { status: statusFor(buyer.error) })
  }

  const userId = buyer.value.id as UserId

  const compiled = await compileIntent({
    userId,
    text: parsed.data.intent,
    ...(parsed.data.locale === undefined ? {} : { locale: parsed.data.locale }),
  })

  if (!compiled.ok) {
    return NextResponse.json(toBody(compiled.error), {
      status: statusFor(compiled.error),
    })
  }

  const mandate = compiled.value
  const merchant = merchantIdentity()
  const readBackText = readBack(mandate, {
    // Merchant id → display name. Supplied here rather than reached for inside `readBack`, so the
    // read-back stays pure and a test can pin its output byte for byte.
    merchants: merchant.ok ? { [merchant.value.id]: merchant.value.name } : {},
    tz: 'Asia/Kolkata',
  })

  /*
   * `intentResponseBody` rather than an inline object, because the inline object returned amounts as
   * `bigint` and `NextResponse.json` throws on one — so every mandate the buyer could actually sign
   * came back as a `500` with an empty body. See `@/lib/intent-response` for the whole story.
   *
   * The conversion can itself fail, and only for an amount past `Number.MAX_SAFE_INTEGER`. That is a
   * `CsError` like any other, so it is mapped through the same table rather than escaping as a 500.
   */
  let body: ReturnType<typeof intentResponseBody>
  try {
    body = intentResponseBody(mandate, readBackText)
  } catch (error) {
    const cs = csError('CS_INTERNAL', 'The mandate could not be serialised.', {
      cause: error instanceof Error ? error.message : String(error),
    })
    return NextResponse.json(toBody(cs), { status: statusFor(cs) })
  }

  return NextResponse.json(body, { status: 200 })
}

export const POST = routeBoundary(handlePOST, {})
