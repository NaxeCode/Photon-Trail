import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewDesk } from "@/app/reconciliation/review-desk";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { confirmMatch, listReconciliationState, markUnmatched } from "@/lib/reconciliation/service";
import { syncPlaidItem } from "@/lib/plaid-sync";
import { updateManualCategory } from "@/lib/data";
import { importReceipts } from "@/lib/reconciliation/import";
import { exportDifferences } from "@/lib/reconciliation/export";
import { GET as readState } from "@/app/api/reconciliation/route";
import { POST as decide } from "@/app/api/reconciliation/confirm/route";
import { POST as upload } from "@/app/api/reconciliation/import/route";
import { GET as download } from "@/app/api/reconciliation/export/route";
import { getServerAuthSession } from "@/lib/auth";

const pg = new PGlite();
const db = drizzle(pg, { schema });
vi.mock("@/lib/db", () => ({ getDb: () => db }));
vi.mock("@/lib/auth", () => ({ getServerAuthSession: vi.fn() }));
vi.mock("react", async (original) => ({ ...(await original<typeof React>()), cache: (fn: unknown) => fn }));
const { requestPage } = vi.hoisted(() => ({ requestPage: vi.fn() }));
vi.mock("@/lib/plaid", () => ({ plaidClient: { transactionsSync: requestPage } }));
vi.mock("@/lib/crypto", () => ({ decryptSecret: () => "fixture" }));

beforeAll(() => migrate(db, { migrationsFolder: "drizzle" }), 20000);
afterAll(() => pg.close());

async function ledger(name: string) {
  const [user] = await db.insert(schema.users).values({ name }).returning();
  const [item] = await db.insert(schema.plaidItems).values({
    id: name, userId: user.id, accessTokenEncrypted: "fixture",
  }).returning();
  const source = {
    userId: user.id, plaidItemId: item.id, sourceImportFingerprint: "c".repeat(64),
    merchant: "Counterform Press", occurredOn: "2025-10-27", amountCents: 5470, currency: "USD",
  };
  const receipts = await db.insert(schema.receipts).values([2, 3].map((sourceRowNumber) => ({
    ...source, referenceCode: `CP-${sourceRowNumber}`, sourceRowNumber,
  }))).returning();
  const transactions = await db.insert(schema.transactions).values([1, 2].map((n) => ({
    userId: user.id, plaidItemId: item.id, plaidId: `${name}-${n}`, amount: "54.70",
    postedAt: new Date("2025-10-27"),
  }))).returning();
  return { userId: user.id, item, receipts, transactions };
}

it("enforces both active claim indexes and owner relationships even outside the service", async () => {
  const { userId, receipts, transactions } = await ledger("constraints");
  const foreign = await ledger("foreign");
  const pair = { userId, receiptId: receipts[0].id, transactionId: transactions[0].id, reason: "Reviewed" };
  const [match] = await db.insert(schema.matches).values({ ...pair, status: "needs_review", reopenReason: "Changed" }).returning();
  const claim = { ...pair, status: "confirmed" as const };
  await expect(db.insert(schema.matches).values({ ...claim, transactionId: transactions[1].id }))
    .rejects.toMatchObject({ code: "23505", constraint: "matches_active_receipt" });
  await expect(db.insert(schema.matches).values({ ...claim, receiptId: receipts[1].id }))
    .rejects.toMatchObject({ code: "23505", constraint: "matches_active_transaction" });
  await db.update(schema.matches).set({ status: "unmatched", reopenReason: null }).where(eq(schema.matches.id, match.id));
  await expect(db.insert(schema.matches).values({ ...claim, receiptId: foreign.receipts[0].id }))
    .rejects.toMatchObject({ code: "23503" });
  await expect(db.insert(schema.matches).values({ ...claim, transactionId: foreign.transactions[0].id }))
    .rejects.toMatchObject({ code: "23503" });
  const [replacement] = await db.insert(schema.matches).values(claim).returning();
  const event = { ...pair, matchId: replacement.id, eventType: "confirmed", actor: "user", newStatus: "confirmed" as const, version: 1 };
  await expect(db.insert(schema.matchEvents).values({ ...event, userId: foreign.userId }))
    .rejects.toMatchObject({ code: "23503" });
  const [saved] = await db.insert(schema.matchEvents).values(event).returning();
  const audit = eq(schema.matchEvents.id, saved.id);
  await expect(db.update(schema.matchEvents).set({ reason: "Rewrite" }).where(audit)).rejects.toMatchObject({ code: "55000" });
  await expect(db.delete(schema.matchEvents).where(audit)).rejects.toMatchObject({ code: "55000" });
  await expect(pg.exec("TRUNCATE match_events")).rejects.toMatchObject({ code: "55000" });
  expect(await db.select().from(schema.matchEvents).where(audit)).toEqual([saved]);
});

