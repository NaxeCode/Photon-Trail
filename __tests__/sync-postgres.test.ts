import * as auth from "@/lib/auth";
import { POST as exchange } from "@/app/api/plaid/exchange/route";
import { migrate } from "drizzle-orm/pglite/migrator";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { getDashboardData, getPaginatedTransactions, updateManualCategory } from "@/lib/data";
import { syncPlaidItem } from "@/lib/plaid-sync";
import { opening, packet, type BankEntry } from "@/lib/reconciliation/fixture";

const pg = new PGlite();
const database = drizzle(pg, { schema });
const { requestPage } = vi.hoisted(() => ({ requestPage: vi.fn() }));
// Vitest runs outside the React Server Components request cache.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: (fn: unknown) => fn,
}));
vi.mock("@/lib/db", () => ({ getDb: () => database }));
vi.mock("@/lib/plaid", () => ({
  plaidClient: {
    transactionsSync: requestPage,
    itemPublicTokenExchange: async () => ({ data: { access_token: "fixture", item_id: "link-test" } }),
  },
}));
vi.mock("@/lib/crypto", () => ({
  decryptSecret: () => "fictional-token",
  encryptSecret: () => "fixture-ciphertext",
}));

const providerRow = (row: BankEntry) => ({
  transaction_id: row.id,
  amount: row.cents / 100,
  category: [row.category],
  date: row.day,
  name: row.merchant,
  merchant_name: row.merchant,
  pending: false,
});
beforeAll(async () => {
  await migrate(database, { migrationsFolder: "drizzle" });
}, 20000);
afterAll(() => pg.close());
beforeEach(() => {
  requestPage.mockReset();
});

it("discards an interrupted fetch and replays the full packet without losing category edits", async () => {
  const [user] = await database.insert(schema.users).values({ name: "Fixture operator" }).returning();
  const [item] = await database
    .insert(schema.plaidItems)
    .values({
      id: "fictional-item",
      userId: user.id,
      accessTokenEncrypted: "fixture",
      cursor: "opening",
    })
    .returning();
  const firstPage = {
    data: {
      added: opening.map(providerRow),
      modified: [],
      removed: [],
      next_cursor: "partial",
      has_more: true,
    },
  };
  const lastPage = {
    data: {
      added: packet.added.map(providerRow),
      modified: packet.modified.map(providerRow),
      removed: packet.removed,
      next_cursor: "closed",
      has_more: false,
    },
  };
  const savedItem = async () =>
    (await database.select().from(schema.plaidItems).where(eq(schema.plaidItems.id, item.id)))[0];
  requestPage.mockResolvedValueOnce(firstPage).mockRejectedValueOnce(new Error("fixture interruption"));
  await expect(syncPlaidItem(item)).rejects.toThrow("fixture interruption");
  expect(await savedItem()).toMatchObject({ cursor: "opening", syncVersion: 0, lastSyncedAt: null });
  const itemRows = () => database.select().from(schema.transactions)
    .where(eq(schema.transactions.plaidItemId, item.id));
  expect(await itemRows()).toEqual([]);

  requestPage.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(lastPage);
  await syncPlaidItem(item);
  const proof = await savedTransaction("NL-103");
  await updateManualCategory(user.id, proof.id, "Print production");
  requestPage.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(lastPage);
  await syncPlaidItem(await savedItem());
  expect(await savedItem()).toMatchObject({ cursor: "closed", syncVersion: 2 });
  const rows = await itemRows();
  expect(rows).toHaveLength(6);
  expect(rows.find((row) => row.id === proof.id)).toMatchObject({
    amount: "54.70", category: "Shopping", manualCategory: "Print production",
  });
  expect(rows.find((row) => row.plaidId === "NL-105")?.status).toBe("removed");
  expect((await getPaginatedTransactions(user.id, {})).total).toBe(5);
  const filtered = await getPaginatedTransactions(user.id, { category: "Print production" });
  expect(filtered.items.map((row) => row.id)).toEqual([proof.id]);
  expect(requestPage.mock.calls.map(([input]) => input.cursor)).toEqual([
    "opening", "partial", "opening", "partial", "closed", "partial",
  ]);
}, 20000);

