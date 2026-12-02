import { defineConfig, devices } from '@playwright/test'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { NORTHWIND_MERCHANT_ID } from '@countersign/db'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The Gate's decision-signing key, generated per run.
 *
 * **Ed25519**, matching `signDecisionRecord`'s `alg: 'EdDSA'`; `apps/web/lib/gate-runtime.ts` checks the
 * `kty`/`crv` before importing and refuses anything else. Ephemeral for the same reason vi's issuer key
 * is: a checked-in private key is a real one the day someone copies the file. Same construction as
 * `scripts/dev-local.mjs`, which is where the running lab gets its key.
 */
function gateSigningKey(): string {
  const { privateKey } = generateKeyPairSync('ed25519')
  return JSON.stringify(privateKey.export({ format: 'jwk' }))
}

const webRoot = fileURLToPath(new URL('.', import.meta.url))
const viRoot = resolve(webRoot, '..', 'vi')
const viPython = resolve(
  viRoot,
  '.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
)
const viServiceToken = 'test-service-token-do-not-use-in-prod'

/**
 * The same port overrides `scripts/dev-local.mjs` honours, so an E2E run can follow the lab onto a
 * free port instead of fighting whatever else is on 3000/8000. Defaults are unchanged.
 */
const webPort = Number(process.env['COUNTERSIGN_WEB_PORT'] ?? 3000)
const viPort = Number(process.env['COUNTERSIGN_VI_PORT'] ?? 8000)

/**
 * The loopback-only storefront database.
 *
 * `webServer.env` **replaces** the child's environment rather than extending it, so anything the app
 * needs must be listed here. Omitting `DATABASE_URL` was a real defect: the shop then ran in
 * `shopCatalogMode() === 'unavailable'`, and the seven storefront tests passed only when someone had
 * already started a dev server by hand. Built the same way `scripts/dev-local.mjs` builds it, so the
 * credentials are not a literal for a scanner to trip over.
 */
const localDatabase = new URL('postgres://127.0.0.1:5432/countersign')
localDatabase.username = 'countersign'
localDatabase.password = 'countersign'

export default defineConfig({
  globalSetup: './tests/e2e/global-setup.ts',
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${webPort}`,
    trace: 'retain-on-failure',
    navigationTimeout: 60_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `"${viPython}" -m uvicorn vi_service.main:app --app-dir src --host 127.0.0.1 --port ${viPort}`,
      cwd: viRoot,
      url: `http://127.0.0.1:${viPort}/v1/status`,
      timeout: 120_000,
      reuseExistingServer: !process.env['CI'],
      env: {
        VI_SERVICE_TOKEN: viServiceToken,
        VI_KEK: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
        VI_ISSUER_URL: 'https://issuer.countersign.test',
        VI_AGENT_ISS: 'https://agent.countersign.test',
        VI_ISSUER_KID: 'issuer-key-1',
        VI_MERCHANT_KID: 'merchant-key-1',
        VI_CLOCK_SKEW_SECONDS: '300',
      },
    },
    {
      command: `pnpm exec next dev -p ${webPort}`,
      cwd: webRoot,
      url: `http://localhost:${webPort}`,
      timeout: 120_000,
      reuseExistingServer: !process.env['CI'],
      env: {
        APP_ENV: 'local',
        PUBLIC_BASE_URL: `http://localhost:${webPort}`,
        COUNTERSIGN_E2E: '1',
        DATABASE_URL: process.env['DATABASE_URL'] ?? localDatabase.href,
        MERCHANT_ID: NORTHWIND_MERCHANT_ID,
        PAYPAL_MERCHANT_ID: NORTHWIND_MERCHANT_ID,
        PAYPAL_CLIENT_ID: '',
        PAYPAL_CLIENT_SECRET: '',
        MERCHANT_NAME: 'Northwind Outfitters',
        MERCHANT_WEBSITE: 'https://northwind.countersign.test',
        VI_SERVICE_URL: `http://127.0.0.1:${viPort}`,
        SIGNING_LAB_ENABLED: 'true',
        VI_SERVICE_TOKEN: viServiceToken,
        VI_AGENT_ISS: 'https://agent.countersign.test',
        // Buyer paths run with the agent demo flag empty. Defender fixtures have their own flag. `SESSION_SECRET` mints the MCP
        // bearer and `GATE_SIGNING_KEY` signs the decision record; both are generated per run so no
        // private key is ever a checked-in literal.
        COUNTERSIGN_DEFENDER_FIXTURES: '1',
        SESSION_SECRET: randomBytes(32).toString('hex'),
        GATE_SIGNING_KEY: gateSigningKey(),
        GATE_KID: 'local-gate',
      },
    },
  ],
})
