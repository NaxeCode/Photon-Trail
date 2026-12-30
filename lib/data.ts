import { cache } from "react";
import { and, desc, eq, gte, ilike, inArray, ne, lte, or, sql } from "drizzle-orm";
import { getDb } from "./db";
import {
  aiCategorySuggestions,
  plaidItems,
  transactions,
} from "@/db/schema";

export type TransactionFilters = {
  search?: string;
  category?: string;
  minAmount?: number;
  maxAmount?: number;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
};

const effective = sql<string>`coalesce(${transactions.manualCategory}, ${transactions.category}, ${transactions.aiCategory}, 'Uncategorized')`;

function buildWhere(userId: string, filters: TransactionFilters) {
  return and(
    eq(transactions.userId, userId),
    ne(transactions.status, "removed"),
    filters.from ? gte(transactions.postedAt, filters.from) : undefined,
    filters.to ? lte(transactions.postedAt, filters.to) : undefined,
    filters.minAmount !== undefined
      ? gte(transactions.amount, String(filters.minAmount))
      : undefined,
    filters.maxAmount !== undefined
      ? lte(transactions.amount, String(filters.maxAmount))
      : undefined,
    filters.category ? eq(effective, filters.category) : undefined,
    filters.search
      ? or(
          ilike(transactions.name, `%${filters.search}%`),
          ilike(transactions.merchant, `%${filters.search}%`),
          ilike(transactions.description, `%${filters.search}%`),
        )
      : undefined,
  );
}

export type CurrencySummary = {
  isoCurrencyCode: string;
  totalSpend: number;
  timeline: Record<string, number>;
  categories: Array<{ category: string; total: number; count: number }>;
};

export const getDashboardData = cache(
  async (userId: string, filters: TransactionFilters = {}) => {
    const where = buildWhere(userId, filters);

    const day = sql<string>`to_char(${transactions.postedAt} at time zone 'UTC', 'YYYY-MM-DD')`;
    const [txs, grouped] = await Promise.all([
      getDb()
        .select()
        .from(transactions)
        .where(where)
        .orderBy(desc(transactions.postedAt), desc(transactions.id))
        .limit(50),
      getDb()
        .select({
          isoCurrencyCode: transactions.currency,
          day,
          category: effective,
          total: sql`sum(${transactions.amount})`.mapWith(Number),
          count: sql`count(*)`.mapWith(Number),
        })
        .from(transactions)
        .where(and(where, eq(transactions.status, "posted"), eq(transactions.pending, false)))
        .groupBy(transactions.currency, sql`grouping sets ((), (${day}), (${effective}))`)
        .orderBy(transactions.currency, day, effective),
    ]);

    // GROUPING SETS returns null for each dimension omitted from a subtotal.
    const currencies: CurrencySummary[] = [];
    let summary: CurrencySummary | undefined;
    for (const { isoCurrencyCode, day, category, total, count } of grouped) {
      if (summary?.isoCurrencyCode !== isoCurrencyCode) {
        summary = { isoCurrencyCode, totalSpend: 0, timeline: {}, categories: [] };
        currencies.push(summary);
      }
      if (day !== null) summary.timeline[day] = total;
      else if (category !== null) summary.categories.push({ category, total, count });
      else summary.totalSpend = total;
    }

    return {
      currencies,
      recent: txs.map((tx) => ({
        ...tx,
        amount: Number(tx.amount),
        postedAt: tx.postedAt.toISOString(),
      })),
    };
  },
);

export async function getPaginatedTransactions(
  userId: string,
  filters: TransactionFilters,
) {
  const page = filters.page ?? 1;
  const take = filters.limit ?? 20;
  const where = buildWhere(userId, filters);

  const [items, totalResult] = await Promise.all([
    getDb()
      .select({
        id: transactions.id,
        userId: transactions.userId,
        plaidItemId: transactions.plaidItemId,
        amount: transactions.amount,
        currency: transactions.currency,
        name: transactions.name,
        merchant: transactions.merchant,
        description: transactions.description,
        status: transactions.status,
        category: transactions.category,
        aiCategory: transactions.aiCategory,
        aiConfidence: transactions.aiConfidence,
        manualCategory: transactions.manualCategory,
        postedAt: transactions.postedAt,
        pending: transactions.pending,
        notes: transactions.notes,
        createdAt: transactions.createdAt,
        updatedAt: transactions.updatedAt,
        plaidInstitution: plaidItems.institutionName,
      })
      .from(transactions)
      .leftJoin(plaidItems, eq(transactions.plaidItemId, plaidItems.id))
      .where(where)
      .orderBy(desc(transactions.postedAt))
      .limit(take)
      .offset((page - 1) * take),
    getDb()
      .select({ count: sql<number>`count(*)` })
      .from(transactions)
      .where(where),
  ]);

  const total = Number(totalResult[0]?.count ?? 0);

  const safeItems = items.map((tx) => ({
    ...tx,
    amount: Number(tx.amount),
    postedAt: tx.postedAt.toISOString(),
    plaidItem: tx.plaidInstitution ? { institutionName: tx.plaidInstitution } : null,
  }));

  return {
    items: safeItems,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / take)),
  };
}

export async function updateManualCategory(
  userId: string,
  transactionId: string,
  manualCategory: string,
) {
  const [updated] = await getDb()
    .update(transactions)
    .set({ manualCategory, updatedAt: new Date() })
    .where(and(eq(transactions.id, transactionId), eq(transactions.userId, userId)))
    .returning();

  if (!updated) {
    throw new Error("Transaction not found");
  }

  return updated;
}

export async function upsertAiSuggestions(
  userId: string,
  suggestions: Array<{
    id: string;
    category: string;
    confidence: number;
    rationale?: string;
  }>,
) {
  const ids = suggestions.map((s) => s.id);
  if (!ids.length) return [];

  const valid = await getDb()
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.userId, userId), inArray(transactions.id, ids)));

  const validIds = new Set(valid.map((v) => v.id));
  const filtered = suggestions.filter((s) => validIds.has(s.id));
  if (!filtered.length) return [];

  for (const suggestion of filtered) {
    await getDb()
      .update(transactions)
      .set({
        aiCategory: suggestion.category,
        aiConfidence: suggestion.confidence,
        updatedAt: new Date(),
      })
      .where(eq(transactions.id, suggestion.id));

    await getDb().insert(aiCategorySuggestions).values({
      transactionId: suggestion.id,
      category: suggestion.category,
      confidence: suggestion.confidence,
      rationale: suggestion.rationale,
      model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
      raw: suggestion,
    });
  }

  return filtered;
}
