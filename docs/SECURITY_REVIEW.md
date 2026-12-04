# Security review — 4 December 2026 (IST)

Priority f, part 2; branch `prod/real-users`. Main remains frozen at `eb05a31`.
Reviewed the current tree, not just the original patch. Inventory: 23 API route files (24 handlers),
six other route handlers, and no `use server` actions. All 30 handlers use the shared boundary.
This is an engineering review and local/CI acceptance record; it does not claim new live PayPal,
production migration or physical-passkey acceptance.

## Boundary and failure handling

`apps/web/lib/route-boundary.ts:7` removes internal/provider diagnostics, causes and PostgreSQL
details from HTTP errors. Its byte reader at line 74 counts streamed bodies, including requests
without Content-Length: 512 KiB default, 1 MiB webhooks, 64 KiB shop forms. Lines 111, 121 and 137
apply Origin, strict query and prefixed-id schemas before handler dependencies. Unexpected throws
return typed `CS_INTERNAL` / 502 with a human message, never the thrown object. Explicit unavailable
configuration returns 503; rate limits return 429. Other registered outcomes retain 400/401/403/404/
409/422/502 as applicable. The error message does not promise a failed response means a payment had
no side effect.

Every JSON/form body is parsed at its boundary with the existing Zod dependency. Refund amounts
remain bounded integer decimal strings plus an allowed currency, quantities are bounded integers,
and no float money was introduced. MCP tool schemas bound ids, token lengths, enums and item arrays;
the MCP adapter owns JSON-RPC envelope validation. Webhooks preserve exact bytes and use the package's
event/header schema and real signature verifier. `apps/web/lib/api-boundaries.test.ts:1` exercises
all handlers' invalid query/oversized body boundaries; `route-boundary.test.ts:6` covers thrown SQL,
streamed limits and malformed ids. Per-route tests cover malformed JSON, wrong field types and auth.

## Authorization inventory

Paths below are relative to `apps/web/`. A foreign resource returns the same 404 as an unknown id.
Public routes have explicit reasons for being public.

