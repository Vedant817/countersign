import { csError } from '@countersign/core'

/** The sole public origin. Never infer application authority from an HTTP request. */
export function publicBaseUrl(
  source: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const production = source['NODE_ENV'] === 'production'
  const value = source['PUBLIC_BASE_URL'] ?? (production ? '' : 'http://localhost:3100')
  try {
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (
      value !== url.origin ||
      url.username ||
      url.password ||
      (production
        ? url.protocol !== 'https:'
        : url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    )
      throw new Error('invalid origin')
    return value
  } catch {
    throw csError(
      'CS_VALIDATION',
      'PUBLIC_BASE_URL must be an HTTPS origin without credentials, path, query, fragment or trailing slash (localhost HTTP is allowed only in development and test).',
    )
  }
}

export function relyingParty() {
  const url = new URL(publicBaseUrl())
  return { origin: url.origin, rpID: url.hostname }
}
