import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { SecurityAction, SecurityOutcome } from '@countersign/db'
import { writeSecurityEvent } from './security-audit-store'

interface RequestContext {
  actor: string
  ipHash: string | null
  userAgentHash: string | null
}
const context = new AsyncLocalStorage<RequestContext>()
const hash = (value: string | null) =>
  value === null ? null : createHash('sha256').update(value).digest('hex')

export function setSecurityActor(actor: string): void {
  const current = context.getStore()
  if (current) current.actor = actor
}

/** Append only whitelisted metadata; never pass request bodies or headers to the repository. */
export async function securityEvent(
  action: SecurityAction,
  targetId: string,
  outcome: SecurityOutcome,
  actor?: string,
): Promise<void> {
  if (!process.env['DATABASE_URL']) return
  const current = context.getStore()
  try {
    const saved = await writeSecurityEvent({
      action,
      targetId,
      outcome,
      actor: actor ?? current?.actor ?? 'system:web',
      source: current ? 'http' : 'system',
      ipHash: current?.ipHash ?? null,
      userAgentHash: current?.userAgentHash ?? null,
    })
    if (!saved.ok) console.warn('Security audit append failed.', { action, code: saved.error.code })
  } catch {
    console.warn('Security audit append unavailable.', { action })
  }
}

const actions: Readonly<Record<string, SecurityAction>> = {
  '/api/auth/login': 'auth.sign_in',
  '/api/auth/buyer-login': 'auth.sign_in',
  '/api/auth/signup': 'auth.sign_up',
  '/api/auth/merchant-signup': 'auth.sign_up',
  '/api/auth/logout': 'auth.sign_out',
  '/api/agent/mandate/finalize': 'mandate.finalize',
  '/api/webauthn/register': 'passkey.enrol',
}

async function auditResponse(request: Request, response: Response): Promise<void> {
  const path = new URL(request.url).pathname
  let action = actions[path]
  const operation = /^\/api\/orders\/(ord_[A-Za-z0-9_-]{1,124})\/(capture|refund|void)$/u.exec(path)
  const dispute = /^\/api\/disputes\/(dsp_[A-Za-z0-9_-]{1,124})\/decision$/u.exec(path)
  if (operation) action = `order.${operation[2]}` as SecurityAction
  if (dispute) action = 'defender.decision'
  const outcome: SecurityOutcome = response.ok
    ? 'SUCCESS'
    : [401, 403, 404, 429].includes(response.status)
      ? 'DENIED'
      : 'FAILURE'
  if (path === '/api/wallet/vault/return') {
    const location = response.headers.get('location')
    const destination = location ? new URL(location, request.url) : null
    const result: SecurityOutcome =
      destination?.pathname === '/buyer-login'
        ? 'DENIED'
        : destination?.searchParams.has('vault_error')
          ? 'FAILURE'
          : response.status === 303
            ? 'SUCCESS'
            : outcome
    await securityEvent('wallet.save', context.getStore()?.actor ?? 'wallet:callback', result)
    return
  }
  if (response.status === 429) await securityEvent('rate_limit.block', path, 'DENIED')
  if (path === '/api/webhooks/paypal') {
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { paypalEventId?: unknown; outcome?: unknown } | null
    const target =
      typeof body?.paypalEventId === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(body.paypalEventId)
        ? body.paypalEventId
        : 'paypal:webhook'
    await securityEvent('webhook.receipt', target, 'ATTEMPT', 'paypal:webhook')
    const verified = body?.outcome === 'ACCEPTED'
    await securityEvent(
      'webhook.verification',
      target,
      verified
        ? 'SUCCESS'
        : body?.outcome === 'DUPLICATE'
          ? 'ATTEMPT'
          : body?.outcome === 'STORED_UNVERIFIED' || response.status >= 500
            ? 'DEFERRED'
            : outcome,
      'paypal:webhook',
    )
    return
  }
  if (!action) return
  const body = response.headers.get('content-type')?.includes('application/json')
    ? ((await response
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null)
    : null
  const mandate = body?.['mandate_id']
  const target =
    typeof mandate === 'string' && /^mdt_[A-Za-z0-9_-]{1,124}$/u.test(mandate)
      ? mandate
      : (operation?.[1] ?? dispute?.[1] ?? path)
  await securityEvent(action, target, outcome)
}

export async function withSecurityRequest(
  request: Request,
  operation: () => Promise<Response>,
): Promise<Response> {
  const address =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip')
  return context.run(
    {
      actor: 'anonymous',
      ipHash: hash(address),
      userAgentHash: hash(request.headers.get('user-agent')),
    },
    async () => {
      const response = await operation()
      await auditResponse(request, response)
      return response
    },
  )
}
