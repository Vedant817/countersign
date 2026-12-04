import { NextResponse, type NextRequest } from 'next/server'
import { contentSecurityPolicy } from './lib/security-headers'

/** Next reads this request CSP to nonce its framework bundles and inline bootstrap scripts. */
export function proxy(request: NextRequest): NextResponse {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString('base64')
  const policy = contentSecurityPolicy(nonce, process.env['NODE_ENV'] === 'production')
  const headers = new Headers(request.headers)
  // Overwrite client-supplied values; a caller cannot choose an authorised nonce.
  headers.set('x-nonce', nonce)
  headers.set('Content-Security-Policy', policy)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', policy)
  return response
}

export const config = { matcher: '/((?!_next/static|_next/image|favicon.ico).*)' }
