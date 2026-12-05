# Priority g startup configuration (4 December 2026, IST)

packages/core/test/production-env.test.ts removes every required production variable and checks
fail-closed names-only diagnostics, origin restrictions, explicit model selection and private Gate
key shape. apps/vi/tests/test_startup.py removes every required signer setting and proves ASGI
startup fails. apps/web/test/production-config-loader.test.ts loads the real Next production
server configuration in a clean child process, catching imports that build tooling alone masks.
Readiness uses the same production validator as web/worker startup.

# Priority g readiness boundaries (4 December 2026, IST)

Origin authority: public-base-url.test.ts and the vault start/cancel tests cover forged Host,
forwarding headers and request URLs; WebAuthn uses the same tested relying-party configuration.
Health: readiness.test.ts covers unavailable configuration, database, migrations, signer and timeouts;
readiness-signing.test.ts uses a real local HTTP listener and failed DB connection. The migrated
PostgreSQL readiness.live.test.ts verifies exact migration history and unchanged data/relations.

# Priority f hardening (4 December 2026, IST)

Final security pass: `apps/web/lib/vault-state.test.ts` and vault callback tests reject foreign-user,
expired, malformed and tampered pending approvals; PostgreSQL wallet ownership tests reject a
cross-owner token conflict without modifying payer fields. Gate route tests reject anonymous and
foreign-owned mandate/agent requests; MCP route tests reject suspended-agent status reads. Direct
webhook configuration tests prove an absent verification id returns 503 before ingestion. Status
tests prove dependency diagnostics remain private while local timeout/404 messages remain useful.
The route matrix also covers all six non-API handlers; auth tests reject invalid/future session anchors.

EC-PRIV-2/3: security-audit.live.test.ts verifies metadata, timestamps, hash constraints and rejection of
UPDATE/DELETE/TRUNCATE in a fresh database. Web security-audit tests check concurrent request isolation,
credential redaction, failed sign-in and rate-limit outcomes. security-audit.live.test.ts in the web
package exercises real password authentication and PostgreSQL rows. The browser signing flow asserts
mandate sign/finalize rows; repos.orders.live.test.ts asserts the atomic order-create persistence event.
These are database/browser proofs, not additional PayPal sandbox acceptance claims.

`apps/web/lib/api-boundaries.test.ts` exercises every API entry point for invalid query input and
oversized streamed bodies. `route-boundary.test.ts` covers malformed ids and exception/SQL redaction.
M14's route tests reject foreign-owner order reads even with a valid agent bearer. Mandate route tests
reject injected identity fields before signing. Existing order route tests retain merchant ownership,
malformed JSON, enum, line-count and money rejection cases. No core public contracts were changed.

# WP-14 transport checks

The repository-wide generated ledger remains [EDGE_CASES.md](EDGE_CASES.md).
Spec §12 has no rows tagged M14; WP-14's transport acceptance checks are in
`apps/web/app/api/mcp/[transport]/route.test.ts` and `apps/web/lib/mcp-token.test.ts`.

- Missing, forged, expired, or non-agent bearers are refused before a tool executes.
- Missing signing configuration refuses token issuance/verification.
- Wrong signing keys, missing expiry, and a different audience are rejected.
- Missing VI configuration refuses chain verification; `submit_checkout` returns the real
  Gate's BLOCKED reasons. This does not prove a successful purchase.
- A checkout cart's bigint unit amounts are converted to decimal strings for its JSON row.
- Static signing secrets in tests were replaced with random runtime keys. Historical exceptions
  require an exact value and path and apply only to the triggering Gitleaks rule.

## P0-6 — the payment path, added 2026-10-26

`apps/web/lib/mcp-checkout.ts` composes the Gate for `submit_checkout` and records the decision; its
failure modes are covered by the route test and by `scripts/agent-acceptance.mts`:

- **An unconfigured Gate fails closed, with no outbound call.** Without `GATE_SIGNING_KEY` /
  `VI_SERVICE_*` the tool answers `CS_INTERNAL` and a sentence, and `fetch` is never called
  (`route.test.ts`, "fails closed on submission when the Gate is not configured").
- **An unreadable Gate answer is never permission.** `toGateOutcome` refuses a `submit_checkout`
  result whose `status` is missing or unknown (`packages/agent/test/tools.test.ts`).
- **Order status reads our own table.** An unknown order is `CS_NOT_FOUND`; a database failure is
  reported as a failure, never as "no such order" (`route.test.ts`).
- **The agent cannot aim at another mandate.** `submit_checkout`'s operation refuses a `mandate_id`
  the session is not bound to, before the merchant sees the call
  (`packages/agent/test/tools.test.ts`).
- **The wire shapes are §8.9's.** Tool results carry `price_minor`, `ships_in_days`, `checkout_id`
  and `total_minor`; a route that leaked our internal camelCase made every agent query find zero
  items, which is recorded in the mapper's comment rather than discovered twice.

## P0 post-purchase money movement — the merchant routes, added 2026-11-15

`apps/web/app/api/orders/[id]/{capture,void,refund}/route.ts` + `apps/web/lib/order-ops.ts` (D-061).
The arithmetic, the state machine and the deterministic request ids are `packages/orders`'; these are the
rows tagged to those routes.

