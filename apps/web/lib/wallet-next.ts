import { safeNextPath } from './next-path'

/** Validate on both sides of the PayPal redirect; query strings never grant authority. */
export function walletNext(value: string | string[] | undefined): string {
  return safeNextPath(typeof value === 'string' ? value : undefined, '/wallet')
}

export function walletReturnPath(
  next: string,
  outcome?: ['saved' | 'cancelled' | 'vault_error', string],
): string {
  const params = new URLSearchParams()
  if (next !== '/wallet') params.set('next', walletNext(next))
  if (outcome) params.set(...outcome)
  const query = params.toString()
  return `/wallet${query ? `?${query}` : ''}`
}
