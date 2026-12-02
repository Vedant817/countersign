/** Deprecated alias; buyers prepare with their own device public key. */
import { POST as prepare } from '../mandate/prepare/route'

export async function POST(request: Request): Promise<Response> {
  const response = await prepare(request)
  response.headers.set('Deprecation', 'true')
  return response
}
