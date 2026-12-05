# Deployment

Deploy this repository from `prod/real-users`. `main` remains frozen at `eb05a31`.
Production hosting currently supports **real PayPal sandbox accounts and transactions only**.
The existing sandbox guard rejects live mode. Hosting readiness does not establish live-payment
approval, provider webhook delivery, merchant account ownership or physical-passkey acceptance.

## Render layout and operator choices

`render.yaml` defines the Next web service, pg-boss background worker, private Python signing
service and managed PostgreSQL 17. No resources have been created by this work. Automatic deploys
and previews are disabled. Select supported **paid** service/database plans and one common region
for all four resources before import; region and plan are intentionally omitted from the file.
Do not accept platform defaults without reviewing their cost and limits. Paid compute is necessary
for the pre-deploy step. Names identify resources on sync: check for existing resources first.

The web and worker pin Node `24`, matching `.github/workflows/ci.yml`; pnpm is selected by the
repository's `packageManager`. Signing uses Python `3.13` and uv `0.12.22`, matching CI. The native
Python build installs uv and uses the existing frozen lockfile and package. No Docker image is needed.

The web build is `corepack enable && pnpm install --frozen-lockfile --prod=false && NODE_ENV=production pnpm build`.
The web and worker installations explicitly retain build-time development dependencies even when
`NODE_ENV=production`, so TypeScript and build tools are available.
The web start command invokes the actual web `start` script with `--hostname 0.0.0.0 --port $PORT`.
The worker builds and starts using the actual worker scripts. The signer uses the actual
`vi_service.main:app` ASGI entry point, listening privately on port 8100. Render does not interpolate
a hostname into a URL: supply `VI_SERVICE_URL` as the full `http://<private-address>:8100` from the
signer's Connect menu. Web-to-signer and web-to-worker configuration references copy actual values;
`DATABASE_URL` comes directly from the managed Postgres resource. Never supply real values in YAML.

