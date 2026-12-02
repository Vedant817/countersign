# Real sandbox post-purchase verification — 2 December 2026 (IST)

Branch `prod/real-users`, starting at `11529fd`. Sandbox only; no deployment or main changes.

```text
refund_id=98765900T3226093N status=COMPLETED amount=USD 0.50 capture_id=1RW83813UF1873306 capture_status=PARTIALLY_REFUNDED
authorize_order_id=70S578725G915702Y authorization_id=6D441676V57765432 status=CREATED
void_order_id=70S578725G915702Y authorization_id=6D441676V57765432 status=VOIDED amount=USD 1.00
exit=0
```

`apps/web/scripts/sandbox-post-purchase.ts` calls the production `packages/orders.refund` function
with an exact `money(50n, 'USD')` and fixed caller idempotency key. Its PayPal client has no transport
override. Independent GETs validate the refund, capture and authorization with the exported PayPal
zod schemas, then check the expected amounts/currency/status. The saved-wallet AUTHORIZE order
uses `wal_01M8TXTK834FN7MQZD0AXKH4Q3`, deterministic create/authorize request IDs, and the existing
`voidRequestId` function. No capture was made on that order.

The original USD 1.00 smoke capture (`7SD64558JU674115U` / `1RW83813UF1873306`) bypassed Countersign's
checkout and has no application order/capture rows. The refund probe therefore imports the actual
PayPal capture into an **in-memory application verification store**, clears synthetic mandate/attempt
provenance, and refuses any budget hook. It does not invent a signed Gate decision or insert false
checkout provenance into Postgres. This proves real PayPal movement through the production refund
implementation; it does **not** prove the merchant HTTP route, durable refund persistence, audit
chain, signed checkout, or ledger acceptance. The void proves the real client/API path, not the
merchant HTTP route or `voidRemainder`'s ledger release.

The sanitized JSON receipt is committed alongside this report. With that receipt present, rerunning
the script only performs GETs; it does not repeat the movements. Before an initial refund call, a
pending marker is written outside the repository; an interrupted run requires reconciliation.
Do not delete the receipt to repeat the probe. No provider token, cookie, password, or database URL
is written to this report or printed.

Run from the repository root:

```powershell
node --env-file=.env.local ./node_modules/tsx/dist/cli.mjs apps/web/scripts/sandbox-post-purchase.ts
```

Node in this shell is v22.23.3 (repository engines request >=24); pnpm is 12.8.1. Final full checks
and browser results are recorded in `docs/FINAL_REPORT.md` with their measured exit codes.
