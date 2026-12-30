export interface ReceiptCsvRow {
  sourceRowNumber: number;
  referenceCode: string;
  occurredOn: string;
  merchant: string;
  amountCents: number;
  currency: string;
  memo: string;
}

export interface ReceiptCsvRejection {
  line: number;
  reason: string;
}

export interface ParseReceiptCsvResult {
  rows: ReceiptCsvRow[];
  rejected: ReceiptCsvRejection[];
}

const EXPECTED_HEADER = ["reference", "date", "merchant", "amount", "currency", "memo"] as const;

const currencies = new Set(Intl.supportedValuesOf("currency"));

export function decimalToCents(input: string): number | null {
  const match = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(input);
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  // Convert the integer digit string only. The ledger's 14 digits fit exactly in a JS integer.
  const cents = Number(whole + fraction.padEnd(2, "0"));
  if (cents > 99_999_999_999_999) return null;
  return sign === "-" && cents !== 0 ? -cents : cents;
}

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

interface RawRecord {
  fields: string[];
  startLine: number;
  error?: string;
}

function* parseRecords(text: string): Generator<RawRecord> {
  let i = 0;
  let line = 1;
  const n = text.length;

  while (i < n) {
    // Skip blank physical lines.
    if (text[i] === "\n") { i++; line++; continue; }
    if (text[i] === "\r") {
      i += text[i + 1] === "\n" ? 2 : 1;
      line++;
      continue;
    }

    const startLine = line;
    const fields: string[] = [];
    let error: string | undefined;

    for (;;) {
      let field = "";
      if (text[i] === '"') {
        i++;
        let closed = false;
        while (i < n) {
          const ch = text[i];
          if (ch === '"') {
            if (text[i + 1] === '"') { field += '"'; i += 2; }
            else { i++; closed = true; break; }
          } else {
            if (ch === "\n") line++;
            else if (ch === "\r" && text[i + 1] !== "\n") line++;
            field += ch;
            i++;
          }
        }
        if (!closed) {
          error = "unterminated quoted field";
          fields.push(field);
          i = n; // rest of input is inside the quoted field
          break;
        }
        // After a closing quote only a comma or a line break may follow.
        if (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") {
          error = "unexpected character after closing quote";
          // Resynchronise on the next physical line.
          while (i < n && text[i] !== "\n") i++;
        }
      } else {
        while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") {
          if (text[i] === '"') { error = "unexpected quote in unquoted field"; break; }
          field += text[i];
          i++;
        }
        if (error) {
          while (i < n && text[i] !== "\n") i++;
        }
      }
      fields.push(field);
      if (error || i >= n) break;
      if (text[i] === ",") { i++; continue; }
      // Line break ends the record.
      if (text[i] === "\n") { i++; line++; }
      else if (text[i] === "\r") { i += text[i + 1] === "\n" ? 2 : 1; line++; }
      break;
    }
    yield { fields, startLine, error };
  }
}

export function parseReceiptCsv(text: string): ParseReceiptCsvResult {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  if (body.trim() === "") {
    return { rows: [], rejected: [{ line: 1, reason: "empty input" }] };
  }

  const records = parseRecords(body);
  const header = records.next().value;
  if (!header || header.error || header.fields.length !== EXPECTED_HEADER.length ||
      !EXPECTED_HEADER.every((name, idx) => header.fields[idx] === name)) {
    return { rows: [], rejected: [{ line: header?.startLine ?? 1, reason: "malformed header" }] };
  }

  const rows: ReceiptCsvRow[] = [];
  const rejected: ReceiptCsvRejection[] = [];
  let sourceRowNumber = 0;

  for (const record of records) {
    sourceRowNumber++;
    if (record.error || record.fields.some((field) => field.includes("\0"))) {
      rejected.push({ line: record.startLine, reason: record.error ?? "invalid null character" });
      continue;
    }
    const [referenceCode, occurredOn, merchant, amount, currency, memo] = record.fields;
    if (record.fields.length !== EXPECTED_HEADER.length) {
      rejected.push({ line: record.startLine, reason: `expected ${EXPECTED_HEADER.length} fields, got ${record.fields.length}` });
      continue;
    }
    if (referenceCode.trim() === "") {
      rejected.push({ line: record.startLine, reason: "empty reference code" });
      continue;
    }
    if (!isRealDate(occurredOn)) {
      rejected.push({ line: record.startLine, reason: `invalid date: ${occurredOn}` });
      continue;
    }
    if (merchant.trim() === "") {
      rejected.push({ line: record.startLine, reason: "empty merchant" });
      continue;
    }
    const amountCents = decimalToCents(amount);
    if (amountCents === null) {
      rejected.push({ line: record.startLine, reason: `invalid amount: ${amount}` });
      continue;
    }
    if (!currencies.has(currency)) {
      rejected.push({ line: record.startLine, reason: `invalid currency: ${currency}` });
      continue;
    }
    rows.push({ sourceRowNumber, referenceCode, occurredOn, merchant, amountCents, currency, memo });
  }

  if (!sourceRowNumber) {
    return { rows: [], rejected: [{ line: 2, reason: "no data rows" }] };
  }
  return { rows, rejected };
}
