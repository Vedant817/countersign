import { z } from 'zod'
import { csError, toBody, type CsError } from '@countersign/core'
import { requireSameOrigin } from './same-origin'
import { withSecurityRequest } from './security-audit'

/** Internal and provider diagnostics never belong in an HTTP response. */
export function publicError(error: CsError): ReturnType<typeof toBody> {
  if (
    error.code === 'CS_INTERNAL' ||
    /^(PP_|LLM_)/u.test(error.code) ||
    error.cause !== undefined ||
    error.details?.['pgCode'] !== undefined
  ) {
    const safe = csError(
      error.code,
      'The service could not complete this request. Please try again.',
    )
    return toBody({ ...safe, message: safe.userMessage })
  }
  return toBody(error)
}

export function invalidRequest(message: string): Response {
  return Response.json(toBody(csError('CS_VALIDATION', message)), { status: 400 })
}

export const rowId = (prefix: string) =>
  z
    .string()
    .max(128)
    .regex(new RegExp(`^${prefix}_[A-Za-z0-9_-]+$`, 'u'))

const emptyQuery = z.strictObject({})
const nextQuery = z.strictObject({ next: z.string().max(512).optional() })
const returnQuery = nextQuery.extend({
  approval_token_id: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/u)
    .optional(),
  // PayPal may include its token parameter as well as approval_token_id.
  token: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/u)
    .optional(),
})

class BodyLimit extends Error {}

/** Count actual bytes, including chunked bodies with no Content-Length. */
export async function boundedBody(request: Request, maxBytes = 524_288): Promise<Uint8Array> {
  if (Number(request.headers.get('content-length')) > maxBytes) throw new BodyLimit()
  const reader = request.body?.getReader()
  if (!reader) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.byteLength
      if (length > maxBytes) {
        await reader.cancel()
        throw new BodyLimit()
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  const body = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.length
  }
  return body
}

/** One fail-closed boundary around every HTTP entry point; never serialise a thrown value. */
export function routeBoundary<Args extends unknown[]>(
  handler: (request: Request, ...args: Args) => Promise<Response>,
  options: { paramPrefix?: string; origin?: boolean; maxBytes?: number } = {},
): (request: Request, ...args: Args) => Promise<Response> {
  return async (request, ...args) =>
    withSecurityRequest(request, async () => {
      try {
        if (options.origin !== false && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
          const refusal = requireSameOrigin(request)
          if (refusal) return Response.json(publicError(refusal), { status: 403 })
        }
        const url = new URL(request.url)
        const schema = url.pathname.endsWith('/wallet/vault/return')
          ? returnQuery
          : url.pathname.endsWith('/wallet/vault/cancel')
            ? nextQuery
            : url.pathname.endsWith('/disputes/demo/pdf')
              ? z.strictObject({ case: z.enum(['unauthorised', 'agent-fault']).optional() })
              : emptyQuery
        const keys = [...url.searchParams.keys()]
        if (
          new Set(keys).size !== keys.length ||
          !schema.safeParse(Object.fromEntries(url.searchParams)).success
        ) {
          return invalidRequest('The query parameters are invalid.')
        }
        if (options.paramPrefix) {
          const context = args[0] as { params: Promise<unknown> } | undefined
          const params = await context?.params
          if (!z.strictObject({ id: rowId(options.paramPrefix) }).safeParse(params).success) {
            return invalidRequest('The resource id is invalid.')
          }
        }
        if (request.body) {
          let body: Uint8Array
          try {
            body = await boundedBody(request, options.maxBytes)
          } catch (cause) {
            if (cause instanceof BodyLimit) return invalidRequest('The request body is too large.')
            return invalidRequest('The request body could not be read.')
          }
          request = new Request(request.url, {
            method: request.method,
            headers: Object.fromEntries(request.headers),
            body: body as BodyInit,
          })
        }
        return await handler(request, ...args)
      } catch (cause) {
        console.error('HTTP handler dependency failed.', {
          route: new URL(request.url).pathname,
          kind: cause instanceof Error ? cause.name : 'unknown',
        })
        return Response.json(
          publicError(csError('CS_INTERNAL', 'A dependency failed while handling the request.')),
          { status: 502 },
        )
      }
    })
}
