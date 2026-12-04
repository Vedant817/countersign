import { and, desc, eq } from 'drizzle-orm'
import { csError, type CsError, type Result } from '@countersign/core'
import { db, type Exec } from '../client'
import { securityAudit } from '../schema'
import { repo } from './index'

export const SECURITY_ACTIONS = [
  'auth.sign_in',
  'auth.sign_up',
  'auth.sign_out',
  'rate_limit.block',
  'device.enrol',
  'passkey.enrol',
  'passkey.step_up',
  'wallet.save',
  'wallet.remove',
  'mandate.sign',
  'mandate.finalize',
  'mandate.revoke',
  'order.create',
  'order.capture',
  'order.refund',
  'order.void',
  'webhook.receipt',
  'webhook.verification',
  'defender.decision',
] as const
export type SecurityAction = (typeof SECURITY_ACTIONS)[number]
export type SecurityOutcome = 'ATTEMPT' | 'SUCCESS' | 'FAILURE' | 'DENIED' | 'DEFERRED'
export type SecurityEventRow = typeof securityAudit.$inferSelect

export interface SecurityEventInput {
  readonly actor: string
  readonly action: SecurityAction
  readonly targetId: string
  readonly outcome: SecurityOutcome
  readonly ipHash?: string | null
  readonly userAgentHash?: string | null
  readonly source?: 'http' | 'database' | 'system'
}

/** No arbitrary details bag: credentials, cookies, wallet contents and provider bodies cannot enter. */
export function appendSecurityEvent(
  input: SecurityEventInput,
  exec?: Exec,
): Promise<Result<SecurityEventRow, CsError>> {
  return repo(
    async () => {
      const validId = (s: string) => /^[A-Za-z0-9_:./-]{1,128}$/u.test(s)
      const validHash = (s: string | null | undefined) => s == null || /^[a-f0-9]{64}$/u.test(s)
      if (
        !validId(input.actor) ||
        !validId(input.targetId) ||
        !SECURITY_ACTIONS.includes(input.action) ||
        !validHash(input.ipHash) ||
        !validHash(input.userAgentHash)
      ) {
        throw csError('CS_VALIDATION', 'Invalid security audit event.')
      }
      const [row] = await (exec ?? db())
        .insert(securityAudit)
        .values({
          actor: input.actor,
          action: input.action,
          target_id: input.targetId,
          outcome: input.outcome,
          ip_hash: input.ipHash ?? null,
          user_agent_hash: input.userAgentHash ?? null,
          source: input.source ?? 'system',
        })
        .returning()
      if (!row) throw csError('CS_INTERNAL', 'The security audit append did not return a row.')
      return row
    },
    { table: 'security_audit', op: 'append' },
  )
}

export function listSecurityEvents(
  input: { actor?: string; targetId?: string; action?: SecurityAction; limit?: number } = {},
  exec?: Exec,
): Promise<Result<SecurityEventRow[], CsError>> {
  return repo(
    async () => {
      const limit = input.limit ?? 100
      if (!Number.isInteger(limit) || limit < 1 || limit > 500)
        throw csError('CS_VALIDATION', 'Invalid audit page size.')
      return (exec ?? db())
        .select()
        .from(securityAudit)
        .where(
          and(
            input.actor === undefined ? undefined : eq(securityAudit.actor, input.actor),
            input.targetId === undefined ? undefined : eq(securityAudit.target_id, input.targetId),
            input.action === undefined ? undefined : eq(securityAudit.action, input.action),
          ),
        )
        .orderBy(desc(securityAudit.at), desc(securityAudit.id))
        .limit(limit)
    },
    { table: 'security_audit', op: 'list' },
  )
}