it("counts all 51 posted dollar debits in each dashboard view but lists only the latest 50", async () => {
  const [user] = await database.insert(schema.users).values({ name: "Dashboard" }).returning();
  await database.insert(schema.transactions).values(
    Array.from({ length: 51 }, (_, index) => ({
      userId: user.id,
      postedAt: new Date(index ? "2025-10-28" : "2025-10-27"),
      amount: "1.00",
      category: "Supplies",
    })),
  );

  const dashboard = await getDashboardData(user.id);
  expect(dashboard.currencies).toEqual([{
    isoCurrencyCode: "USD",
    totalSpend: 51,
    timeline: { "2025-10-27": 1, "2025-10-28": 50 },
    categories: [{ category: "Supplies", total: 51, count: 51 }],
  }]);
  expect(dashboard.recent).toHaveLength(50);
  expect(dashboard.recent.every((row) => row.postedAt.startsWith("2025-10-28"))).toBe(true);
});

it("nets refunds by currency and keeps pending charges out of all posted aggregates", async () => {
  const [user] = await database.insert(schema.users).values({ name: "Mixed ledger" }).returning();
  const base = { userId: user.id, postedAt: new Date("2025-10-27"), category: "Print" };
  await database.insert(schema.transactions).values([
    { ...base, amount: "10.50" },
    { ...base, amount: "-2.25", postedAt: new Date("2025-10-28") },
    { ...base, amount: "7.20", currency: "EUR", category: "Other", manualCategory: "Print" },
    { ...base, amount: "30", pending: true, status: "pending" },
    { ...base, amount: "40", status: "removed" },
    { ...base, amount: "50", category: "Other" },
  ]);

  const dashboard = await getDashboardData(user.id, { category: "Print" });
  expect(dashboard.currencies).toEqual([
    {
      isoCurrencyCode: "EUR",
      totalSpend: 7.2,
      timeline: { "2025-10-27": 7.2 },
      categories: [{ category: "Print", total: 7.2, count: 1 }],
    },
    {
      isoCurrencyCode: "USD",
      totalSpend: 8.25,
      timeline: { "2025-10-27": 10.5, "2025-10-28": -2.25 },
      categories: [{ category: "Print", total: 8.25, count: 2 }],
    },
  ]);
  expect(dashboard.recent.map((row) => row.amount).sort((a, b) => a - b)).toEqual([-2.25, 7.2, 10.5, 30]);
});

async function linkedItem(id: string) {
  const [user] = await database.insert(schema.users).values({ name: id }).returning();
  const [item] = await database.insert(schema.plaidItems)
    .values({ id, userId: user.id, accessTokenEncrypted: "fixture" }).returning();
  return item;
}

function queuePage(changes: Partial<Record<"added" | "modified" | "removed", object[]>>, more = false) {
  requestPage.mockResolvedValueOnce({
    data: { added: [], modified: [], removed: [], ...changes, has_more: more, next_cursor: more ? "partial" : "closed" },
  });
}

async function reloadItem(id: string) {
  const [item] = await database.select().from(schema.plaidItems).where(eq(schema.plaidItems.id, id));
  return item;
}

it("rejects a slow writer after a simultaneous sync commits a newer packet", async () => {
  const item = await linkedItem("race");
  const bank = { ...providerRow(opening[0]), transaction_id: "race-charge" };
  const { promise: delayed, resolve: release } = Promise.withResolvers<void>();
  requestPage.mockImplementationOnce(async () => {
    await delayed;
    return { data: { added: [{ ...bank, amount: 1 }], modified: [], removed: [],
      next_cursor: "obsolete", has_more: false } };
  });
  const stale = syncPlaidItem(item);
  queuePage({ added: [bank] });
  const winner = await syncPlaidItem(item);
  release();
  expect(winner).toMatchObject({ conflict: false, added: 1 });
  expect(await stale).toMatchObject({ conflict: true, added: 0 });
  expect(await reloadItem(item.id)).toMatchObject({ cursor: "closed", syncVersion: 1 });
  expect((await savedTransaction("race-charge")).amount).toBe("186.40");
  for (const staleItem of [{ ...item, cursor: "closed" }, { ...item, syncVersion: 1 }]) {
    queuePage({ removed: [{ transaction_id: "race-charge" }] });
    expect((await syncPlaidItem(staleItem)).conflict).toBe(true);
  }
  expect((await savedTransaction("race-charge")).status).toBe("posted");
});

