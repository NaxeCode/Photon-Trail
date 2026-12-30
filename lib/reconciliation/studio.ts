import { z } from "zod";
import { lines, opening, packet, reviewCategories, type BankEntry, type ReviewCategory } from "./fixture";
import { pageWrites } from "./page";
import { decideMatch, reviewBankChange } from "./rules";

const baseCursor = "OCT-017";
const nextCursor = "OCT-018";
const entrySchema = z.object({
  id: z.string(),
  merchant: z.string(),
  day: z.string(),
  cents: z.number().int(),
  category: z.string(),
  manualCategory: z.enum(reviewCategories).nullable(),
  removed: z.boolean(),
});
const snapshotSchema = z.object({
  version: z.literal(2),
  cursor: z.enum([baseCursor, nextCursor]),
  interrupted: z.boolean(),
  entries: z.array(entrySchema),
  decisions: z.record(z.string(), z.object({
    transactionId: z.string().nullable(),
    status: z.enum(["confirmed", "needs_review", "unmatched"]),
    reopenReason: z.string().nullable(),
  })),
});
export type Studio = z.infer<typeof snapshotSchema>;
export type Entry = Studio["entries"][number];

function entry(bank: BankEntry): Entry {
  return { ...bank, removed: false, manualCategory: null };
}
export function initialStudio(): Studio {
  return { version: 2, cursor: baseCursor, interrupted: false, entries: opening.map(entry), decisions: {} };
}

export function runImport(state: Studio, interrupt = false) {
  if (interrupt && state.cursor === baseCursor) {
    return { state: { ...state, interrupted: true }, changed: 0 };
  }
  const rows = new Map(state.entries.map((row) => [row.id, row]));
  let changed = 0;
  for (const write of pageWrites(packet)) {
    if (write.kind === "removed") {
      for (const id of write.ids) {
        const old = rows.get(id);
        if (old && !old.removed) {
          rows.set(id, { ...old, removed: true });
          changed++;
        }
      }
    } else {
      for (const bank of write.rows) {
        const old = rows.get(bank.id);
        const next = { ...entry(bank), manualCategory: old?.manualCategory ?? null };
        if (
          !old ||
          old.removed ||
          old.cents !== next.cents ||
          old.merchant !== next.merchant ||
          old.category !== next.category ||
          old.day !== next.day
        )
          changed++;
        rows.set(bank.id, next);
      }
    }
  }
  const decisions = { ...state.decisions };
  for (const [ref, current] of Object.entries(decisions)) {
    if (current.status !== "confirmed") continue;
    const before = state.entries.find((r) => r.id === current.transactionId)!;
    const after = rows.get(before.id)!;
    const reopened = reviewBankChange(current,
      { amountCents: before.cents, day: before.day, currency: "USD" },
      { amountCents: after.cents, day: after.day, currency: "USD", removed: after.removed },
    );
    if (reopened) decisions[ref] = reopened;
  }
  return {
    state: {
      ...state,
      decisions,
      cursor: nextCursor,
      interrupted: false,
      entries: [...rows.values()],
    } satisfies Studio,
    changed,
  };
}

export function setCategory(state: Studio, id: string, value: ReviewCategory): Studio {
  return {
    ...state,
    entries: state.entries.map((row) =>
      row.id === id && !row.removed ? { ...row, manualCategory: value } : row,
    ),
  };
}

export function decide(state: Studio, ref: string, id: string | null): Studio {
  if (!lines.some((line) => line.ref === ref)) return state;
  const bank = state.entries.find((row) => row.id === id);
  const claimed = Object.entries(state.decisions).some(([key, m]) =>
    key !== ref && m.status !== "unmatched" && m.transactionId === id);
  const next = decideMatch(state.decisions[ref], id, bank, claimed);
  return next ? { ...state, decisions: { ...state.decisions, [ref]: next } } : state;
}

// Recover only states that can be produced by this version of the fictional packet.
export function restore(raw: string | null): Studio {
  if (!raw) return initialStudio();
  try {
    const state = snapshotSchema.parse(JSON.parse(raw));
    const reference =
      state.cursor === nextCursor
        ? runImport(initialStudio()).state
        : state.interrupted
          ? runImport(initialStudio(), true).state
          : initialStudio();
    if (reference.entries.length !== state.entries.length) return initialStudio();
    for (const expected of reference.entries) {
      const actual = state.entries.find((row) => row.id === expected.id);
      if (
        !actual ||
        actual.merchant !== expected.merchant ||
        actual.cents !== expected.cents ||
        actual.day !== expected.day ||
        actual.category !== expected.category ||
        actual.removed !== expected.removed
      )
        return initialStudio();
    }
    if (state.interrupted !== reference.interrupted) return initialStudio();
    const refs = new Set(lines.map((line) => line.ref));
    const claimed = new Set<string>();
    for (const [ref, decision] of Object.entries(state.decisions)) {
      const { transactionId: id, status, reopenReason } = decision;
      const bank = state.entries.find((row) => row.id === id);
      if (!refs.has(ref) || (id !== null && !bank)) return initialStudio();
      if ((status === "needs_review") !== Boolean(reopenReason)) return initialStudio();
      if (status === "unmatched") continue;
      if (!id || !bank || claimed.has(id) || (status === "confirmed" && bank.removed)) return initialStudio();
      claimed.add(id);
    }
    return state;
  } catch {
    return initialStudio();
  }
}