async function sync(itemId: string, changes: { added?: object[]; modified?: object[]; removed?: object[] }) {
  const [item] = await db.select().from(schema.plaidItems).where(eq(schema.plaidItems.id, itemId));
  requestPage.mockResolvedValueOnce({
    data: { added: [], modified: [], removed: [], ...changes, next_cursor: `page${item.syncVersion + 1}`, has_more: false },
  });
  return syncPlaidItem(item);
}

it("serializes competing claims, rejects stale decisions and releases both sides on unmatch", async () => {
  const { userId, receipts, transactions } = await ledger("race");
  const pair = { receiptId: receipts[0].id, transactionId: transactions[0].id, expectedVersion: 0 };
  const results = await Promise.allSettled(receipts.map(({ id }) => confirmMatch(userId, { ...pair, receiptId: id })));
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
  const [claim] = (await listReconciliationState(userId)).matches;
  await expect(confirmMatch(userId, { ...pair, receiptId: claim.receiptId, transactionId: transactions[1].id, expectedVersion: 1 }))
    .rejects.toMatchObject({ code: "conflict" });
  await expect(markUnmatched(userId, { receiptId: claim.receiptId, expectedVersion: 0 }))
    .rejects.toMatchObject({ code: "conflict" });
  await markUnmatched(userId, { receiptId: claim.receiptId, expectedVersion: 1, reason: "Wrong charge" });
  const other = receipts.find((r) => r.id !== claim.receiptId)!;
  await confirmMatch(userId, { ...pair, receiptId: other.id });
  await confirmMatch(userId, { receiptId: claim.receiptId, transactionId: transactions[1].id, expectedVersion: 2 });
  const result = await listReconciliationState(userId);
  expect(result.matches.filter((m) => m.status === "confirmed")).toHaveLength(2);
  expect(result.events.filter((e) => e.receiptId === claim.receiptId).map((e) => e.newStatus))
    .toEqual(["confirmed", "unmatched", "confirmed"]);
});

it.each([
  ["amount", { amount: 54.71 }],
  ["currency", { iso_currency_code: "EUR" }],
  ["date", { date: "2025-10-31" }],
] as const)("reopens once when the bank changes the %s relative to the confirmation", async (field, change) => {
  const { userId, item, receipts, transactions } = await ledger(field);
  const pair = { receiptId: receipts[0].id, transactionId: transactions[0].id };
  await confirmMatch(userId, { ...pair, expectedVersion: 0 });
  const bank = { transaction_id: transactions[0].plaidId, amount: 54.70, date: "2025-10-30", category: ["New"] };
  await sync(item.id, { modified: [bank] });
  expect((await listReconciliationState(userId)).matches[0].status).toBe("confirmed");
  await sync(item.id, { modified: [{ ...bank, ...change }] });
  await sync(item.id, { modified: [{ ...bank, ...change }] });
  const state = await listReconciliationState(userId);
  expect(state.matches).toMatchObject([{ status: "needs_review", version: 2, reopenReason: expect.stringContaining(field) }]);
  expect(state.events.map((e) => e.eventType)).toEqual(["confirmed", "reopened"]);
  await expect(confirmMatch(userId, { ...pair, expectedVersion: 1 })).rejects.toMatchObject({ code: "conflict" });
  await confirmMatch(userId, { ...pair, expectedVersion: 2 });
  await sync(item.id, { modified: [{ ...bank, ...change }] });
  expect((await listReconciliationState(userId)).matches[0]).toMatchObject({ status: "confirmed", version: 3, reopenReason: null });
});

