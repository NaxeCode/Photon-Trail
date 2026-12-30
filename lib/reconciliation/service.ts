import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { matchEvents, matches, receipts, transactions } from "@/db/schema";
import { getDb, type DatabaseTransaction } from "@/lib/db";
import { decideMatch, reviewBankChange, type BankFacts, type Decision } from "./rules";

export class ReconciliationError extends Error {
  constructor(readonly code: "not_found" | "conflict", message: string) {
    super(message);
  }
}

type Match = typeof matches.$inferSelect;
type Review = { receiptId: string; expectedVersion: number; reason?: string };
const bankFields = {
  amountCents: sql`(${transactions.amount} * 100)::bigint`.mapWith(Number),
  currency: transactions.currency,
  day: sql<string>`to_char(${transactions.postedAt} at time zone 'UTC', 'YYYY-MM-DD')`,
  removed: sql<boolean>`${transactions.status} = 'removed'`,
};

async function recordDecision(
  db: DatabaseTransaction,
  userId: string,
  receiptId: string,
  current: Match | undefined,
  next: Decision,
  reason: string,
  bank?: BankFacts,
) {
  const values = { ...next, reason, version: (current?.version ?? 0) + 1 };
  const [saved] = current
    ? await db.update(matches).set(values).where(and(
        eq(matches.userId, userId), eq(matches.id, current.id), eq(matches.version, current.version),
      )).returning()
    : await db.insert(matches).values({ userId, receiptId, ...values }).returning();
  if (!saved) throw new ReconciliationError("conflict", "This match changed. Refresh and review it again.");
  const reopened = next.status === "needs_review";
  await db.insert(matchEvents).values({
    userId, receiptId, transactionId: saved.transactionId, matchId: saved.id, version: saved.version,
    actor: reopened ? "sync" : "user", eventType: reopened ? "reopened" : next.status,
    previousStatus: current?.status ?? null, newStatus: next.status, reason: next.reopenReason ?? reason,
    metadataJson: bank && { amountCents: bank.amountCents, currency: bank.currency, day: bank.day },
  });
  return saved;
}

async function review(userId: string, input: Review, transactionId: string | null) {
  const { receiptId, expectedVersion } = input;
  return getDb().transaction(async (db) => {
    // Lock the receipt even on the first decision, when there is no match row to lock.
    const [receipt] = await db.select({ item: receipts.plaidItemId, account: receipts.accountId })
      .from(receipts).where(and(eq(receipts.userId, userId), eq(receipts.id, receiptId))).for("update");
    if (!receipt) throw new ReconciliationError("not_found", "Receipt not found.");

    // Take the bank lock before the match lock, in the same order as sync.
    const [bank] = transactionId ? await db.select(bankFields).from(transactions).where(and(
      eq(transactions.userId, userId), eq(transactions.id, transactionId),
      receipt.item ? eq(transactions.plaidItemId, receipt.item) : undefined,
      receipt.account ? eq(transactions.accountId, receipt.account) : undefined,
    )).for("update") : [];
    if (transactionId && !bank) throw new ReconciliationError("not_found", "Transaction not found.");

    const related = await db.select().from(matches).where(and(eq(matches.userId, userId), or(
      eq(matches.receiptId, receiptId),
      transactionId ? and(eq(matches.transactionId, transactionId), ne(matches.status, "unmatched")) : undefined,
    ))).orderBy(desc(matches.updatedAt)).for("update");
    const current = related.find((m) => m.receiptId === receiptId);
    if ((current?.version ?? 0) !== expectedVersion) {
      throw new ReconciliationError("conflict", "This match changed. Refresh and review it again.");
    }
    const next = decideMatch(current, transactionId, bank, related.some((m) => m.receiptId !== receiptId));
    if (!next) throw new ReconciliationError("conflict", "This receipt or transaction is no longer available.");
    const reason = input.reason?.trim() || (transactionId ? "Confirmed by reviewer." : "Left unmatched by reviewer.");
    return recordDecision(db, userId, receiptId, current, next, reason, bank);
  });
}

export function confirmMatch(userId: string, input: Review & { transactionId: string }) {
  return review(userId, input, input.transactionId);
}

export function markUnmatched(userId: string, input: Review) {
  return review(userId, input, null);
}

// Compare the final bank row with the actual confirmation, not the receipt or an intermediate page.
export async function reopenAffectedMatches(db: DatabaseTransaction, userId: string, ids: string[]) {
  if (!ids.length) return;
  const affected = await db.select({ match: matches, confirmed: matchEvents.metadataJson, ...bankFields })
    .from(matches).innerJoin(transactions, eq(transactions.id, matches.transactionId))
    .innerJoin(matchEvents, and(eq(matchEvents.matchId, matches.id), eq(matchEvents.version, matches.version)))
    .where(and(eq(matches.userId, userId), eq(matches.status, "confirmed"), inArray(matches.transactionId, ids)))
    .for("update", { of: matches });
  for (const { match, confirmed, ...bank } of affected) {
    if (!confirmed) throw new Error("Missing bank snapshot for confirmed match");
    const next = reviewBankChange(match, confirmed, bank);
    if (next) await recordDecision(db, userId, match.receiptId, match, next, match.reason, bank);
  }
}

export type ReconciliationState = {
  receipts: Omit<typeof receipts.$inferSelect, "userId" | "sourceImportFingerprint" | "createdAt">[];
  transactions: (Pick<typeof transactions.$inferSelect, "id" | "plaidId" | "plaidItemId" | "accountId"> &
    BankFacts & { merchant: string; removed: boolean })[];
  matches: Omit<Match, "userId" | "createdAt" | "updatedAt">[];
  events: (Omit<typeof matchEvents.$inferSelect, "createdAt"> & { createdAt: string })[];
};

export async function listReconciliationState(userId: string, includeEvents = true): Promise<ReconciliationState> {
  return getDb().transaction(async (db) => {
    const receiptRows = await db.select({
      id: receipts.id, referenceCode: receipts.referenceCode, sourceRowNumber: receipts.sourceRowNumber,
      merchant: receipts.merchant, memo: receipts.memo, occurredOn: receipts.occurredOn,
      amountCents: receipts.amountCents, currency: receipts.currency,
      plaidItemId: receipts.plaidItemId, accountId: receipts.accountId,
    }).from(receipts).where(eq(receipts.userId, userId)).orderBy(desc(receipts.createdAt), receipts.sourceRowNumber);
    const bankRows = await db.select({
      id: transactions.id, plaidId: transactions.plaidId, accountId: transactions.accountId,
      plaidItemId: transactions.plaidItemId, merchant: sql<string>`coalesce(${transactions.merchant}, ${transactions.name}, 'Transaction')`,
      ...bankFields,
    }).from(transactions).where(eq(transactions.userId, userId)).orderBy(desc(transactions.postedAt), transactions.id);
    const decisions = await db.select({
      id: matches.id, receiptId: matches.receiptId, transactionId: matches.transactionId,
      status: matches.status, version: matches.version, reason: matches.reason, reopenReason: matches.reopenReason,
    }).from(matches).where(eq(matches.userId, userId));
    const events = includeEvents ? await db.select().from(matchEvents).where(eq(matchEvents.userId, userId))
      .orderBy(matchEvents.createdAt, matchEvents.version) : [];
    return { receipts: receiptRows, transactions: bankRows, matches: decisions,
      events: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })) };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
