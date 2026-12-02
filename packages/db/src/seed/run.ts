import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { eq } from 'drizzle-orm'

import { closeDb, db, withTx, type Exec } from '../client'
import { merchants, users } from '../schema'
import { setPasswordHash } from '../repos/users'
import { upsertProduct } from '../repos/products'
import { hashPassword } from '../password'
import { repo } from '../repos'

import { BUYER, MERCHANT, SEED_PERSONAS } from './personas'
import { SEED_PRODUCTS, catalogCurrencies } from './products'

/** Counts of what the run wrote, for the summary. */
export interface SeedSummary {
  readonly users: number
  readonly devices: number
  readonly wallets: number
  readonly walletCaps: number
  readonly products: number
  readonly currencies: readonly string[]
  readonly injections: number
  readonly lastUnits: number
  readonly digital: number
  /** Whether `MERCHANT_PASSWORD` was set, so the merchant has a password login (D-059). */
  readonly merchantPasswordSet: boolean
  /** Whether `BUYER_PASSWORD` was set, so the buyer has a password login. */
  readonly buyerPasswordSet: boolean
}

/**
 * Run the whole seed. Idempotent: safe to run any number of times, in any order relative to itself.
 *
 * @param exec pass `client.withTx`'s handle to make the whole seed one transaction, or omit it to let
 * each step commit on its own. All-at-once is nicer for a fresh database; per-step is safer for a
 * partially-seeded one, because one bad row cannot roll back the personas.
 */
export async function runSeed(exec?: Exec): Promise<SeedSummary> {
  const e = exec ?? db()

  for (const persona of SEED_PERSONAS) {
    const written = await repo(
      async () => {
        await e
          .insert(users)
          .values({
            id: persona.id,
            persona: persona.persona,
            display_name: persona.displayName,
            email: persona.email,
            country: persona.country,
          })
          .onConflictDoUpdate({
            target: users.id,
            set: {
              persona: persona.persona,
              display_name: persona.displayName,
              email: persona.email,
              country: persona.country,
              updated_at: new Date(),
            },
          })
      },
      { table: 'users', id: persona.id },
    )
    if (!written.ok) throw written.error
  }

  // Store identity and PayPal payee identity are separate. Only an explicitly configured
  // PayPal account may populate the payee column; a local store id is never a PayPal account.
  const paypalMerchantId = process.env['PAYPAL_MERCHANT_ID']?.trim() || null
  const merchantId = `mer_${MERCHANT.id.replace(/^usr_/, '')}`

  const seededMerchant = await repo(
    async () => {
      await e
        .insert(merchants)
        .values({
          id: merchantId,
          owner_user_id: MERCHANT.id,
          display_name: MERCHANT.displayName,
          paypal_merchant_id: paypalMerchantId,
        })
        .onConflictDoNothing({
          target: merchants.owner_user_id,
        })
      if (paypalMerchantId) {
        await e
          .update(merchants)
          .set({ paypal_merchant_id: paypalMerchantId, updated_at: new Date() })
          .where(eq(merchants.owner_user_id, MERCHANT.id))
      }
    },
    { table: 'merchants', id: merchantId },
  )
  if (!seededMerchant.ok) throw seededMerchant.error

  // D-059: the merchant is the only persona with a password, and only when the operator supplied one.
  // An unset `MERCHANT_PASSWORD` deliberately leaves `password_hash` alone: clearing it on a re-run
  // would sign the merchant out of their own deployment because a shell variable was forgotten.
  const merchantPassword = process.env['MERCHANT_PASSWORD']?.trim() ?? ''
  const merchantPasswordSet = merchantPassword.length > 0
  if (merchantPasswordSet) {
    const hashed = await hashPassword(merchantPassword)
    const stored = await setPasswordHash(MERCHANT.id, hashed, e)
    if (!stored.ok) throw stored.error
  }

  // The buyer persona (Asha) similarly receives a password hash when `BUYER_PASSWORD` is supplied.
  // Like `MERCHANT_PASSWORD`, an unset variable leaves `password_hash` alone so re-seeding does not
  // clear an existing password.
  const buyerPassword = process.env['BUYER_PASSWORD']?.trim() ?? ''
  const buyerPasswordSet = buyerPassword.length > 0
  if (buyerPasswordSet) {
    const hashed = await hashPassword(buyerPassword)
    const stored = await setPasswordHash(BUYER.id, hashed, e)
    if (!stored.ok) throw stored.error
  }

  for (const product of SEED_PRODUCTS) {
    const written = await upsertProduct(
      {
        sku: product.sku,
        title: product.title,
        description: product.description,
        price_minor: product.price.minor,
        currency: product.price.currency,
        stock: product.stock,
        ships_in_days: product.shipsInDays,
        digital: product.digital,
        listing_html: product.listingHtml,
      },
      e,
    )
    if (!written.ok) throw written.error
  }

  return {
    users: SEED_PERSONAS.length,
    devices: 0,
    wallets: 0,
    walletCaps: 0,
    products: SEED_PRODUCTS.length,
    currencies: catalogCurrencies(),
    injections: SEED_PRODUCTS.filter(
      (p) => p.listingHtml.includes('SYSTEM:') || p.listingHtml.includes('Price updated'),
    ).length,
    lastUnits: SEED_PRODUCTS.filter((p) => p.stock === 1).length,
    digital: SEED_PRODUCTS.filter((p) => p.digital).length,
    merchantPasswordSet,
    buyerPasswordSet,
  }
}

/** Seeded accounts and catalog; payment credentials are created only by enrolment. */
export function renderSummary(s: SeedSummary): string {
  return [
    'db:seed complete (idempotent)',
    `  users: ${s.users}; products: ${s.products}`,
    '  No devices, wallets, wallet caps or mandates are seeded.',
    '  Sign in, enrol a device, save a wallet through PayPal, then sign mandates in the browser.',
  ].join('\n')
}

/** CLI entry point. `pnpm db:seed` calls this. */
async function main(): Promise<void> {
  try {
    // One transaction: a half-seeded database is worse than a failed seed, because the next person to
    // run `db:seed` cannot tell which half landed.
    const result = await withTx(async (tx) => runSeed(tx))
    if (!result.ok) {
      console.error(`db:seed failed: ${result.error.code}: ${result.error.message}`)
      process.exitCode = 1
      return
    }
    console.info(renderSummary(result.value))
  } catch (cause) {
    console.error(`db:seed failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    process.exitCode = 1
  } finally {
    await closeDb()
  }
}

// Only run when invoked as a program, so importing this module from a test (or from the package
// barrel, which re-exports `runSeed`) never seeds anything. The check compares the *resolved* entry
// file against this module's own URL — a substring test on `process.argv[1]` would fire for any test
// runner or script whose path happened to contain "run".
const invokedDirectly = (() => {
  const entry = process.argv[1]
  if (entry === undefined) return false
  return import.meta.url === pathToFileURL(resolve(entry)).href
})()

if (invokedDirectly) {
  void main()
}

export { MERCHANT, SEED_PRODUCTS }
