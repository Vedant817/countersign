import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { db, withTx } from '../src/client'
import { appendSecurityEvent, listSecurityEvents, pgErrorCode } from '../src/repos'
import { isolatedDatabase } from './support/isolated-database'

let dispose: (() => Promise<void>) | undefined
beforeAll(async () => {
  if (process.env['DATABASE_URL']) dispose = await isolatedDatabase()
})
afterAll(async () => {
  await dispose?.()
})

describe.skipIf(!process.env['DATABASE_URL'])(
  'immutable security audit against fresh PostgreSQL',
  () => {
    it('migrates the fresh database a second time without changing schema or data', async () => {
      await migrate(db(), {
        migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
      })
      expect((await listSecurityEvents()).ok).toBe(true)
    })
    it('stores only bounded metadata and never arbitrary details', async () => {
      const result = await appendSecurityEvent({
        actor: 'usr_audit',
        action: 'auth.sign_in',
        targetId: 'usr_audit',
        outcome: 'SUCCESS',
        ipHash: 'a'.repeat(64),
        userAgentHash: 'b'.repeat(64),
      })
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.error.code)
      expect(result.value).toMatchObject({
        actor: 'usr_audit',
        action: 'auth.sign_in',
        target_id: 'usr_audit',
        outcome: 'SUCCESS',
        ip_hash: 'a'.repeat(64),
        user_agent_hash: 'b'.repeat(64),
      })
      expect(result.value.at).toBeInstanceOf(Date)
      expect(result.value).not.toHaveProperty('details')
      const invalid = await appendSecurityEvent({
        actor: 'email@example.test',
        action: 'auth.sign_in',
        targetId: 'usr_audit',
        outcome: 'SUCCESS',
      })
      expect(invalid).toMatchObject({ ok: false, error: { code: 'CS_VALIDATION' } })
    })
    it.each(['UPDATE', 'DELETE', 'TRUNCATE'] as const)(
      'Postgres rejects %s of the audit log',
      async (operation) => {
        const query =
          operation === 'UPDATE'
            ? sql`UPDATE security_audit SET outcome='FAILURE'`
            : operation === 'DELETE'
              ? sql`DELETE FROM security_audit`
              : sql`TRUNCATE security_audit`
        const result = await withTx((tx) => tx.execute(query))
        expect(result.ok).toBe(false)
        if (result.ok) throw new Error('The immutable log accepted a rewrite')
        expect(pgErrorCode(result.error.cause)).toBe('55000')
        const rows = await listSecurityEvents({ actor: 'usr_audit' })
        expect(rows).toMatchObject({ ok: true, value: [{ outcome: 'SUCCESS' }] })
      },
    )
    it('enforces hash shape in PostgreSQL as well as the repository', async () => {
      const result = await withTx((tx) =>
        tx.execute(
          sql`INSERT INTO security_audit(actor,action,target_id,outcome,ip_hash) VALUES('usr_audit','auth.sign_in','usr_audit','SUCCESS','127.0.0.1')`,
        ),
      )
      expect(result.ok).toBe(false)
      if (result.ok) throw new Error('An unhashed address was accepted')
      expect(pgErrorCode(result.error.cause)).toBe('23514')
    })
  },
)