const mutation = { response: { data: { error_code: "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" } } };

it("discards mutated pages and restarts from the original cursor", async () => {
  const item = await linkedItem("mutation");
  queuePage({});
  await syncPlaidItem(item);
  queuePage({ added: [{ ...providerRow(opening[0]), transaction_id: "discarded" }] }, true);
  requestPage.mockRejectedValueOnce(mutation);
  queuePage({ added: [{ ...providerRow(opening[0]), transaction_id: "kept" }] });
  expect(await syncPlaidItem(await reloadItem(item.id))).toMatchObject({ added: 1, conflict: false });
  expect(requestPage.mock.calls.map(([input]) => input.cursor)).toEqual([undefined, "closed", "partial", "closed"]);
  expect(await savedTransaction("discarded")).toBeUndefined();
  expect((await savedTransaction("kept")).status).toBe("posted");
});

it("stops after three mutated attempts without checkpointing", async () => {
  const item = await linkedItem("persistent-mutation");
  requestPage.mockRejectedValue(mutation);
  await expect(syncPlaidItem(item)).rejects.toBe(mutation);
  expect(requestPage).toHaveBeenCalledTimes(3);
  expect(await reloadItem(item.id)).toMatchObject({ cursor: null, syncVersion: 0, lastSyncedAt: null });
});

it("rolls back earlier writes if a later page fails a database constraint", async () => {
  const item = await linkedItem("rollback");
  queuePage({ added: [{ ...providerRow(opening[0]), transaction_id: "rolled-back" }] }, true);
  queuePage({ added: [{ ...providerRow(opening[0]), transaction_id: "overflow", amount: 1e14 }] });
  await expect(syncPlaidItem(item)).rejects.toMatchObject({ code: "22003" });
  expect(await savedTransaction("rolled-back")).toBeUndefined();
  expect(await reloadItem(item.id)).toMatchObject({ cursor: null, syncVersion: 0, lastSyncedAt: null });
});

async function savedTransaction(id: string) {
  const [row] = await database.select().from(schema.transactions).where(eq(schema.transactions.plaidId, id));
  return row;
}

it.each(["removed before added", "added before removed"])(
  "carries the pending category into a new posted ID and protects later edits: %s",
  async (order) => {
    const item = await linkedItem(order);
    const suffix = order === "removed before added" ? "" : "-reverse";
    const pendingId = `tx-pending-1${suffix}`;
    const postedId = `tx-posted-2${suffix}`;
    const charge = { ...providerRow(opening[0]), transaction_id: pendingId, pending: true };
    queuePage({ added: [charge] });
    await syncPlaidItem(item);
    await updateManualCategory(item.userId, (await savedTransaction(pendingId)).id, "Office Supplies");

    const addition = { added: [{ ...charge, transaction_id: postedId, pending: false, pending_transaction_id: pendingId }] };
    const removal = { removed: [{ transaction_id: pendingId }] };
    const pages = order === "removed before added" ? [removal, addition] : [addition, removal];
    async function deliver() {
      queuePage(pages[0], true);
      queuePage(pages[1]);
      await syncPlaidItem(await reloadItem(item.id));
      return savedTransaction(postedId);
    }

    const posted = await deliver();
    expect(posted).toMatchObject({ status: "posted", manualCategory: "Office Supplies" });
    expect((await savedTransaction(pendingId)).status).toBe("removed");
    expect(await deliver()).toMatchObject({ id: posted.id, manualCategory: "Office Supplies" });
    await updateManualCategory(item.userId, posted.id, "Stationery");
    expect(await deliver()).toMatchObject({ id: posted.id, manualCategory: "Stationery" });
  },
);

