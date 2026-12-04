import { httpErrorStatus } from '@/lib/route-boundary'
import { routeBoundary, publicError as toBody } from '@/lib/route-boundary'
import { csError } from '@countersign/core'
import { requireBuyer } from '@/lib/auth'
import { requireSameOrigin } from '@/lib/same-origin'
import { enrollmentSchema } from '@/lib/webauthn-schema'
import { enrollStepUp } from '@/lib/webauthn-server'

async function handlePOST(request: Request): Promise<Response> {
  const origin = requireSameOrigin(request)
  if (origin) return Response.json(toBody(origin), { status: 403 })
  const buyer = await requireBuyer()
  if (!buyer.ok)
    return Response.json(toBody(buyer.error), {
      status: httpErrorStatus(buyer.error),
    })
  const parsed = enrollmentSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return Response.json(toBody(csError('CS_VALIDATION', 'Invalid passkey enrollment.')), {
      status: 400,
    })
  const { pending, prepareId, challengeId, credential } = parsed.data
  const result = await enrollStepUp(buyer.value.id, pending, prepareId, challengeId, credential)
  return result.ok
    ? Response.json({ enrolled: true })
    : Response.json(toBody(result.error), {
        status: result.error.code === 'CS_INTERNAL' ? 503 : 403,
      })
}

export const POST = routeBoundary(handlePOST, {})