it("rolls back the bank update, reopening and checkpoint together if audit insertion fails", async () => {
  const { userId, item, receipts, transactions } = await ledger("audit");
  await confirmMatch(userId, { receiptId: receipts[0].id, transactionId: transactions[0].id, expectedVersion: 0 });
  await pg.exec(`ALTER TABLE match_events ADD CONSTRAINT simulate_failure CHECK ("eventType" <> 'reopened') NOT VALID`);
  try {
    await expect(sync(item.id, { removed: [{ transaction_id: transactions[0].plaidId }] })).rejects.toMatchObject({ code: "23514" });
  } finally {
    await pg.exec("ALTER TABLE match_events DROP CONSTRAINT simulate_failure");
  }
  const state = await listReconciliationState(userId);
  expect(state.transactions.find((t) => t.id === transactions[0].id)?.removed).toBe(false);
  expect(state.matches[0]).toMatchObject({ status: "confirmed", version: 1 });
  expect(state.events).toHaveLength(1);
  const [saved] = await db.select().from(schema.plaidItems).where(eq(schema.plaidItems.id, item.id));
  expect(saved).toMatchObject({ cursor: null, syncVersion: 0, lastSyncedAt: null });
});

const receiptFile = [
  "reference,date,merchant,amount,currency,memo",
  'CP-276,2025-10-27,"Counterform, Press",54.70,USD,Proof',
  'CP-276,2025-10-27,"Counterform, Press",54.70,USD,Proof',
  "Bad,2025-10-27,Store,10.001,USD,Too precise",
].join("\n");