| Route                                                        | Authority and evidence                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST `/api/auth/login`                                       | Public credentials entry; strict email/password/next schema, persistent limiter, authenticated merchant persona and session rotation (`app/api/auth/login/route.ts:65`, `lib/auth.ts:307`).                                                                                               |
| POST `/api/auth/buyer-login`                                 | Public credentials entry with buyer persona check (`app/api/auth/buyer-login/route.ts:55`).                                                                                                                                                                                               |
| POST `/api/auth/signup`                                      | Public buyer registration; persona/ids come from server; limiter and strict schema (`app/api/auth/signup/route.ts:75`).                                                                                                                                                                   |
| POST `/api/auth/merchant-signup`                             | Public merchant registration; server assigns owner and merchant ids (`app/api/auth/merchant-signup/route.ts:72`). PayPal account ownership setup remains human-only below.                                                                                                                |
| POST `/api/auth/logout`                                      | Clears the caller's cookie, accepts only empty JSON/no body, same-origin guard (`app/api/auth/logout/route.ts:40`). No foreign resource operation.                                                                                                                                        |
| POST `/api/agent/mandate/prepare`                            | Buyer from session, strict body rejects caller-supplied user authority; service checks wallet/device ownership (`app/api/agent/mandate/prepare/route.ts:102`, `lib/agent-session.ts`).                                                                                                    |
| POST `/api/agent/mandate/finalize`                           | Buyer from session, pending signed state, device signature and server-verified WebAuthn proof; replay is refused (`app/api/agent/mandate/finalize/route.ts:103`, `lib/webauthn-server.ts:209`).                                                                                           |
| POST `/api/agent/run`                                        | Buyer id must match body; mandate and agent are owned by that buyer before run (`app/api/agent/run/route.ts:90`, `lib/session.ts:281`, `lib/session.ts:310`).                                                                                                                             |
| POST `/api/gate/evaluate`                                    | Requires buyer plus owned mandate and agent before Gate/config access (`app/api/gate/evaluate/route.ts:102`). No order creation.                                                                                                                                                          |
| POST `/api/intent/compile`                                   | Buyer required; validated model output is a proposal, never payment authority (`app/api/intent/compile/route.ts:93`).                                                                                                                                                                     |
| POST `/api/webauthn/options`                                 | Buyer plus signed pending ceremony bound to owned active device (`app/api/webauthn/options/route.ts:12`, `lib/webauthn-server.ts:55`).                                                                                                                                                    |
| POST `/api/webauthn/register`                                | Buyer/device/challenge ownership, origin/rpId, UV and signature verified (`app/api/webauthn/register/route.ts:12`, `lib/webauthn-server.ts:120`).                                                                                                                                         |
| POST `/api/wallet/vault/start`                               | Buyer only; setup cookie has domain-separated MAC, user and 30-minute expiry (`app/api/wallet/vault/start/route.ts:16`, `lib/vault-state.ts:1`).                                                                                                                                          |
| GET `/api/wallet/vault/return`                               | Buyer must match authenticated setup state and exact provider setup token; database upsert cannot refresh another owner's wallet (`app/api/wallet/vault/return/route.ts:75`, `packages/db/src/repos/wallets.ts`).                                                                         |
| GET `/api/wallet/vault/cancel`                               | Clears only the pending caller cookie; safe local redirect; no payment mutation (`app/api/wallet/vault/cancel/route.ts:1`).                                                                                                                                                               |
| POST `/api/merchant/paypal-merchant-id`                      | Merchant persona, server-resolved merchant row; bounded unique id (`app/api/merchant/paypal-merchant-id/route.ts:61`). Format/uniqueness is not provider ownership proof.                                                                                                                 |
| POST `/api/orders/[id]/capture`                              | Merchant session, own merchant id and `findOrderForMerchant`; foreign ids never reach provider (`app/api/orders/[id]/capture/route.ts:101`, `lib/order-ops.ts:477`).                                                                                                                      |
| POST `/api/orders/[id]/refund`                               | Same ownership check; capture must belong to that order; bounded integer money (`app/api/orders/[id]/refund/route.ts:111`, `lib/order-ops.ts:477`).                                                                                                                                       |
| POST `/api/orders/[id]/void`                                 | Same merchant/order ownership before provider (`app/api/orders/[id]/void/route.ts:76`, `lib/order-ops.ts:477`).                                                                                                                                                                           |
| POST `/api/disputes/[id]/decision`                           | Merchant session; merchant id passed to decision store and operation (`app/api/disputes/[id]/decision/route.ts:103`).                                                                                                                                                                     |
| GET `/api/disputes/demo/pdf`                                 | Merchant plus explicitly enabled local fixture gate; unavailable on a deployed app (`app/api/disputes/demo/pdf/route.ts:25`).                                                                                                                                                             |
| GET/POST `/api/mcp/[transport]`                              | Signed bearer verified by agent key; no cookie authority. Order status resolves order/attempt/mandate and caller agent's owner and ACTIVE state (`app/api/mcp/[transport]/route.ts`, `lib/mcp-checkout.ts:269`). Other tools validate signed checkout/mandate chains before side effects. |
| POST `/api/webhooks/paypal`                                  | Public provider endpoint; missing verification id rejected before ingestion; only verified signatures may process (`app/api/webhooks/paypal/route.ts:287`, `packages/webhooks/src/jobs.ts:218`).                                                                                          |
| POST `/shop/checkout`                                        | Public price quote only; validated form/catalog; no wallet or payment authority (`app/shop/checkout/route.ts:30`).                                                                                                                                                                        |
| POST `/lab/device-sign/prepare`, `/lab/device-sign/finalize` | Local loopback, explicit lab flag and non-production restriction (`app/lab/device-sign/vi.ts:23`). Public production callers are refused.                                                                                                                                                 |
| GET `/status`                                                | Public operational report; thrown SQL/provider text removed (`app/status/probe.ts:532`). Does not expose credentials or signed session data.                                                                                                                                              |
| GET `/v/[packetId]/download`, `/v/[packetId]/verify-now`     | Public shareable evidence by bounded `pkt_` id; verifier/download only, no account/payment mutation. The packet is intentionally accessible to its link's recipient (`app/v/[packetId]/download/route.ts:334`, `app/v/[packetId]/verify-now/route.ts:384`).                               |

