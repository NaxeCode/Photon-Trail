import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { plaidItems, receipts, transactions } from "@/db/schema";
import { getDb } from "@/lib/db";
import { parseReceiptCsv, type ReceiptCsvRejection } from "./csv";
import { ReconciliationError } from "./service";

export type ImportReport = {
  importedRows: number;
  rejectedRows: number;
  rejected: ReceiptCsvRejection[];
  duplicateFile: boolean;
};

export async function importReceipts(
  userId: string,
  { csv, plaidItemId, accountId }: { csv: string; plaidItemId?: string; accountId?: string },
): Promise<ImportReport> {
  const { rows, rejected } = parseReceiptCsv(csv);
  const report = { importedRows: 0, rejectedRows: rejected.length, rejected, duplicateFile: false };
  if (!rows.length) return report;
  const sourceImportFingerprint = createHash("sha256")
    .update(JSON.stringify([userId, plaidItemId, accountId])).update(csv).digest("hex");
  const scope = { userId, plaidItemId, accountId, sourceImportFingerprint };

  return getDb().transaction(async (db) => {
    if (plaidItemId) {
      const [item] = await db.select({ id: plaidItems.id }).from(plaidItems)
        .where(and(eq(plaidItems.userId, userId), eq(plaidItems.id, plaidItemId)));
      if (!item) throw new ReconciliationError("not_found", "Bank connection not found.");
    }
    if (accountId) {
      const [account] = await db.select({ id: transactions.id }).from(transactions).where(and(
        eq(transactions.userId, userId), eq(transactions.accountId, accountId),
        plaidItemId ? eq(transactions.plaidItemId, plaidItemId) : undefined,
      )).limit(1);
      if (!account) throw new ReconciliationError("not_found", "Account not found.");
    }

    // The first valid row reserves the file until commit. A concurrent import waits here.
    const [first] = await db.insert(receipts).values({ ...scope, ...rows[0] })
      .onConflictDoNothing({ target: [receipts.userId, receipts.sourceImportFingerprint, receipts.sourceRowNumber] })
      .returning({ id: receipts.id });
    if (!first) return { ...report, duplicateFile: true };
    for (let offset = 1; offset < rows.length; offset += 500) {
      await db.insert(receipts).values(rows.slice(offset, offset + 500).map((row) => ({ ...scope, ...row })));
    }
    return { ...report, importedRows: rows.length };
  });
}
