# Photon Trail

Photon Trail has a dashboard for transactions synced from Plaid and a separate browser demo for matching sample receipts.

## Try the reconciliation studio

```bash
npm ci
npm test
npm run dev
```

Open [the studio](http://localhost:3000/demo) to apply a sample bank import, interrupt it, or replay it. The studio uses fictional transactions. It saves the ledger, category edits and match decisions in `sessionStorage` for this tab. It never reads your linked accounts or sends receipt matches to Postgres.

Open [the Counterform review](http://localhost:3000/demo?review=CP-276) to start with two $54.70 charges and no saved decisions. Receipt `CP-276` identifies the October 27 proof run, even though the October 28 charge ranks first. Opening this link leaves your saved sample alone until you make an edit.

Run `npm run demo:export` to write a standalone copy to `dist/demo/index.html`. The same query string opens the review there.

## Connect the dashboard

Copy `.env.example` to `.env.local` and configure Postgres, NextAuth, Google sign in, Plaid and the token encryption key. Set `DATABASE_URL` in your shell before running `npm run db:migrate`, then restart the development server. Without a database URL, the home page opens the demo.

When you sign in and link an account, the server stores the encrypted Plaid access token in Postgres. A sync writes transactions and retains removed rows. It records the cursor and sync time only after the last page succeeds. Webhook sync requires `PLAID_WEBHOOK_SECRET`.

The dashboard shows posted debits minus credits for each currency. Pending charges appear in the transaction list but do not affect totals. Manual categories persist in Postgres. When Plaid links a posted charge to a pending charge on the same item, the posted charge inherits the category unless it already has a manual edit.

## License

MIT
