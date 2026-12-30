import { pageWrites } from "./reconciliation/page";
import { reopenAffectedMatches } from "./reconciliation/service";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { TransactionsSyncResponse } from "plaid";
import { z } from "zod";
import { getDb, type DatabaseTransaction } from "./db";
import { decryptSecret } from "./crypto";
import { plaidClient } from "./plaid";
import { plaidItems, transactions } from "@/db/schema";

type PlaidItemRow = typeof plaidItems.$inferSelect;

type SyncSummary = {
  itemId: string;
  conflict: boolean;
  added: number;
  modified: number;
  removed: number;
};

function belongsToItem(item: PlaidItemRow) {
  return and(eq(transactions.userId, item.userId), eq(transactions.plaidItemId, item.id));
}

function mapPlaidTransaction(
  tx: TransactionsSyncResponse["added"][number] | TransactionsSyncResponse["modified"][number],
  item: PlaidItemRow,
) {
  const postedDate = tx.authorized_date ?? tx.date ?? tx.datetime ?? null;
  const postedAt = postedDate ? new Date(`${postedDate}T00:00:00Z`) : new Date();
  const category =
    tx.personal_finance_category?.primary ??
    tx.category?.[0] ??
    tx.personal_finance_category?.detailed ??
    null;

  return {
    plaidId: tx.transaction_id,
    accountId: tx.account_id,
    plaidItemId: item.id,
    userId: item.userId,
    amount: String(tx.amount),
    currency: tx.iso_currency_code ?? "USD",
    name: tx.name ?? tx.merchant_name ?? "Transaction",
    merchant: tx.merchant_name,
    description: tx.original_description ?? tx.name,
    status: tx.pending ? "pending" : "posted",
    category,
    // Removal changes status but retains the pending flag and the user's edit.
    manualCategory: !tx.pending && tx.pending_transaction_id
      ? sql`(select ${transactions.manualCategory} from ${transactions}
             where ${belongsToItem(item)} and ${transactions.pending}
             and ${transactions.plaidId} = ${tx.pending_transaction_id})`
      : null,
    postedAt,
    pending: Boolean(tx.pending),
    updatedAt: new Date(),
  };
}

async function upsertTransactions(
  db: DatabaseTransaction,
  item: PlaidItemRow,
  payloads: TransactionsSyncResponse["added"] | TransactionsSyncResponse["modified"],
) {
  const rows = payloads.map((tx) => mapPlaidTransaction(tx, item));

  const written = await db
    .insert(transactions)
    .values(rows)
    .onConflictDoUpdate({
      target: transactions.plaidId,
      setWhere: belongsToItem(item),
      set: {
        amount: sql`excluded.amount`,
        accountId: sql`excluded."accountId"`,
        currency: sql`excluded.currency`,
        name: sql`excluded.name`,
        merchant: sql`excluded.merchant`,
        description: sql`excluded.description`,
        status: sql`excluded.status`,
        category: sql`excluded.category`,
        postedAt: sql`excluded."postedAt"`,
        pending: sql`excluded.pending`,
        manualCategory: sql`coalesce(${transactions.manualCategory}, excluded."manualCategory")`,
        updatedAt: new Date(),
      },
    })
    .returning({ id: transactions.id });

  return written;
}

const paginationMutation = z.object({
  response: z.object({
    data: z.object({ error_code: z.literal("TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION") }),
  }),
});

async function fetchPages(item: PlaidItemRow) {
  const accessToken = decryptSecret(item.accessTokenEncrypted);
  for (let attempt = 1; ; attempt++) {
    let cursor = item.cursor ?? undefined;
    const pages: TransactionsSyncResponse[] = [];
    try {
      for (;;) {
        const { data } = await plaidClient.transactionsSync({ access_token: accessToken, cursor, count: 100 });
        pages.push(data);
        cursor = data.next_cursor;
        if (!data.has_more) return { pages, cursor };
      }
    } catch (error) {
      if (attempt >= 3 || !paginationMutation.safeParse(error).success) throw error;
    }
  }
}

export async function syncPlaidItem(item: PlaidItemRow): Promise<SyncSummary> {
  const { pages, cursor } = await fetchPages(item);
  return getDb().transaction(async (db) => {
    const owner = and(eq(plaidItems.id, item.id), eq(plaidItems.userId, item.userId));
    const [current] = await db.select({ cursor: plaidItems.cursor, version: plaidItems.syncVersion })
      .from(plaidItems).where(owner).for("update");
    const summary = { itemId: item.id, added: 0, modified: 0, removed: 0, conflict: false };
    if (!current || current.version !== item.syncVersion || current.cursor !== item.cursor) {
      return { ...summary, conflict: true };
    }

    const changed: string[] = [];
    for (const page of pages) {
      for (const write of pageWrites(page)) {
        if (write.kind === "removed") {
          if (!write.ids.length) continue;
          const removed = await db.update(transactions)
            .set({ status: "removed" })
            .where(and(belongsToItem(item), inArray(transactions.plaidId, write.ids)))
            .returning({ id: transactions.id });
          summary.removed += removed.length;
          for (const row of removed) changed.push(row.id);
        } else {
          if (!write.rows.length) continue;
          const written = await upsertTransactions(db, item, write.rows);
          summary[write.kind] += written.length;
          for (const row of written) changed.push(row.id);
        }
      }
    }

    for (let offset = 0; offset < changed.length; offset += 1000) {
      await reopenAffectedMatches(db, item.userId, changed.slice(offset, offset + 1000));
    }
    await db.update(plaidItems).set({
      cursor, syncVersion: current.version + 1, lastSyncedAt: new Date(), status: "active",
    }).where(owner);
    return summary;
  });
}

export async function syncPlaidForUser(userId: string, itemIds?: string[]) {
  const items = await getDb()
    .select()
    .from(plaidItems)
    .where(
      and(
        eq(plaidItems.userId, userId),
        itemIds?.length ? inArray(plaidItems.id, itemIds) : undefined,
      ),
    );

  const summary = { items: items.length, added: 0, modified: 0, removed: 0, conflicts: 0 };

  for (const item of items) {
    const result = await syncPlaidItem(item);
    if (result.conflict) summary.conflicts++;
    summary.added += result.added;
    summary.modified += result.modified;
    summary.removed += result.removed;
  }

  return summary;
}

export async function syncPlaidItemById(itemId: string) {
  const [item] = await getDb().select().from(plaidItems).where(eq(plaidItems.id, itemId));
  if (!item) {
    throw new Error("Plaid item not found");
  }

  return syncPlaidItem(item);
}