it("ignores pending links across either ownership boundary and cannot move a conflicting posted ID", async () => {
  const item = await linkedItem("current");
  const other = await linkedItem("other");
  const base = {
    amount: "10", postedAt: new Date("2025-10-27"), status: "pending", pending: true,
    manualCategory: "Private", plaidItemId: item.id, userId: item.userId,
  };
  await database.insert(schema.transactions).values([
    { ...base, plaidId: "wrong-user", userId: other.userId },
    { ...base, plaidId: "wrong-item", plaidItemId: other.id },
    { ...base, plaidId: "owned" },
    { ...base, plaidId: "foreign", userId: other.userId, plaidItemId: other.id, pending: false, status: "posted", manualCategory: null },
  ]);
  queuePage({
    added: ["wrong-user", "wrong-item", "owned"].map((id) => ({
      ...providerRow(opening[0]), pending_transaction_id: id,
      transaction_id: id === "owned" ? "foreign" : `posted-${id}`,
    })),
  });
  await syncPlaidItem(item);
  expect((await savedTransaction("posted-wrong-user")).manualCategory).toBeNull();
  expect((await savedTransaction("posted-wrong-item")).manualCategory).toBeNull();
  expect(await savedTransaction("foreign")).toMatchObject({
    userId: other.userId, plaidItemId: other.id, manualCategory: null, amount: "10.00",
  });
});

it("records only a completed sync as the last sync, even when linking again", async ({ onTestFinished }) => {
  const [user] = await database.insert(schema.users).values({ name: "Link test" }).returning();
  const session = vi.spyOn(auth, "getServerAuthSession").mockResolvedValue({
    user: { id: user.id }, expires: "2030-01-01",
  });
  vi.stubEnv("PLAID_CLIENT_ID", "fixture");
  vi.stubEnv("PLAID_SECRET", "fixture");
  onTestFinished(() => {
    session.mockRestore();
    vi.unstubAllEnvs();
  });

  async function link() {
    const response = await exchange(new Request("http://localhost/api/plaid/exchange", {
      method: "POST",
      body: JSON.stringify({ publicToken: "fixture" }),
    }));
    expect(response.status).toBe(200);
  }
  const loadItem = async () =>
    (await database.select().from(schema.plaidItems).where(eq(schema.plaidItems.id, "link-test")))[0];

  await link();
  const item = await loadItem();
  expect(item.lastSyncedAt).toBeNull();
  requestPage.mockRejectedValueOnce(new Error("interrupted"));
  await expect(syncPlaidItem(item)).rejects.toThrow("interrupted");
  await link();
  expect((await loadItem()).lastSyncedAt).toBeNull();

  queuePage({});
  await syncPlaidItem(item);
  const synced = await loadItem();
  expect(synced.lastSyncedAt).toBeInstanceOf(Date);
  await link();
  expect((await loadItem()).lastSyncedAt).toEqual(synced.lastSyncedAt);
});

it("reads a database session from the migrated table via the configured auth adapter", async () => {
  const [user] = await database
    .insert(schema.users)
    .values({ email: "operator@example.invalid" })
    .returning();
  const adapter = auth.authOptions.adapter!;
  const session = {
    userId: user.id,
    sessionToken: "fictional-test-session",
    expires: new Date("2030-01-01"),
  };
  await adapter.createSession!(session);
  const loaded = await adapter.getSessionAndUser!(session.sessionToken);
  expect(loaded?.session.userId).toBe(user.id);
  expect(loaded?.user.email).toBe("operator@example.invalid");
  await adapter.deleteSession!(session.sessionToken);
  expect(await adapter.getSessionAndUser!(session.sessionToken)).toBeNull();
});