function post(path: string, body: object) {
  return new Request(`http://localhost/api/reconciliation/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}

it("requires a session on every route, including downloads", async () => {
  vi.mocked(getServerAuthSession).mockResolvedValue(null);
  const responses = await Promise.all([
    readState(), decide(post("confirm", {})), upload(post("import", {})),
    download(new Request("http://localhost/api/reconciliation/export")),
  ]);
  for (const response of responses) expect(response.status).toBe(401);
});

it("persists the Counterform decision across sessions and exports the reopened pair after withdrawal", async () => {
  const [user, other] = await db.insert(schema.users).values([{ name: "Northline" }, { name: "Elsewhere" }]).returning();
  const itemId = "northline";
  await db.insert(schema.plaidItems).values({ id: itemId, userId: user.id, accessTokenEncrypted: "fixture" });
  const charge = { transaction_id: "NL-103", account_id: "operating", name: "Counterform Press", amount: 54.7,
    date: "2025-10-27", iso_currency_code: "USD", category: ["Shopping"] };
  await sync(itemId, { added: [charge, { ...charge, transaction_id: "NL-104" }] });
  const session = vi.mocked(getServerAuthSession);
  session.mockResolvedValue({ user: { id: user.id }, expires: "2030-01-01" });
  const file = { csv: receiptFile, plaidItemId: itemId, accountId: "operating" };
  const imported = await upload(post("import", file));
  expect(await imported.json()).toMatchObject({ importedRows: 2, rejectedRows: 1, duplicateFile: false,
    rejected: [{ line: 4, reason: expect.stringContaining("amount") }] });
  const duplicate = await upload(post("import", file));
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({ importedRows: 0, duplicateFile: true });

  const state = await listReconciliationState(user.id);
  expect(state.receipts.map((r) => [r.referenceCode, r.amountCents])).toEqual([["CP-276", 5470], ["CP-276", 5470]]);
  const bank = state.transactions.find((t) => t.plaidId === "NL-103")!;
  const pair = { receiptId: state.receipts[0].id, transactionId: bank.id, expectedVersion: 0 };
  const confirmation = await decide(post("confirm", pair));
  expect(confirmation.status).toBe(200);
  session.mockResolvedValueOnce(null);
  expect((await readState()).status).toBe(401);
  session.mockResolvedValue({ user: { id: user.id }, expires: "2031-01-01" });
  expect(await (await readState()).json()).toMatchObject({
    matches: [{ status: "confirmed", transactionId: bank.id, version: 1 }],
    events: [{ eventType: "confirmed", previousStatus: null, actor: "user" }],
  });
  const confirmed = await listReconciliationState(user.id);
  const view = renderToStaticMarkup(React.createElement(ReviewDesk, { initialState: confirmed }));
  expect(view).toContain("CP-276");
  expect(view).toContain("NL-103");
  expect(view).toContain("Confirmed by reviewer.");
  const json = () => download(new Request("http://localhost/api/reconciliation/export?format=json"));
  expect(await (await json()).json()).toHaveLength(2);
  await updateManualCategory(user.id, bank.id, "Printing");
  await sync(itemId, { modified: [{ ...charge, category: ["Supplies"] }] });
  expect((await listReconciliationState(user.id)).matches[0].status).toBe("confirmed");
  const withdrawal = { removed: [{ transaction_id: "NL-103" }] };
  await sync(itemId, withdrawal);
  await sync(itemId, withdrawal);
  const reloaded = await listReconciliationState(user.id);
  expect(reloaded.matches).toMatchObject([{ status: "needs_review", reopenReason: expect.stringContaining("withdrew"), version: 2 }]);
  const review = renderToStaticMarkup(React.createElement(ReviewDesk, { initialState: reloaded }));
  expect(review).toContain("Needs review");
  expect(review).toContain("The bank withdrew this transaction.");
  expect(review).toContain("Mark unmatched");
  expect(reloaded.events).toMatchObject([
    { eventType: "confirmed", version: 1 },
    { eventType: "reopened", actor: "sync", previousStatus: "confirmed", newStatus: "needs_review", version: 2 },
  ]);
  expect((await decide(post("confirm", { ...pair, expectedVersion: 2 }))).status).toBe(409);
  expect((await decide(post("confirm", { ...pair, receiptId: state.receipts[1].id }))).status).toBe(409);
  expect((await decide(post("confirm", { ...pair, expectedVersion: 2,
    transactionId: state.transactions.find((t) => t.plaidId === "NL-104")!.id }))).status).toBe(409);
  const unresolved = await (await json()).json();
  expect(unresolved).toHaveLength(4);
  expect(unresolved).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "receipt", reference: "CP-276", status: "needs_review", reason: expect.stringContaining("withdrew") }),
    expect.objectContaining({ kind: "transaction", reference: "NL-103", status: "needs_review" }),
    expect.objectContaining({ kind: "transaction", reference: "NL-104", status: "unmatched" }),
  ]));
  const csv = await download(new Request("http://localhost/api/reconciliation/export?format=csv"));
  expect(csv.headers.get("content-type")).toContain("text/csv");
  const text = await csv.text();
  expect(text).toContain('"Counterform, Press"');
  expect(text).toContain("NL-103");
  expect(text).toContain("needs_review");

  session.mockResolvedValue({ user: { id: other.id }, expires: "2030-01-01" });
  expect((await decide(post("confirm", pair))).status).toBe(404);
  expect((await upload(post("import", file))).status).toBe(404);
  expect(await (await json()).json()).toEqual([]);
  expect(await (await readState()).json()).toEqual({ receipts: [], transactions: [], matches: [], events: [] });
  expect((await listReconciliationState(user.id)).events).toHaveLength(2);
});

it("scopes duplicate files and match candidates by user and bank account", async () => {
  const owner = await ledger("accounts");
  const other = await ledger("separate");
  const [first, second] = owner.transactions;
  await db.update(schema.transactions).set({ accountId: "one" }).where(eq(schema.transactions.id, first.id));
  await db.update(schema.transactions).set({ accountId: "two" }).where(eq(schema.transactions.id, second.id));
  const file = { csv: receiptFile, accountId: "one" };
  const reports = await Promise.all([importReceipts(owner.userId, file), importReceipts(owner.userId, file)]);
  expect(reports.map((r) => r.importedRows).sort()).toEqual([0, 2]);
  expect((await importReceipts(owner.userId, { ...file, accountId: "two" })).importedRows).toBe(2);
  expect((await importReceipts(other.userId, { csv: receiptFile })).importedRows).toBe(2);
  const receipt = (await listReconciliationState(owner.userId)).receipts.find((r) => r.accountId === "one")!;
  for (const transaction of [second, other.transactions[0]]) {
    await expect(confirmMatch(owner.userId, { receiptId: receipt.id, transactionId: transaction.id, expectedVersion: 0 }))
      .rejects.toMatchObject({ code: "not_found" });
  }
  const released = await markUnmatched(owner.userId, { receiptId: receipt.id, expectedVersion: 0, reason: "=formula" });
  expect(released).toMatchObject({ transactionId: null, status: "unmatched" });
  const csv = exportDifferences(await listReconciliationState(owner.userId), "csv");
  expect(csv).toContain("'=formula");
});
