import { closeDb, runSeed, NORTHWIND_MERCHANT_ID } from '@countersign/db'

export default async function setup(): Promise<void> {
  if (!process.env['DATABASE_URL']) throw new Error('DATABASE_URL is required for E2E seeding')
  // Test store/payee mapping only; this server has no PayPal credentials and never simulates a response.
  process.env['PAYPAL_MERCHANT_ID'] = NORTHWIND_MERCHANT_ID
  try {
    await runSeed()
  } finally {
    await closeDb()
  }
}
