import type { ReconciliationState } from "./service";

function csvField(value: string | number) {
  if (typeof value === "number") return String(value);
  // Quoting alone does not stop a spreadsheet from evaluating user supplied formulas.
  const safe = /^\s*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function exportDifferences(state: ReconciliationState, format: "csv" | "json") {
  const byReceipt = new Map(state.matches.map((match) => [match.receiptId, match]));
  const byTransaction = new Map<string, ReconciliationState["matches"][number]>();
  for (const match of state.matches) {
    if (match.transactionId && match.status !== "unmatched") byTransaction.set(match.transactionId, match);
  }
  const rows = [];
  for (const receipt of state.receipts) {
    const match = byReceipt.get(receipt.id);
    if (match?.status === "confirmed") continue;
    rows.push({
      kind: "receipt", id: receipt.id, reference: receipt.referenceCode, date: receipt.occurredOn,
      merchant: receipt.merchant, amountCents: receipt.amountCents, currency: receipt.currency,
      status: match?.status ?? "unmatched", reason: match?.reopenReason ?? match?.reason ?? "No bank match.",
    });
  }
  for (const bank of state.transactions) {
    const match = byTransaction.get(bank.id);
    if (match?.status === "confirmed" || (bank.removed && !match)) continue;
    rows.push({
      kind: "transaction", id: bank.id, reference: bank.plaidId ?? bank.id, date: bank.day,
      merchant: bank.merchant, amountCents: bank.amountCents, currency: bank.currency,
      status: match?.status ?? "unmatched", reason: match?.reopenReason ?? "No receipt match.",
    });
  }
  if (format === "json") return JSON.stringify(rows);
  const columns = ["kind", "id", "reference", "date", "merchant", "amountCents", "currency", "status", "reason"] as const;
  return [columns.join(","), ...rows.map((row) => columns.map((key) => csvField(row[key])).join(","))].join("\r\n") + "\r\n";
}