Regression evidence: `lib/order-ops.test.ts:228`, `:352`, `:479`, `:566` cover foreign orders,
foreign captures and no provider side effect; `lib/mandate-ownership.test.ts:51` and `:92` cover
foreign mandates/agents; `lib/webauthn-server.live.test.ts` covers real cryptographic ownership,
origin, UV, expiry and concurrent replay. Added direct Gate 401/foreign-id tests, suspended-agent MCP
read tests, cross-account/tampered/expired vault state tests, and an atomic PostgreSQL wallet upsert
IDOR test (`packages/db/test/repos.wallet-ownership.live.test.ts:157`). No PayPal success was invented.

## CSRF, cookies, expiry and redirects

State-changing cookie routes run `requireSameOrigin` through `lib/route-boundary.ts:111`.
`lib/same-origin.ts` rejects cross-site Fetch Metadata, opaque Origin and mismatched Origin;
production compares with configured PUBLIC_BASE_URL, not attacker-supplied forwarded Host. Native
clients without Origin remain supported; SameSite=Lax cookies and browser Origin/Fetch Metadata
cover browser cross-site writes. Tests exercise mismatches and forged forwarding headers.
Exceptions: MCP uses bearer authority; webhooks use provider signatures; the PayPal GET callback
uses a MAC bound to user/token/expiry. Cancel clears a pending cookie only.

`lib/session.ts:98` sets HttpOnly, Secure in production and SameSite=Lax. Session encryption uses
iron-session with required secret, rotates on sign-in (`:218`) and keeps its seven-day seal TTL.
Authorization additionally enforces an absolute twelve-hour login anchor (`lib/auth.ts:98`),
including safe integer, nonnegative and bounded clock skew checks. Logout clears the cookie; this
stateless design cannot revoke a stolen copy immediately, so it remains valid until absolute expiry.
The vault cookie uses the same flags, a narrow callback path and 30-minute lifetime.

`lib/next-path.ts:15` rejects absolute/protocol-relative URLs, backslashes and controls;
`lib/wallet-next.ts:4` applies it at both redirect boundaries. Existing redirect rejection tests pass.
Production MCP self-calls pin the configured HTTPS origin (`app/api/mcp/[transport]/endpoint.ts`),
with regression coverage for a hostile metadata-address request origin. Provider approval URLs are
restricted in `lib/wallet-vault.ts`; no user URL is fetched. Signing/model/status base URLs come from
operator configuration. Request headers cannot choose production internal fetch destinations.

## Webhook verification

The inspected configuration has no PAYPAL_WEBHOOK_ID. The HTTP route now returns typed
`CS_INTERNAL` / 503 before constructing provider dependencies or ingesting a delivery; direct route
tests prove this. `packages/webhooks/src/signature.ts:162` sends exact bytes and required headers to
the actual PayPal verifier. Only SUCCESS becomes VERIFIED (`:260`). Worker processing independently
refuses PENDING/FAILED rows (`packages/webhooks/src/jobs.ts:218`). Transient configured-verifier
failures remain durably PENDING for retry and never authorize processing. This is fail closed even
when stored deliveries are acknowledged. No positive live signature-verification result is claimed.

## Headers and browser execution

