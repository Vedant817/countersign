import { routeBoundary } from '@/lib/route-boundary'
import { z } from 'zod'

import { VI_CONFIG_MISSING, createViClient, readServiceConfig } from '@/lib/vi-client'
import { failure, failureResponse, readJson, signingLabAllowed } from '../vi'

const requestSchema = z.strictObject({
  prepareId: z.string().min(1).max(128),
  signatureB64Url: z.string().min(1).max(512),
})

async function handlePOST(request: Request): Promise<Response> {
  if (!signingLabAllowed(request)) {
    return failure(
      403,
      'CS_UNAUTHENTICATED',
      'Sample signing is available only in an explicitly enabled local signing lab.',
    )
  }
  const config = readServiceConfig()
  if (config === null) {
    return failure(500, 'CS_INTERNAL', VI_CONFIG_MISSING)
  }

  const body = await readJson(request)
  const parsed = requestSchema.safeParse(body)
  if (!parsed.success) {
    return failure(400, 'CS_VALIDATION', 'The signature payload was not valid JSON.')
  }

  const client = createViClient(config)
  const finalized = await client.finalizeL2({
    prepare_id: parsed.data.prepareId,
    signature_b64url: parsed.data.signatureB64Url,
  })
  if (!finalized.ok) {
    return failureResponse(finalized.error.code, finalized.error.message)
  }

  return Response.json({
    l2: finalized.value.l2,
    iat: finalized.value.iat,
    exp: finalized.value.exp ?? null,
    agentKid: finalized.value.agent_kid,
  })
}

export const POST = routeBoundary(handlePOST, {})
