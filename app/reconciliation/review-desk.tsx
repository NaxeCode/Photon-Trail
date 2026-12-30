"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowLeft, Check, Download, Upload } from "lucide-react";
import type { ReconciliationState } from "@/lib/reconciliation/service";
import type { ImportReport } from "@/lib/reconciliation/import";

const statusName = { confirmed: "Confirmed", needs_review: "Needs review", unmatched: "Unmatched" };
const statusColor = { confirmed: "text-emerald-300", needs_review: "text-amber-300", unmatched: "text-slate-400" };
const control = "rounded-md border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus-visible:outline-brand-300";
const action = "inline-flex items-center justify-center gap-2 rounded-md bg-brand-300 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-brand-200 disabled:opacity-50";
const amounts = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function money(row: { amountCents: number; currency: string }) {
  return `${row.currency} ${amounts.format(row.amountCents / 100)}`;
}

export function ReviewDesk({ initialState }: { initialState: ReconciliationState }) {
  const [state, setState] = useState(initialState);
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [report, setReport] = useState<ImportReport>();
  const receipt = state.receipts.find((r) => r.id === selected) ?? state.receipts[0];
  const byReceipt = new Map(state.matches.map((m) => [m.receiptId, m]));
  const match = receipt && byReceipt.get(receipt.id);
  const active = match && match.status !== "unmatched" ? match : undefined;
  const reserved = new Set(state.matches.filter((m) => m.status !== "unmatched").map((m) => m.transactionId));
  const accounts = new Set(state.transactions.flatMap((b) => b.accountId ? [b.accountId] : []));
  const candidates = receipt && !active ? state.transactions.filter((b) =>
    !b.removed && !reserved.has(b.id) && (!receipt.accountId || receipt.accountId === b.accountId) &&
    (!receipt.plaidItemId || receipt.plaidItemId === b.plaidItemId),
  ) : [];
  const bank = active && state.transactions.find((b) => b.id === active.transactionId);
  const history = receipt ? state.events.filter((e) => e.receiptId === receipt.id) : [];

  async function save(path: "import" | "confirm", body: object) {
    setBusy(true);
    setMessage("");
    setReport(undefined);
    try {
      const response = await fetch(`/api/reconciliation/${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (path === "import" && "importedRows" in result) {
        setReport(result);
        if (result.importedRows) select("");
      } else if (!response.ok) {
        setMessage(result.error ?? "Could not save this decision.");
      } else setMessage("Decision saved.");
      if (response.ok || response.status === 409) {
        const fresh = await fetch("/api/reconciliation", { cache: "no-store" });
        if (!fresh.ok) throw new Error("Unable to refresh");
        setState(await fresh.json());
      }
    } catch {
      setMessage("Could not verify the latest changes. Reload before trying again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto min-h-screen max-w-6xl px-4 py-8 tabular-nums sm:px-8">
      <Link href="/" className="inline-flex items-center gap-2 text-sm text-brand-300"><ArrowLeft size={16} /> Dashboard</Link>
      <header className="mt-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Reconciliation</h1>
          <p className="mt-1 text-sm text-slate-300">Compare receipts with bank transactions. Decisions stay in your account.</p>
        </div>
        <div className="flex items-center gap-3 text-sm text-slate-300">
          <Download size={16} /> Differences
          {(["csv", "json"] as const).map((format) => (
            <a key={format} className="text-brand-300 underline underline-offset-4" href={`/api/reconciliation/export?format=${format}`}>
              {format.toUpperCase()}
            </a>
          ))}
        </div>
      </header>
      <fieldset disabled={busy} className="mt-6 min-w-0" aria-busy={busy}>
        <legend className="sr-only">Receipt import and decisions</legend>
        <form className="flex flex-wrap items-end gap-3 border-y border-slate-700 py-5" onSubmit={async (event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          const file = fields.get("file");
          if (!(file instanceof File)) return;
          if (file.size > 2 * 1024 * 1024) return setMessage("Choose a file no larger than 2 MB.");
          try {
            await save("import", { csv: await file.text(), accountId: fields.get("account") || undefined });
          } catch {
            setMessage("Could not read this file. Choose a readable CSV file.");
          }
        }}>
          <label className="grid min-w-0 flex-1 gap-2 text-sm font-medium" style={{ flexBasis: "18rem" }}>
            Receipt file
            <input name="file" required type="file" accept=".csv,text/csv" className="min-w-0 text-sm text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-700 file:px-3 file:py-2 file:text-white" />
          </label>
          {accounts.size > 0 && <label className="grid min-w-0 gap-2 text-sm">Bank account
            <select name="account" className={`${control} max-w-full sm:max-w-56`}>
              <option value="">All accounts</option>
              {Array.from(accounts, (id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>}
          <button className={action}><Upload size={16} /> Import CSV</button>
          <p className="w-full break-words text-xs text-slate-400">Required columns: <code>reference,date,merchant,amount,currency,memo</code></p>
        </form>
        <div role="status" className="mt-3 text-sm text-slate-200">
          {busy ? "Saving…" : message}
          {report && <p>{report.duplicateFile ? "This file was already imported." : `${report.importedRows} imported. ${report.rejectedRows} rejected.`}</p>}
          {!!report?.rejected.length && <ul className="max-h-32 overflow-auto break-words text-amber-300">
            {report.rejected.map(({ line, reason }) => <li key={line}>Line {line}: {reason}</li>)}
          </ul>}
        </div>
        {!receipt ? <p className="py-12 text-center text-slate-300">Import a receipt file to start matching your bank entries.</p> : (
          <div className="mt-6 grid min-w-0 gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] md:gap-10">
            <section>
              <h2 className="mb-3 font-semibold">Receipts <span className="ml-1 text-slate-400">{state.receipts.length}</span></h2>
              <div className="max-h-60 divide-y divide-slate-800 overflow-auto md:max-h-[60vh]">
                {state.receipts.map((row) => {
                  const status = byReceipt.get(row.id)?.status ?? "unmatched";
                  return <button key={row.id} type="button" aria-pressed={row.id === receipt.id} onClick={() => select(row.id)}
                    className="block w-full border-l-2 border-transparent p-3 text-left text-sm hover:bg-slate-800 aria-pressed:border-brand-300 aria-pressed:bg-slate-800">
                    <span className="flex flex-wrap justify-between gap-2"><strong className="break-all">{row.referenceCode}</strong>{money(row)}</span>
                    <span className="mt-1 block truncate text-slate-300">{row.merchant}</span>
                    <span className="mt-1 flex flex-wrap justify-between gap-2 text-xs text-slate-400">{row.occurredOn} · Row {row.sourceRowNumber}
                      <span className={statusColor[status]}>{statusName[status]}</span>
                    </span>
                  </button>;
                })}
              </div>
            </section>
            <section className="min-w-0 break-words">
              <h2 className="font-semibold">Match review</h2>
              <div className="mt-3 border-y border-slate-700 py-4">
                <p className="text-sm text-slate-400">Receipt {receipt.referenceCode} · {receipt.occurredOn}</p>
                <p className="mt-1 flex flex-wrap justify-between gap-2 text-lg font-semibold"><span>{receipt.merchant}</span>{money(receipt)}</p>
                {receipt.memo && <p className="mt-1 text-sm text-slate-300">{receipt.memo}</p>}
              </div>
              <form key={`${receipt.id}:${match?.version}`} className="mt-4 grid min-w-0 gap-4" onSubmit={(event) => {
                event.preventDefault();
                const fields = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
                const transactionId = fields.get("release") ? null : bank?.id ?? fields.get("charge");
                const reason = String(fields.get("reason") ?? "").trim();
                void save("confirm", { receiptId: receipt.id, expectedVersion: match?.version ?? 0, transactionId, reason: reason || undefined });
              }}>
                {bank ? <div>
                  <p className="text-sm text-slate-400">Bank entry {bank.plaidId ?? bank.id} · {bank.day}</p>
                  <p className="mt-1 flex flex-wrap justify-between gap-2 text-lg font-semibold"><span>{bank.merchant}</span>{money(bank)}</p>
                  {match?.reopenReason && <p className="mt-3 text-sm text-amber-300">Needs review. {match.reopenReason}</p>}
                </div> : candidates.length ? <label className="grid min-w-0 gap-2 text-sm">Bank transaction
                  <select className={`${control} min-w-0 max-w-full`} name="charge" required defaultValue="">
                    <option disabled value="">Choose a bank entry</option>
                    {candidates.map((row) => <option key={row.id} value={row.id}>{row.day} · {money(row)} · {row.merchant} · {row.plaidId ?? row.id}</option>)}
                  </select>
                </label> : <p className="text-sm text-slate-300">No available bank entries. Sync your account or leave this receipt unmatched.</p>}
                <label className="grid min-w-0 gap-2 text-sm">Reason (optional)
                  <input name="reason" maxLength={500} className={`${control} min-w-0`} />
                </label>
                <div className="flex flex-wrap gap-3">
                  {(candidates.length > 0 || (bank && !bank.removed && match?.status === "needs_review")) &&
                    <button className={action}><Check size={16} /> {bank ? "Confirm again" : "Confirm match"}</button>}
                  {match?.status !== "unmatched" && <button name="release" value="yes" formNoValidate className={control}>Mark unmatched</button>}
                </div>
              </form>
              <h3 className="mb-3 mt-8 font-semibold">Decision history</h3>
              {!history.length && <p className="text-sm text-slate-400">No decisions yet for this receipt.</p>}
              <ol className="space-y-4 border-l border-slate-700 pl-4 text-sm">
                {history.map((event) => <li key={event.id}>
                  <p className={statusColor[event.newStatus]}>{statusName[event.newStatus]} · {event.actor === "sync" ? "Bank sync" : "You"}</p>
                  <p>{event.reason}</p>
                  <time className="text-xs text-slate-400" dateTime={event.createdAt}>{event.createdAt.slice(0, 16).replace("T", " ")} UTC</time>
                </li>)}
              </ol>
            </section>
          </div>
        )}
      </fieldset>
    </main>
  );
}
