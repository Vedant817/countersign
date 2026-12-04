# Countersign web app

## Local PayPal sandbox vault runner

From the repository root, with the local app running on the same host used by its callback redirects:

```powershell
$env:HEADED = '1'
$env:BASE_URL = 'http://localhost:3100'
node --env-file=.env.local ./node_modules/tsx/dist/cli.mjs apps/web/scripts/sandbox-vault-save.mts
```

The environment must provide `DATABASE_URL`, `BUYER_PASSWORD`, `PAYPAL_BUYER_EMAIL`,
`PAYPAL_BUYER_PASSWORD` and `PAYPAL_ENV=sandbox`. The server also needs its PayPal sandbox credentials.
Launch Next on port 3100 and use `http://localhost:3100` for both sign-in and callback redirects;
an anonymous callback preflight refuses redirects to another origin before PayPal login.
Cookies are bound to their original host.

The runner observes email, password, login-button, consent, callback and human-challenge states;
it supports Log In / Continue / Pay role/text fallbacks and excludes transparent/off-screen fields.
Captcha/OTP/2FA stops the run for a human. Logs contain URL origins/paths, never query parameters or
wallet token bytes. Screenshots are kept in a timestamped directory under
`%TEMP%/countersign-vault-save`. Success requires `saved=1` and a fresh ACTIVE non-placeholder DB row.
An exit code of 1 is a failure, even if login or consent appeared to work.

After saving, run `node --env-file=.env.local ./node_modules/tsx/dist/cli.mjs apps/web/scripts/sandbox-wallet-order.mts`
from the repository root to create and read back a real **USD 1.00 sandbox capture** using that
buyer's newest active non-placeholder DB wallet. It prints the wallet row id/status and PayPal
order/capture ids, status and amount; it never prints token bytes. Request and invoice ids are fixed
per wallet to prevent a repeated probe from intentionally creating another order. This verifies the
saved wallet directly through the production PayPal client; it does not exercise agent signing or Gate.

## Merchant MCP (WP-14)

`/api/mcp/http` mounts `mcp-handler` with five zod-validated tools:
`search_products`, `get_product`, `create_checkout`, `submit_checkout`, and `get_order_status`.
Amounts returned over MCP use decimal strings in integer minor units.

Every request needs an HS256 bearer issued for an `agt_` subject and the
`countersign-merchant-mcp` audience. Tokens expire after at most 15 minutes.
Set `SESSION_SECRET` through the environment (at least 32 characters), then run
`pnpm mcp:token <agent-id>` locally. The CLI prints a bearer: treat its output as a credential.
There is no public token-minting endpoint. Minting failures return `Result<string, CsError>`.

Start the app with `pnpm dev` and use MCP Inspector's HTTP transport at
`http://localhost:3000/api/mcp/http`, supplying the bearer through its Authorization header.
Missing, invalid, or expired bearers receive 401.

Catalog and checkout sessions share the shop's process-local stores. Creating a checkout requires
the configured VI service to sign its price lock. Submissions run the actual Gate evaluator over
an in-memory world, with VI verification and merchant keys replaced by the configured service;
when VI configuration is absent these checks refuse the chain. This is a transport demonstration,
not a persistent purchase integration: mandate/agent/budget state is still the Gate world's seeded
state. Order creation has no database/PayPal adapter and returns `CS_INTERNAL` after an ALLOW;
order lookup currently returns `CS_NOT_FOUND`. Restarts discard the process-local state.

Validation on 24 October 2026 (IST): 40 web tests, 2,536 repository tests, typecheck, lint, format,
build, and secret scan passed. MCP Inspector 2.12.0 CLI listed all five tools against `next start`;
HTTP initialization, catalog search, missing/forged bearer rejection, and a real Gate BLOCKED
submission passed. No successful purchase or live PayPal transaction was exercised.

# Buyer signing and Wallet recovery

Signed-in buyers use `/agent` without an agent demo flag. Mandates are prepared on the server,
confirmed with a passkey, and signed using this browser's non-extractable device key. A buyer without
a wallet follows `/wallet?next=/agent`; Wallet validates the destination throughout the PayPal vault
round trip. Cancellation and errors preserve a safe retry path. A successful save resumes the caller.

`pnpm --filter @countersign/web test:e2e` uses Chromium's virtual platform authenticator. The agent
flag is empty; Defender fixtures have `COUNTERSIGN_DEFENDER_FIXTURES=1` outside production, and the signing
lab retains `SIGNING_LAB_ENABLED`. E2E output uses `.next-e2e` so the existing developer server and
production build can retain their own `.next` output. Supply an explicit seeded test `DATABASE_URL`
to share the same isolated database with the app and E2E helpers. Browser wallet placeholders are
test data and never prove a real PayPal charge.

The sandbox-only post-purchase script and its actual refund/void receipt are documented in
`../../docs/verification/sandbox-post-purchase.md`. That package-level refund probe does not prove
merchant HTTP routing, durable application persistence, or ledger release.

Buyer mandates use `/api/agent/mandate/prepare` and `/finalize` with a browser-held key. The legacy session and demo order endpoints are retired. Defender fixtures require `COUNTERSIGN_DEFENDER_FIXTURES=1` and are always disabled in production.

Passkey confirmation is verified server-side before buyer mandate finalization. Set `PUBLIC_BASE_URL` to the exact HTTPS site origin (including a non-default port; localhost HTTP is allowed for development), then run `pnpm db:migrate` to apply migration 0011. Enrollment verifies attestation and stores only the COSE public key/counter. Assertions require UV, a matching signature and a single-use, short-lived server challenge bound to the pending mandate. No new secret is required. Existing local-only passkeys must enroll through this verified flow.

## Deployment health

`GET /health/live` is a dependency-free JSON liveness check. `GET /health/ready` returns 200 only
when configuration, Postgres, the full migration history and the signing service are ready; failures
return 503 with boolean checks. It never migrates, seeds, calls PayPal or writes audit events.
`/status` remains the detailed operator diagnostic. Configure the public HTTPS origin through
`PUBLIC_BASE_URL`; request Host and forwarding headers cannot choose redirects or WebAuthn authority.