- **EC-CAP-3 / EC-CAP-4** — an over-capture is refused before any HTTP request, and a `PENDING` capture
  ships nothing. The route adds no amount of its own (`capture` takes lines, carrier and tracking), and it
  reports `paypalCalls: ['capture']` for a pending capture rather than claiming a tracker
  (`apps/web/lib/order-ops.test.ts`, `packages/orders/test/capture.test.ts`).
- **EC-SPLIT-2** — a tracking-only shipment moves no money and reports `captureId: null`
  (`apps/web/lib/order-ops.test.ts`).
- **EC-REF-2** — an over-refund is refused locally with no PayPal call. The route adds the other half: the
  requested currency must be the capture's, or `CS_CURRENCY_MISMATCH` before `refund()` runs
  (`apps/web/lib/order-ops.test.ts`, `packages/orders/test/refund.test.ts`).
- **EC-REF-4** — an open dispute blocks a direct refund and the refusal reaches the merchant as
  `DEF_WRONG_STATE` (409) with the accept-claim / make-offer routes in `details`; no audit row is written
  (`apps/web/lib/order-ops.test.ts`, `apps/web/app/api/orders/[id]/refund/route.test.ts`).
- **EC-IDEM-5 / EC-IDEM-6** — the refund route **requires** an `idempotencyKey`; a body without one is a
  400 and never reaches the refund, and the same key twice is one refund and one PayPal call
  (`apps/web/app/api/orders/[id]/refund/route.test.ts`, `packages/orders/test/refund.test.ts`).
- **EC-MDT-3 / EC-TIME-5** — `REVOKED` writes `CANCELLED` and `EXPIRED` writes `AUTH_EXPIRED`; the void
  route only closes the enum (`OUT_OF_STOCK`, `REVOKED`, `CANCELLED`, `EXPIRED`) and never picks a status
  itself (`apps/web/app/api/orders/[id]/void/route.test.ts`, `packages/orders/test/void-reauthorize.test.ts`).
- **Merchant isolation (D-059, §7.2)** — a guessed `ord_...`, an order belonging to another merchant, and a
  capture belonging to another merchant are all `CS_NOT_FOUND`, with no PayPal call and no audit row. The
  predicate is the SQL join in `findOrderForMerchant` / `findCaptureForMerchant`, asserted against real
  Postgres (`packages/db/test/repos.orders.live.test.ts`,
  `apps/web/lib/order-ops.test.ts`).
- **A refusal is not an event.** A failed capture, a refused refund and an audit-chain failure write no
  `audit_log` row claiming the money moved (`apps/web/lib/order-ops.test.ts`).
- **§0 money discipline** — every amount out is `{ minor: "<decimal string>", currency }`; a float, an
  exponent or a negative minor is a 400 at the route (`apps/web/app/api/orders/[id]/refund/route.test.ts`).

## 2 December 2026 (IST): recovery and actual sandbox money movement

Wallet page and vault start/return/cancel tests cover internal, external, scheme-relative, backslash
and repeated destinations, successful save, cancellation and retry errors. `app/agent/page.view.test.tsx`
names no-wallet/no-device states; `tests/e2e/agent-chat.spec.ts` exercises Wallet -> Agent and browser
signing. Existing ceremony refusal tests still require no signature/finalize on cancellation.
EC-REF-1: `scripts/sandbox-post-purchase.ts` calls the production refund implementation for real
USD 0.50 and validates independent refund/capture GETs. A saved-wallet authorize-only order was really
voided and re-read. See `verification/sandbox-post-purchase.md` for IDs and storage/ledger limits.

### Server-verified buyer step-up (2 December 2026, IST)

D4 / §8.5 / EC-FAM-1: `apps/web/lib/webauthn-server.live.test.ts` verifies enrollment and real ES256 assertions; wrong origin, rpId, challenge, credential, signature or UV refuses. Expiry, absent proofs, cross-mandate scopes, stale signCount, concurrent replay and counterless passkeys are covered against PostgreSQL. The finalize boundary requires proof, and pending-session tests assert a rejected step-up reaches neither vi nor mandate writes. WebAuthn HTTP boundary tests cover anonymous/non-buyer refusal and cookie ownership.

## 2 December 2026 (IST): real-user isolation and fixture boundaries

- Seed without a saved wallet/device: packages/db/test/seed.test.ts asserts that two seed runs leave devices, wallets and wallet caps empty; buyer UI retains its no-wallet state.
- Production Defender fixture reads: apps/web/lib/defender-demo.test.ts checks production denial with the fixture flag enabled, including cached PDF and verifier-row readers; fixture packet selection returns null. Existing dispute-queue tests check the production flag boundary. Real queues continue to read stored disputes and packets.
- Global assessment queue contamination: packages/db/test/repos.defender-queue.live.test.ts owns a migrated disposable database, reseeds candidates before each test and asserts exact ordering and pagination. Other DB files own separate databases; cleanup cannot sweep operator or sibling-suite rows.
- Missing E2E merchant: tests/e2e/global-setup.ts seeds its store before tests; seed-merchant-dispute.ts throws when that store is absent, never inventing a fallback id.
