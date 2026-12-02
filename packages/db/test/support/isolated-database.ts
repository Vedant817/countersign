import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/postgres-js'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import postgres from 'postgres'

import { closeDb } from '../../src/client'

/**
 * Seed-dependent suites need an empty database, not fixed seed ids in an operator's database.
 * Use the configured server/credentials, migrate a uniquely owned database, and drop only that DB.
 * No fallback to the application database when CREATE DATABASE is unavailable.
 */
export async function isolatedDatabase(): Promise<() => Promise<void>> {
  const source = process.env['DATABASE_URL']
  if (!source) throw new Error('An explicit DATABASE_URL is required for live database tests')
  const name = `countersign_test_${randomUUID().replaceAll('-', '')}`
  const admin = postgres(source, { max: 1, prepare: false, onnotice: () => {} })
  const target = new URL(source)
  target.pathname = `/${name}`
  let created = false
  const dispose = async (): Promise<void> => {
    await closeDb()
    process.env['DATABASE_URL'] = source
    try {
      // `name` is generated here, never taken from the environment or a caller.
      if (created) await admin`DROP DATABASE ${admin(name)}`
    } finally {
      await admin.end()
    }
  }
  try {
    await closeDb()
    await admin`CREATE DATABASE ${admin(name)}`
    created = true
    const connection = postgres(target.toString(), {
      max: 1,
      prepare: false,
      onnotice: () => {},
    })
    try {
      await migrate(drizzle(connection), {
        migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)),
      })
    } finally {
      await connection.end()
    }
    process.env['DATABASE_URL'] = target.toString()
    return dispose
  } catch (cause) {
    await dispose()
    throw cause
  }
}
