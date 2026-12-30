import {
  bigint,
  boolean,
  date,
  doublePrecision,
  foreignKey,
  integer,
  index,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name"),
  email: text("email").unique(),
  emailVerified: timestamp("emailVerified", { withTimezone: true }),
  image: text("image"),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
});

export const accounts = pgTable("accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("userId")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),
  type: text("type").notNull(),
  provider: text("provider").notNull(),
  providerAccountId: text("providerAccountId").notNull(),
  refresh_token: text("refresh_token"),
  access_token: text("access_token"),
  expires_at: integer("expires_at"),
  token_type: text("token_type"),
  scope: text("scope"),
  id_token: text("id_token"),
  session_state: text("session_state"),
},
  (table) => ({
    providerAccountKey: uniqueIndex("accounts_provider_providerAccountId_key").on(
      table.provider,
      table.providerAccountId,
    ),
  }));

export const sessions = pgTable("sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  sessionToken: text("sessionToken").notNull().unique(),
  userId: uuid("userId")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  "verificationTokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { withTimezone: true }).notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.identifier, table.token] }),
    tokenKey: uniqueIndex("verificationTokens_token_key").on(table.token),
  }),
);

export const plaidItems = pgTable("plaidItems", {
  id: text("id").primaryKey(),
  userId: uuid("userId")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),
  institutionId: text("institutionId"),
  institutionName: text("institutionName"),
  accessTokenEncrypted: text("accessTokenEncrypted").notNull(),
  status: text("status").default("active").notNull(),
  mask: text("mask"),
  cursor: text("cursor"),
  syncVersion: integer("syncVersion").default(0).notNull(),
  lastSyncedAt: timestamp("lastSyncedAt", { withTimezone: true }),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
}, (table) => ({
  owner: unique("plaidItems_owner").on(table.userId, table.id),
}));

export const transactions = pgTable("transactions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("userId")
    .references(() => users.id, { onDelete: "cascade" })
    .notNull(),
  plaidItemId: text("plaidItemId").references(() => plaidItems.id, {
    onDelete: "set null",
  }),
  plaidId: text("plaidId"),
  accountId: text("accountId"),
  amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  currency: text("currency").default("USD").notNull(),
  name: text("name"),
  merchant: text("merchant"),
  description: text("description"),
  status: text("status").default("posted").notNull(),
  category: text("category"),
  aiCategory: text("aiCategory"),
  aiConfidence: doublePrecision("aiConfidence"),
  manualCategory: text("manualCategory"),
  postedAt: timestamp("postedAt", { withTimezone: true }).notNull(),
  pending: boolean("pending").default(false).notNull(),
  notes: text("notes"),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => new Date())
    .notNull(),
}, (table) => ({
  plaidIdKey: uniqueIndex("transactions_plaidId_key").on(table.plaidId),
  owner: unique("transactions_owner").on(table.userId, table.id),
  userPostedIdx: index("transactions_user_posted_idx").on(table.userId, table.postedAt),
  userCategoryIdx: index("transactions_user_category_idx").on(table.userId, table.category),
}));

export const receipts = pgTable("receipts", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("userId").notNull().references(() => users.id),
  plaidItemId: text("plaidItemId"),
  accountId: text("accountId"),
  sourceImportFingerprint: text("sourceImportFingerprint").notNull(),
  sourceRowNumber: integer("sourceRowNumber").notNull(),
  merchant: text("merchant").notNull(),
  occurredOn: date("occurredOn").notNull(),
  amountCents: bigint("amountCents", { mode: "number" }).notNull(),
  currency: text("currency").notNull(),
  memo: text("memo"),
  referenceCode: text("referenceCode").notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  owner: unique("receipts_owner").on(t.userId, t.id),
  source: unique("receipts_source_row").on(t.userId, t.sourceImportFingerprint, t.sourceRowNumber),
  item: foreignKey({
    name: "receipts_owned_item", columns: [t.userId, t.plaidItemId],
    foreignColumns: [plaidItems.userId, plaidItems.id],
  }),
}));

