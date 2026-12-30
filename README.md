# Photon Trail

Photon Trail compares receipts with bank transactions. Sign in to save decisions in Postgres, or open [the studio](http://localhost:3000/demo) to try the same decision rules with fictional data. The studio saves changes in this tab only. [The Counterform example](http://localhost:3000/demo?review=CP-276) opens two charges for $54.70. The receipt identifies the October 27 proof run.

## Local checks

```bash
npm ci
npm test
npm run build
npm run demo:export
```

The tests apply the Drizzle migrations to PGlite and use local bank fixtures and signing keys. The export writes a standalone studio to `dist/demo/index.html`.

## Connect an account

Copy `.env.example` to `.env.local` and configure Google sign in, NextAuth, Plaid and the token encryption key. Set `DATABASE_URL` to a Neon or standard Postgres connection string in your shell and in the app. Run `npm run db:migrate`, then `npm run dev`. Without a database connection string the home page opens the sample studio.

Plaid sync fetches every page before opening a transaction. If the feed changes during pagination, sync discards those pages and restarts from the original cursor, with three attempts in total. It locks the bank connection and checks its version and cursor. A stale writer saves nothing. Bank entries, reopened matches, audit events and the new checkpoint commit together. Removed entries stay on file. A posted charge inherits the manual category of its linked pending charge unless the posted charge already has an override.

The webhook requires an ES256 token in `Plaid-Verification`. It checks the signature against Plaid's public key, rejects tokens older than five minutes and verifies the SHA256 digest of the original body. Leave `PLAID_WEBHOOK_SECRET` blank. Remove any `secret` parameter from previously registered webhook URLs. If three sync attempts conflict, the webhook returns HTTP 503 so Plaid can retry.

## Reconcile receipts

Open Reconciliation from the dashboard. Choose a CSV file up to 2 MB with this header and column order:

```csv
reference,date,merchant,amount,currency,memo
CP-276,2025-10-27,Counterform Press,54.70,USD,Proof run
```

Use calendar dates, amounts with at most two decimal places and uppercase ISO currency codes. The importer reports rejected lines and saves valid rows as integer cents in `receipts`. A file fingerprint prevents repeat imports for the same user and account scope. Identical purchases on separate rows stay distinct.

Choose a bank entry and confirm it, or mark the receipt unmatched. Postgres reserves each receipt and transaction for one active decision in `matches`. A withdrawal, a change in amount or currency, or a date shift of more than three days since confirmation reopens the match for review. Category edits leave it confirmed. Mark the receipt unmatched to release the claim before switching entries.

Decision history comes from the immutable `match_events` log. Download differences as CSV or JSON to see unmatched entries and both sides of each open review, with reasons.

## License

MIT