Use the current [Blueprint reference](https://render.com/docs/blueprint-spec.md),
[private networking reference](https://render.com/docs/private-network.md) and
[environment configuration reference](https://render.com/docs/configure-environment-variables.md).
`sync: false` prompts only on initial creation; for existing services, Vedant must supply new values
manually. Optional AI entries can be omitted entirely; if left blank they are treated as unset by
production validation. To enable AI, configure an actual provider credential, explicit API URL and
both actual model IDs, plus the Modal proxy pair for a `.modal.direct` endpoint.

## Startup, migrations and rollout

Web instrumentation and the worker entry point validate `productionEnvSchema` before serving or
starting jobs. Python's ASGI lifespan validates all signing settings before accepting traffic.
Diagnostics contain invalid variable names, never rejected values. Compilation is separate from
runtime startup: `next build` requires no genuine runtime credentials. Production requires a strict
HTTPS `PUBLIC_BASE_URL` origin with no trailing slash, credentials, path, query or fragment. Only
development/test allow localhost HTTP or a localhost default. There is no second application-origin
setting. Host, forwarded Host and the request URL cannot choose redirects, callbacks, evidence links,
WebAuthn rpID/origin or merchant MCP self-calls.

Only the web service runs `pnpm db:migrate` as its pre-deploy release step. The Drizzle journal makes
repeat execution idempotent; never run seed in a real-user deployment. The complete monorepo,
including `packages/db/drizzle`, must be present at runtime for readiness history checks. Create
services/configuration, deploy the signer, run the web release/migrations, verify web readiness,
then start the worker. With automatic deployment disabled, Vedant controls this order. Subsequent
schema changes must stay compatible with the previous web/worker until rollout completes.

Use a separate migration role for schema changes. Runtime roles should not alter/drop tables,
triggers or the append-only audit log; grant the worker only the privileges pg-boss actually needs.
The current Blueprint shares the managed connection string; role separation is an operator setup
step before public traffic, not a claim already established by local tests. Back up the database,
KEK and key identifiers before migrations or rotation. Revert application code through a new commit;
never automatically roll back or drop a production database.

## Health checks

- `GET /health/live`: 200 `{"ok":true}`. No configuration/dependency/audit access.
- `GET /health/ready`: 200 only when configuration, DB, exact migration hashes/timestamps and signing
  HTTP status pass; otherwise 503. The body contains only `ok` and boolean `checks`. Checks are bounded
  to two seconds; SQL uses a READ ONLY transaction. No migrations, seeds, provider calls or audit writes.
- `/status`: detailed operator diagnostics, separate from deployment health.

Render's web `healthCheckPath` is `/health/ready`. Private services and workers do not support the
web HTTP health-check field; the web readiness probe calls signing `/v1/status`, and worker health
comes from stored job heartbeats in `/status`. The local optional worker listener is not reachable
as an inbound Render worker endpoint. Health probes do not prove correct webhook subscription,
valid PayPal credentials, successful payments or all worker jobs; retain independent acceptance.

## Environment inventory

The tables list every literal application/script/test environment read, the shared schema, dynamic
required-key arrays and logger redaction names. Framework/hosting inputs are also included. No
values were extracted from private env files. Required means required by production startup on web
and worker unless the reader says otherwise. All signing identity/token/KEK fields are required by
signing startup. Local/test tooling variables must never enable production fixtures.

Reproduce the source search (names and source code only, excluding protected scratch files):

```powershell
rg -n 'process\.env|env\[|source\[|os\.environ|_req\(|_int\(' apps packages scripts --glob '*.{ts,tsx,mts,mjs,py}' --glob '!**/dist/**' --glob '!check-ids.mjs' --glob '!make-rough-demo.ps1'
rg -n '^    [A-Z][A-Z0-9_]*:|SECRET_ENV_KEYS|REQUIRED_.*ENV' packages/core/src apps/web/lib
```

Names-only result, including dynamic schema/array/runtime inputs:

```text
APP_ENV
BASE_URL
BRYNTUM_NPM_TOKEN
BUYER_EMAIL
BUYER_PASSWORD
CHECKOUT_PRICE_LOCK_SECONDS
CI
COUNTERSIGN_ACCEPTANCE_BASE
COUNTERSIGN_AGENT_EVAL_FILE
COUNTERSIGN_BASE_URL
COUNTERSIGN_BUYER_COOKIE_FILE
COUNTERSIGN_DEFENDER_FIXTURES
COUNTERSIGN_DEMO_CATALOG
COUNTERSIGN_E2E
COUNTERSIGN_ENDPOINT
COUNTERSIGN_VI_PORT
COUNTERSIGN_WEB_PORT
COUNTERSIGN_WEB_URL
DATABASE_URL
DEMO_BASE_URL
DEMO_BEATS
DEMO_BEATS_FILE
EVAL_OUT_DIR
FEATURE_BRYNTUM
FEATURE_JUDGE_MODE
FEATURE_WEBAUTHN
GATE_KID
GATE_SIGNING_KEY
HEADED
LLM_CHEAP_MODEL
LLM_MAIN_MODEL
LOG_LEVEL
MERCHANT_ID
MERCHANT_NAME
MERCHANT_PASSWORD
MERCHANT_WEBSITE
MODAL_PROXY_TOKEN_ID
MODAL_PROXY_TOKEN_SECRET
NEXT_PHASE
NEXT_RUNTIME
NODE_ENV
NODE_VERSION
OPENAI_API_KEY
OPENAI_BASE_URL
PAYPAL_ACCESS_TOKEN
PAYPAL_API_BASE
PAYPAL_BUYER_EMAIL
PAYPAL_BUYER_PASSWORD
PAYPAL_CLIENT_ID
PAYPAL_CLIENT_SECRET
PAYPAL_ENV
PAYPAL_MCP_MODE
PAYPAL_MCP_URL
PAYPAL_MERCHANT_ID
PAYPAL_TEST_CAPTURE_ID
PAYPAL_TEST_DISPUTE_ID
PAYPAL_TEST_SNAD_DISPUTE_ID
PAYPAL_TEST_VAULT_ID
PAYPAL_WEBHOOK_ID
PORT
PRIVACY_PSEUDONYM_SALT
PUBLIC_BASE_URL
PW_CHANNEL
RETENTION_DAYS_EVIDENCE
RETENTION_DAYS_OPERATIONAL
RUNS
SENTRY_DSN
SESSION_SECRET
SIGNING_LAB_ENABLED
STORE_CURRENCY
UV_PYTHON
VI_AGENT_ISS
VI_CLOCK_SKEW_SECONDS
VI_ISSUER_KID
VI_ISSUER_URL
VI_KEK
VI_MERCHANT_KID
VI_PREPARE_TTL_SECONDS
VI_PUBLIC_RATE_LIMIT_PER_MIN
VI_SERVICE_TOKEN
VI_SERVICE_URL
VI_TRUSTED_PROXY_HOPS
WORKER_HEALTH_PORT
WORKER_ID
```

| Variable                        | Requirement                | Reader                             | Secret | Purpose                                                                                                                  |
| ------------------------------- | -------------------------- | ---------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------ |
| `APP_ENV`                       | Required in production     | web, worker, signer                | No     | Deployment mode: local, render, ci or test.                                                                              |
| `BASE_URL`                      | Optional                   | operator tooling / tests           | No     | Sandbox vault browser script target URL.                                                                                 |
| `BRYNTUM_NPM_TOKEN`             | Optional                   | build tooling / redaction registry | Yes    | Private package registry credential name recognized for redaction; no licence or package is supplied by this setting.    |
| `BUYER_EMAIL`                   | Optional                   | operator tooling / tests           | No     | Operator sandbox buyer login email for manual browser acceptance.                                                        |
| `BUYER_PASSWORD`                | Optional                   | seed / operator tooling only       | Yes    | Optional seed-only persona password; also used by operator browser tooling.                                              |
| `CHECKOUT_PRICE_LOCK_SECONDS`   | Optional                   | web, worker                        | No     | Checkout price-lock lifetime; default 900 seconds.                                                                       |
| `CI`                            | Optional                   | framework / CI (automatic)         | No     | Runner-owned flag controlling browser server reuse and CI behaviour.                                                     |
| `COUNTERSIGN_ACCEPTANCE_BASE`   | Optional                   | operator tooling / tests           | No     | Agent debugging target URL.                                                                                              |
| `COUNTERSIGN_AGENT_EVAL_FILE`   | Optional                   | operator tooling / tests           | Yes    | Private JSON input file for real-agent acceptance/refusal.                                                               |
| `COUNTERSIGN_BASE_URL`          | Optional                   | operator tooling / tests           | No     | Authenticated agent/compiler evaluation target URL; does not set application authority.                                  |
| `COUNTERSIGN_BUYER_COOKIE_FILE` | Optional                   | operator tooling / tests           | Yes    | Private file containing the authenticated buyer cookie for real-agent acceptance.                                        |
| `COUNTERSIGN_DEFENDER_FIXTURES` | Optional                   | web (local/test only)              | No     | Development/test-only evidence fixtures; production guards remain enforced.                                              |
| `COUNTERSIGN_DEMO_CATALOG`      | Optional                   | web (local/test only)              | No     | Development/test-only catalog fixtures; production refuses fixture catalog reads.                                        |
| `COUNTERSIGN_E2E`               | Optional                   | web (local/test only)              | No     | Test-only separate Next build output; never enable in production.                                                        |
| `COUNTERSIGN_ENDPOINT`          | Optional                   | operator tooling / tests           | No     | Determinism/evaluation target HTTP endpoint.                                                                             |
| `COUNTERSIGN_VI_PORT`           | Optional                   | operator tooling / tests           | No     | Local launcher/Playwright signer port override; use 8100 in this workspace.                                              |
| `COUNTERSIGN_WEB_PORT`          | Optional                   | operator tooling / tests           | No     | Local launcher/Playwright web port override; use 3100 in this workspace.                                                 |
| `COUNTERSIGN_WEB_URL`           | Optional                   | operator tooling / tests           | No     | Operator walkthrough, page sweep and intent smoke target URL.                                                            |
| `DATABASE_URL`                  | Required in production     | web, worker                        | Yes    | Postgres connection string; includes credentials. Supplied from managed Postgres on Render.                              |
| `DEMO_BASE_URL`                 | Optional                   | operator tooling / tests           | No     | Legacy local recording script target; never a production app origin.                                                     |
| `DEMO_BEATS`                    | Optional                   | operator tooling / tests           | No     | Legacy local recording timing JSON.                                                                                      |
| `DEMO_BEATS_FILE`               | Optional                   | operator tooling / tests           | No     | Legacy local recording timing input file.                                                                                |
| `EVAL_OUT_DIR`                  | Optional                   | operator tooling / tests           | No     | Evaluation artifact output directory.                                                                                    |
| `FEATURE_BRYNTUM`               | Optional                   | web, worker                        | No     | Schema feature flag, default false; does not supply a Bryntum licence.                                                   |
| `FEATURE_JUDGE_MODE`            | Optional                   | web, worker                        | No     | Schema feature flag, default true; production fixture guards remain enforced.                                            |
| `FEATURE_WEBAUTHN`              | Optional                   | web, worker                        | No     | Schema capability flag, default true; does not bypass server passkey requirements.                                       |
| `GATE_KID`                      | Required in production     | web, worker                        | No     | Gate decision signing-key identifier.                                                                                    |
| `GATE_SIGNING_KEY`              | Required in production     | web, worker                        | Yes    | Private Ed25519 JWK JSON for Gate decision records.                                                                      |
| `HEADED`                        | Optional                   | operator tooling / tests           | No     | Operator browser visibility toggle for sandbox acceptance.                                                               |
| `LLM_CHEAP_MODEL`               | Conditional: AI/provider   | web, worker                        | No     | Actual provider-specific economical model ID; required when production AI is enabled.                                    |
| `LLM_MAIN_MODEL`                | Conditional: AI/provider   | web, worker                        | No     | Actual provider-specific main model ID; production AI cannot use an implicit model fallback.                             |
| `LOG_LEVEL`                     | Optional                   | web, worker                        | No     | Application logger threshold; default info (error in tests).                                                             |
| `MERCHANT_ID`                   | Required in production     | web, worker                        | No     | Deployment store identity; distinct from the PayPal receiving account ID.                                                |
| `MERCHANT_NAME`                 | Required in production     | web, worker                        | No     | Store display name signed into checkout artefacts.                                                                       |
| `MERCHANT_PASSWORD`             | Optional                   | seed / operator tooling only       | Yes    | Optional seed-only persona password. Do not seed personas into a real-user deployment.                                   |
| `MERCHANT_WEBSITE`              | Required in production     | web, worker                        | No     | Store website URL signed into checkout artefacts.                                                                        |
| `MODAL_PROXY_TOKEN_ID`          | Conditional: AI/provider   | web, worker                        | Yes    | Modal proxy credential identifier; required for a .modal.direct provider URL.                                            |
| `MODAL_PROXY_TOKEN_SECRET`      | Conditional: AI/provider   | web, worker                        | Yes    | Modal proxy credential secret; required for a .modal.direct provider URL.                                                |
| `NEXT_PHASE`                    | Optional (framework-owned) | Next build/runtime                 | No     | Next-owned phase marker; compilation does not require runtime secrets, while production server startup does.             |
| `NEXT_RUNTIME`                  | Optional                   | framework / CI (automatic)         | No     | Next-owned runtime marker used by instrumentation; never set manually.                                                   |
| `NODE_ENV`                      | Required in production     | web, worker                        | No     | Node runtime mode; production enables fail-closed startup validation and secure cookies.                                 |
| `NODE_VERSION`                  | Optional                   | web, worker                        | No     | Render Node runtime selection, 24 to match CI.                                                                           |
| `OPENAI_API_KEY`                | Conditional: AI/provider   | web, worker                        | Yes    | Provider API credential; required together with URL and explicit model IDs when AI is enabled.                           |
| `OPENAI_BASE_URL`               | Conditional: AI/provider   | web, worker                        | No     | OpenAI-compatible provider API URL. Set explicitly when enabling AI.                                                     |
| `PAYPAL_ACCESS_TOKEN`           | Optional (redaction-only)  | logger redaction registry          | Yes    | Recognized for redaction only. The PayPal client obtains and refreshes OAuth itself; do not persist a token here.        |
| `PAYPAL_API_BASE`               | Required in production     | web, worker                        | No     | Sandbox PayPal REST API URL.                                                                                             |
| `PAYPAL_BUYER_EMAIL`            | Optional                   | web, worker                        | No     | Optional sandbox buyer identity for setup/evaluation tooling.                                                            |
| `PAYPAL_BUYER_PASSWORD`         | Optional                   | operator tooling / tests           | Yes    | Operator sandbox buyer login password; never configure it on the hosted app.                                             |
| `PAYPAL_CLIENT_ID`              | Required in production     | web, worker                        | Yes    | Sandbox application client identifier used with the client secret.                                                       |
| `PAYPAL_CLIENT_SECRET`          | Required in production     | web, worker                        | Yes    | Sandbox application OAuth client secret.                                                                                 |
| `PAYPAL_ENV`                    | Required in production     | web, worker                        | No     | Supported provider mode: sandbox only; live is rejected.                                                                 |
| `PAYPAL_MCP_MODE`               | Optional                   | web, worker                        | No     | PayPal MCP transport mode; default remote.                                                                               |
| `PAYPAL_MCP_URL`                | Optional                   | web, worker                        | No     | PayPal MCP endpoint; default sandbox HTTP endpoint.                                                                      |
| `PAYPAL_MERCHANT_ID`            | Required in production     | web, worker                        | No     | Actual 13-character PayPal merchant account ID receiving payments.                                                       |
| `PAYPAL_TEST_CAPTURE_ID`        | Optional                   | operator tooling / tests           | Yes    | Existing real sandbox capture ID for opt-in provider fixture/tests.                                                      |
| `PAYPAL_TEST_DISPUTE_ID`        | Optional                   | operator tooling / tests           | Yes    | Existing real sandbox dispute ID for opt-in provider fixture/tests.                                                      |
| `PAYPAL_TEST_SNAD_DISPUTE_ID`   | Optional                   | operator tooling / tests           | Yes    | Existing real sandbox SNAD dispute ID for opt-in provider fixture/tests.                                                 |
| `PAYPAL_TEST_VAULT_ID`          | Optional                   | operator tooling / tests           | Yes    | Existing real sandbox vault ID for opt-in provider fixture/tests.                                                        |
| `PAYPAL_WEBHOOK_ID`             | Required in production     | web, worker                        | Yes    | Actual registered webhook identifier for signature verification; never fabricate it.                                     |
| `PORT`                          | Optional                   | web                                | No     | Node HTTP listening port supplied to Next start; Blueprint sets 3100.                                                    |
| `PRIVACY_PSEUDONYM_SALT`        | Required in production     | web, worker                        | Yes    | Stable private pseudonymisation salt, at least 32 characters in production.                                              |
| `PUBLIC_BASE_URL`               | Required in production     | web, worker                        | No     | Canonical public origin; production requires HTTPS with no trailing slash, path, credentials, query or fragment.         |
| `PW_CHANNEL`                    | Optional                   | operator tooling / tests           | No     | Operator browser channel selection.                                                                                      |
| `RETENTION_DAYS_EVIDENCE`       | Optional                   | web, worker                        | No     | Evidence retention period, default 540 days.                                                                             |
| `RETENTION_DAYS_OPERATIONAL`    | Optional                   | web, worker                        | No     | Operational retention period, default 365 days.                                                                          |
| `RUNS`                          | Optional                   | operator tooling / tests           | No     | Determinism evaluation repetition count.                                                                                 |
| `SENTRY_DSN`                    | Optional                   | web, worker                        | Yes    | Optional schema setting; no Sentry transport is implemented by declaring it.                                             |
| `SESSION_SECRET`                | Required in production     | web, worker                        | Yes    | Session/MCP authentication secret, at least 32 characters.                                                               |
| `SIGNING_LAB_ENABLED`           | Optional                   | web (local/test only)              | No     | Development/test-only sample signing lab; production always refuses it.                                                  |
| `STORE_CURRENCY`                | Optional                   | web, worker                        | No     | Currency diagnostic in envReport; default USD. Does not convert stored money.                                            |
| `UV_PYTHON`                     | Optional                   | signer build/runtime               | No     | uv Python selection, 3.13 to match CI.                                                                                   |
| `VI_AGENT_ISS`                  | Required in production     | web, worker, signer                | No     | Operator-owned agent issuer identity URL in signed L3 credentials.                                                       |
| `VI_CLOCK_SKEW_SECONDS`         | Optional                   | web, worker, signer                | No     | Permitted clock skew, default 300 seconds.                                                                               |
| `VI_ISSUER_KID`                 | Required in production     | web, worker, signer                | No     | Stable issuer signing-key identifier.                                                                                    |
| `VI_ISSUER_URL`                 | Required in production     | web, worker, signer                | No     | Operator-owned issuer identity URL in signed L1 credentials.                                                             |
| `VI_KEK`                        | Required in production     | web, worker, signer                | Yes    | Base64 of a stable 32-byte encryption key. Protect backups and plan rotations.                                           |
| `VI_MERCHANT_KID`               | Required in production     | web, worker, signer                | No     | Stable merchant signing-key identifier.                                                                                  |
| `VI_PREPARE_TTL_SECONDS`        | Optional                   | signer                             | No     | Signing preparation expiry, default 300 seconds.                                                                         |
| `VI_PUBLIC_RATE_LIMIT_PER_MIN`  | Optional                   | signer                             | No     | Signing public endpoint rate budget, default 30/minute/IP.                                                               |
| `VI_SERVICE_TOKEN`              | Required in production     | web, worker, signer                | Yes    | Shared private API bearer token; at least 16 characters, identical across services.                                      |
| `VI_SERVICE_URL`                | Required in production     | web, worker                        | No     | Full internal signing-service URL, including http:// and port 8100; never a bare hostname.                               |
| `VI_TRUSTED_PROXY_HOPS`         | Optional                   | signer                             | No     | Trusted proxy count for signing public rate limits; default zero. Change only behind a known replacing proxy.            |
| `WORKER_HEALTH_PORT`            | Optional                   | web, worker                        | No     | Optional local worker health listener. Render workers cannot receive inbound traffic; monitor stored heartbeats instead. |
| `WORKER_ID`                     | Optional                   | web, worker                        | No     | Optional worker heartbeat identity; default hostname and process ID.                                                     |

## Current acceptance and human setup

See `docs/FINAL_REPORT.md` for exact command tails, migration evidence, production startup results
and source CI evidence. The final handoff confirms CI after the last documentation push.
Human-only account/domain/credential/webhook/rotation actions are at
the top of `docs/HUMAN_TODO.md`. This checkout currently lacks a registered sandbox webhook and
valid production origin. A privacy salt was generated into the ignored root `.env.local` on
5 December 2026 (IST), with no value printed or committed; deployment secret provisioning remains
an operator step. A prior genuine PayPal webhook-list read returned HTTP 200 with zero registrations;
that provider read was not repeated during the 5 December resume. No registration or provider
configuration was invented. The production configuration must fail closed until valid settings exist.

On the 5 December Node 24 probe, the fixed Next config loaded, then instrumentation reported invalid
`PAYPAL_WEBHOOK_ID` and `PUBLIC_BASE_URL` (the local origin uses HTTP). Next printed a Ready banner
and kept a process alive despite failing initialization. Real fetches of both health routes returned
HTTP 500 `Internal Server Error`, not their normal JSON responses. Treat the banner alone as
insufficient acceptance; complete the actual production HTTP checks after operator configuration.
