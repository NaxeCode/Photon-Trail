# Photon Trail

A personal finance and bank reconciliation app built with Next.js, TypeScript, Plaid, and PostgreSQL. It matches incoming bank transactions to receipts, handles pending holds that change or disappear on reimport, and keeps manual category overrides intact across syncs.

![Reconciliation studio screenshot](docs/images/reconciliation-studio.png)

**[Try the interactive demo in your browser](https://naxe.dev/labs/photon-trail/)**

## How it works

• **Idempotent Plaid sync:** `lib/plaid-sync.ts` upserts transactions by provider ID, soft removes withdrawn holds, and only advances the sync cursor after a full page succeeds. User category overrides live in a separate column so reimports never wipe them out.
• **Receipt matching:** `lib/reconciliation/matching.ts` ranks candidate ledger entries using character trigram TF-IDF on merchant names combined with amount and date proximity. Low confidence matches abstain and close calls get flagged for review.
• **Database replay tests:** `__tests__/sync-postgres.test.ts` runs real Drizzle migrations against disposable PGlite, simulates a mid sync provider failure after page 1, adds a manual category override, and replays the pages to confirm final row counts, overrides, and cursors match.
• **Optional AI categorization:** In the connected app, OpenAI suggests categories with confidence scores (rate limited and Zod validated) that you can override in the UI.

## Running locally

Requires Node.js 20+. The interactive browser demo runs with no database or API keys:

```sh
npm ci
npm run dev
```

Open `http://localhost:3000/demo` (or open `docs/demo/index.html` directly in a browser). You can test category overrides, simulate an interrupted import, and replay the feed to verify idempotency.

Run the test suite and production build:

```sh
npm test
npm run build
```

## Connected app setup

For live Plaid Link, Google auth, and Neon/PostgreSQL storage, copy `.env.example` to `.env.local`, fill in your NextAuth, Google OAuth, Plaid sandbox, and token encryption keys (plus an optional `OPENAI_API_KEY`), then run:

```sh
npm run db:migrate
npm run dev
```

Plaid access tokens are encrypted at rest.

## License

MIT. See [LICENSE](LICENSE).