export const matchStatus = pgEnum("match_status", ["confirmed", "needs_review", "unmatched"]);

export const matches = pgTable("matches", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("userId").notNull(),
  receiptId: uuid("receiptId").notNull(),
  transactionId: uuid("transactionId"),
  status: matchStatus("status").notNull(),
  reason: text("reason").notNull(),
  reopenReason: text("reopenReason"),
  version: integer("version").default(1).notNull(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updatedAt", { withTimezone: true }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (t) => ({
  owner: unique("matches_owner").on(t.userId, t.id, t.receiptId),
  receipt: foreignKey({
    name: "matches_owned_receipt", columns: [t.userId, t.receiptId],
    foreignColumns: [receipts.userId, receipts.id],
  }),
  transaction: foreignKey({
    name: "matches_owned_transaction", columns: [t.userId, t.transactionId],
    foreignColumns: [transactions.userId, transactions.id],
  }),
  activeReceipt: uniqueIndex("matches_active_receipt").on(t.receiptId)
    .where(sql`status in ('confirmed', 'needs_review')`),
  activeTransaction: uniqueIndex("matches_active_transaction").on(t.transactionId)
    .where(sql`status in ('confirmed', 'needs_review')`),
}));

export const matchEvents = pgTable("match_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("userId").notNull(),
  matchId: uuid("matchId").notNull(),
  receiptId: uuid("receiptId").notNull(),
  transactionId: uuid("transactionId"),
  version: integer("version").notNull(),
  eventType: text("eventType").notNull(),
  actor: text("actor").notNull(),
  previousStatus: matchStatus("previousStatus"),
  newStatus: matchStatus("newStatus").notNull(),
  reason: text("reason").notNull(),
  metadataJson: jsonb("metadataJson").$type<{ amountCents: number; currency: string; day: string }>(),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
  revision: unique("match_events_revision").on(t.matchId, t.version),
  timeline: index("match_events_timeline").on(t.userId, t.createdAt),
  match: foreignKey({
    name: "match_events_owned_match", columns: [t.userId, t.matchId, t.receiptId],
    foreignColumns: [matches.userId, matches.id, matches.receiptId],
  }),
  transaction: foreignKey({
    name: "match_events_owned_transaction", columns: [t.userId, t.transactionId],
    foreignColumns: [transactions.userId, transactions.id],
  }),
}));

export const aiCategorySuggestions = pgTable("aiCategorySuggestions", {
  id: uuid("id").defaultRandom().primaryKey(),
  transactionId: uuid("transactionId")
    .references(() => transactions.id, { onDelete: "cascade" })
    .notNull(),
  category: text("category").notNull(),
  confidence: doublePrecision("confidence").notNull(),
  rationale: text("rationale"),
  model: text("model"),
  raw: jsonb("raw"),
  createdAt: timestamp("createdAt", { withTimezone: true }).defaultNow().notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  accounts: many(accounts),
  sessions: many(sessions),
  plaidItems: many(plaidItems),
  transactions: many(transactions),
}));

export const plaidItemRelations = relations(plaidItems, ({ one, many }) => ({
  user: one(users, { fields: [plaidItems.userId], references: [users.id] }),
  transactions: many(transactions),
}));

export const transactionRelations = relations(transactions, ({ one, many }) => ({
  user: one(users, { fields: [transactions.userId], references: [users.id] }),
  plaidItem: one(plaidItems, {
    fields: [transactions.plaidItemId],
    references: [plaidItems.id],
  }),
  suggestions: many(aiCategorySuggestions),
}));

export const suggestionRelations = relations(aiCategorySuggestions, ({ one }) => ({
  transaction: one(transactions, {
    fields: [aiCategorySuggestions.transactionId],
    references: [transactions.id],
  }),
}));
