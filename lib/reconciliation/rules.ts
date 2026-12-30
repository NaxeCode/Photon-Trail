export type BankFacts = { amountCents: number; currency: string; day: string };
export type Decision = {
  status: "confirmed" | "needs_review" | "unmatched";
  transactionId: string | null;
  reopenReason: string | null;
};

// A review still reserves both sides. Switching charges requires releasing the first one.
export function decideMatch(
  current: Decision | undefined,
  transactionId: string | null,
  bank: { removed: boolean } | undefined,
  claimed: boolean,
): Decision | null {
  if (transactionId === null) {
    if (current?.status === "unmatched") return null;
    return { status: "unmatched", transactionId: current?.transactionId ?? null, reopenReason: null };
  }
  if (!bank || bank.removed || claimed || current?.status === "confirmed") return null;
  if (current?.status === "needs_review" && current.transactionId !== transactionId) return null;
  return { status: "confirmed", transactionId, reopenReason: null };
}

export function reviewBankChange(
  current: Decision,
  confirmed: BankFacts,
  bank: BankFacts & { removed: boolean },
): Decision | null {
  if (current.status !== "confirmed") return null;
  let reopenReason: string;
  if (bank.removed) reopenReason = "The bank withdrew this transaction.";
  else if (bank.amountCents !== confirmed.amountCents) reopenReason = "The bank changed the amount.";
  else if (bank.currency !== confirmed.currency) reopenReason = "The bank changed the currency.";
  else if (Math.abs(Date.parse(bank.day) - Date.parse(confirmed.day)) > 3 * 86_400_000) {
    reopenReason = "The bank moved the date by more than three days.";
  } else return null;
  return { status: "needs_review", transactionId: current.transactionId, reopenReason };
}
