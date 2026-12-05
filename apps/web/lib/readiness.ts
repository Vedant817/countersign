import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import postgres from 'postgres'
import { parseEnv, validateProductionEnvironment } from '@countersign/core'
import { publicBaseUrl } from './public-base-url'

const TIMEOUT_MS = 2_000

export interface ReadinessDependencies {
  configuration(): boolean
  database(): Promise<{ database: boolean; migrations: boolean }>
  signing(): Promise<boolean>
}

async function bounded<T>(work: () => T | Promise<T>, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(work),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), TIMEOUT_MS)
      }),
    ])
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}

/** Only booleans cross the public health boundary, including on timeout or thrown errors. */
export async function readinessResponse(deps: ReadinessDependencies): Promise<Response> {
  const [configuration, database, signing] = await Promise.all([
    bounded(deps.configuration, false),
    bounded(deps.database, { database: false, migrations: false }),
    bounded(deps.signing, false),
  ])
  const checks = { configuration, ...database, signing }
  const ok = Object.values(checks).every(Boolean)
  return Response.json(
    { ok, checks },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  )
}

/** The release migrator is the only writer. This probe uses a READ ONLY transaction. */
export async function probeDatabase(): Promise<{ database: boolean; migrations: boolean }> {
  const url = process.env['DATABASE_URL']
  if (!url) return { database: false, migrations: false }
  const client = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 1,
    idle_timeout: 1,
    connection: { statement_timeout: 1_500 },
    onnotice: () => {},
  })
  let database = false
  try {
    await client`SELECT 1`
    database = true
    const folder = [
      resolve(process.cwd(), 'packages/db/drizzle'),
      resolve(process.cwd(), '../../packages/db/drizzle'),
    ].find(existsSync)
    if (!folder) return { database, migrations: false }
    const expected = readMigrationFiles({ migrationsFolder: folder })
    const migrations = await client.begin('read only', async (tx) => {
      const rows = await tx<
        { hash: string; created_at: string }[]
      >`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at, id`
      return (
        expected.length > 0 &&
        rows.length === expected.length &&
        rows.every(
          (row, i) =>
            row.hash === expected[i]?.hash && Number(row.created_at) === expected[i]?.folderMillis,
        )
      )
    })
    return { database, migrations }
  } catch {
    return { database, migrations: false }
  } finally {
    await client.end({ timeout: 1 }).catch(() => {})
  }
}

export const readinessDependencies: ReadinessDependencies = {
  configuration: () => {
    try {
      if (process.env['NODE_ENV'] === 'production') validateProductionEnvironment()
      else parseEnv(process.env)
      publicBaseUrl()
      return true
    } catch {
      return false
    }
  },
  database: probeDatabase,
  signing: async () => {
    const base = process.env['VI_SERVICE_URL']
    if (!base) return false
    const response = await fetch(new URL('/v1/status', base), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'error',
    })
    if (!response.ok) return false
    const body: unknown = await response.json()
    return typeof body === 'object' && body !== null && 'ok' in body && body.ok === true
  },
}
