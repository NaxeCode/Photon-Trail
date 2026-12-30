# clearledger

Personal finance pipeline that syncs bank transactions through Plaid into PostgreSQL, reconciles receipts against posted charges, and preserves manual edits across reimports.

Previously named `Photon-Trail`.

## What it does

* Connects bank accounts through Plaid Link and exchanges tokens strictly on the server, storing access tokens encrypted at rest.
* Pulls transaction additions, edits, and removals incrementally with Plaid cursors.
* Matches receipts to bank transactions and keeps user confirmed matches and category overrides intact when a sync retries or replays.
* Batches uncategorized transactions for AI category suggestions with confidence scores, validating every response with Zod before writing to PostgreSQL.

## Stack

* **Frontend:** Next.js, React, TypeScript, Tailwind CSS, SWR
* **Backend:** Plaid API, NextAuth, OpenAI SDK, Zod
* **Database:** PostgreSQL (Neon) with Drizzle ORM
* **Tests:** Vitest (including database backed sync tests via PGlite)

## Running locally

```bash
npm install
npm test
npm run dev
```

Copy `.env.example` to `.env.local` and supply your PostgreSQL, NextAuth, and Plaid credentials before running the full sync flow.

## License

MIT