`proxy.ts:6` creates a random 192-bit nonce per response and overwrites supplied nonce/CSP headers.
Next receives the request CSP and root rendering is dynamic, so framework/inline scripts carry the
nonce. `lib/security-headers.ts:2` uses script nonces and strict-dynamic, no production unsafe-eval;
objects/frames are denied, frame-ancestors none, base/form restrictions apply. Only the actual PayPal
approval origins are allowed for external form navigation. WebAuthn stays same-origin. React inline
style attributes require style-src unsafe-inline; this grants no script execution permission.

`lib/security-headers.ts:21` supplies nosniff, strict-origin-when-cross-origin, X-Frame-Options DENY,
restricted Permissions-Policy and production-only HSTS max-age 31536000/includeSubDomains.
`tests/e2e/security-headers.spec.ts:3` checks document and API response headers and every initial
HTML script nonce; the shared `tests/e2e/security-test.ts:3` fails every flow on console/document CSP
violations. Actual production fetch headers and browser results are recorded in FINAL_REPORT.md.

## Append-only security log

Migration `packages/db/drizzle/0012_security_audit.sql:1` adds bounded actor/action/target/outcome,
UTC timestamptz and optional SHA-256 IP/user-agent hashes. Update/delete and truncate guards are at
lines 23–33. State triggers at lines 101–119 atomically append device/passkey, wallet, mandate,
order/capture/refund/void, webhook and Defender facts. Signing/finalization are both recorded.
The repository (`packages/db/src/repos/security-audit.ts:43`) accepts a closed metadata shape, no
payload/details bag, cookies, tokens or wallet/card contents. HTTP request context and outcomes use
`lib/security-audit.ts:122`; raw IP/user-agent values are hashed, never stored.

Database state facts are in the same transaction as the successful change. HTTP companion telemetry
is best effort: code-only warnings report append failure and never retry a payment. DB facts have no
request metadata when none is available. A privileged database owner can disable triggers; deploy
with a separate restricted application role and preserve administrator controls/backups. No claim
of protection against a malicious database superuser is made.

Fresh PostgreSQL acceptance applies the migration chain twice; both exit 0 and both immutable guards
exist. Live tests reject UPDATE/DELETE/TRUNCATE and verify hash-only metadata. Real signup/password
sign-in rows, persisted order-create rows and browser-finalized mandate rows are asserted against
owned fresh databases (`lib/security-audit.live.test.ts:31`, `tests/e2e/agent-chat.spec.ts:158`,
`packages/db/test`). Order persistence proof is distinct from live PayPal acceptance. See the exact
migration and verification output in FINAL_REPORT.md.

Human-only production migration, webhook registration/delivery and account ownership checks are at
the top of HUMAN_TODO.md. The dependency results below retain all remaining advisories explicitly.

## Dependency audit

The initial real `pnpm audit` returned exit 1: **29 vulnerabilities; 1 low, 17 moderate, 8 high,
3 critical**. Registry versions and the advisory patch ranges were checked before changing pins.

Patched within the installed major versions: Next/ESLint config 16.4.5, Zod 4.6.6, Undici 7.30.1,
Vite 8.3.3 and cross-spawn 7.1.0. Overrides are version-scoped in `pnpm-workspace.yaml`; the global
one-day release-age policy remains enabled. Manifest pins and `pnpm-lock.yaml` agree.

The Next patch addresses the affected Next 16 range in
[GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw). Zod's patched version is
documented in [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), and
cross-spawn's Windows fix in [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).

After the changes, `pnpm audit --json` returned exit 1 with this actual summary:

```json
{ "info": 0, "low": 0, "moderate": 3, "high": 0, "critical": 0 }
```

The remaining moderate advisories are esbuild under drizzle-kit
([GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)) and minimatch 10 under
TypeScript ESLint ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249),
[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)). Their published fixes require
esbuild 0.25+ and minimatch 11.0.8+, outside these callers' existing compatibility ranges. This pass
does not force those breaking development-tool upgrades. This is not a zero-advisory claim.
