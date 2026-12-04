import { afterAll, beforeAll, expect, it } from 'vitest'
import { db } from '@countersign/db'
import { sql } from 'drizzle-orm'
import { isolatedDatabase } from '../../../packages/db/test/support/isolated-database'
import { probeDatabase } from './readiness'

let dispose: (() => Promise<void>) | undefined
beforeAll(async () => {
  dispose = await isolatedDatabase()
})
afterAll(async () => {
  await dispose?.()
})

it('reads the actual migration head twice without changing database data or relations', async () => {
  const snapshot = () =>
    db().execute(sql`SELECT
    (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS migrations,
    (SELECT count(*)::int FROM users) AS users,
    (SELECT count(*)::int FROM security_audit) AS audit,
    (SELECT count(*)::int FROM pg_class WHERE relnamespace = 'public'::regnamespace) AS relations`)
  const before = await snapshot()
  expect(await probeDatabase()).toEqual({ database: true, migrations: true })
  expect(await probeDatabase()).toEqual({ database: true, migrations: true })
  expect(await snapshot()).toEqual(before)
})

it('refuses an applied history that differs from the shipped migrations', async () => {
  await db().execute(
    sql`UPDATE drizzle.__drizzle_migrations SET hash = 'changed' WHERE id = (SELECT max(id) FROM drizzle.__drizzle_migrations)`,
  )
  expect(await probeDatabase()).toEqual({ database: true, migrations: false })
})
