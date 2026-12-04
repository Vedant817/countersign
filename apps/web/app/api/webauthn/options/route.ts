import { httpErrorStatus } from '@/lib/route-boundary'
import { routeBoundary, publicError as toBody } from '@/lib/route-boundary'
import { csError } from '@countersign/core'
import { requireBuyer } from '@/lib/auth'
import { requireSameOrigin } from '@/lib/same-origin'
import { ceremonySchema } from '@/lib/webauthn-schema'
import { issueStepUp } from '@/lib/webauthn-server'

async function handlePOST(request: Request): Promise<Response> {
  const origin = requireSameOrigin(request)
  if (origin) return Response.json(toBody(origin), { status: 403 })
  const buyer = await requireBuyer()
  if (!buyer.ok)
    return Response.json(toBody(buyer.error), {
      status: httpErrorStatus(buyer.error),
    })
  const parsed = ceremonySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success)
    return Response.json(toBody(csError('CS_VALIDATION', 'Invalid passkey request.')), {
      status: 400,
    })
  const result = await issueStepUp(buyer.value.id, parsed.data.pending, parsed.data.prepareId)
  return result.ok
    ? Response.json(result.value, { headers: { 'Cache-Control': 'no-store' } })
    : Response.json(toBody(result.error), {
        status: result.error.code === 'CS_INTERNAL' ? 503 : 403,
      })
}

export const POST = routeBoundary(handlePOST, {})
