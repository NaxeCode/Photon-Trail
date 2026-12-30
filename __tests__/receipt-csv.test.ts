import { decimalToCents, parseReceiptCsv } from "@/lib/reconciliation/csv";

const header = "reference,date,merchant,amount,currency,memo";

describe("decimalToCents", () => {
  it("parses exact signed decimals without float drift", () => {
    expect(decimalToCents("54.70")).toBe(5470);
    expect(decimalToCents("0.29")).toBe(29);
    expect(decimalToCents("19.99")).toBe(1999);
    expect(decimalToCents("-12.30")).toBe(-1230);
    expect(decimalToCents("+5")).toBe(500);
    expect(decimalToCents("5.5")).toBe(550);
    expect(decimalToCents("-0.00")).toBe(0);
    expect(decimalToCents("0")).toBe(0);
  });

  it("rejects malformed, exponent, grouped and over-precise values", () => {
    for (const bad of ["", " ", "54.700", ".50", "5.", "1e3", "1,000.00", "$5.00", " 5.00", "5.00 ", "--5", "NaN", "Infinity", "54,70", "5.0.0"]) {
      expect(decimalToCents(bad)).toBeNull();
    }
  });

  it("bounds values to numeric(14,2)", () => {
    expect(decimalToCents("999999999999.99")).toBe(99999999999999);
    expect(decimalToCents("-999999999999.99")).toBe(-99999999999999);
    expect(decimalToCents("1000000000000.00")).toBeNull();
    expect(decimalToCents("999999999999.999")).toBeNull();
  });
});

describe("parseReceiptCsv", () => {
  it("parses basic rows with source row numbers", () => {
    const result = parseReceiptCsv(`${header}\nR1,2026-01-02,Corner Store,54.70,USD,weekly\nR2,2026-01-03,Metro,-3.25,EUR,refund\n`);
    expect(result.rejected).toEqual([]);
    expect(result.rows).toEqual([
      { sourceRowNumber: 1, referenceCode: "R1", occurredOn: "2026-01-02", merchant: "Corner Store", amountCents: 5470, currency: "USD", memo: "weekly" },
      { sourceRowNumber: 2, referenceCode: "R2", occurredOn: "2026-01-03", merchant: "Metro", amountCents: -325, currency: "EUR", memo: "refund" },
    ]);
  });

  it("retains duplicate rows and duplicate 54.70 amounts", () => {
    const text = `${header}\nR1,2026-01-02,Store,54.70,USD,same\nR1,2026-01-02,Store,54.70,USD,same\n`;
    const result = parseReceiptCsv(text);
    expect(result.rejected).toEqual([]);
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((r) => r.amountCents)).toEqual([5470, 5470]);
  });

  it("handles BOM, CRLF, quoting, commas, escaped quotes and multiline fields", () => {
    const text = `\uFEFF${header}\r\n"R,1",2026-01-02,"Store ""A""",10.00,USD,"first line\r\nsecond, line"\r\nR2,2026-01-03,Plain,1.00,GBP,ok\r\n`;
    const result = parseReceiptCsv(text);
    expect(result.rejected).toEqual([]);
    expect(result.rows).toEqual([
      { sourceRowNumber: 1, referenceCode: "R,1", occurredOn: "2026-01-02", merchant: 'Store "A"', amountCents: 1000, currency: "USD", memo: "first line\r\nsecond, line" },
      { sourceRowNumber: 2, referenceCode: "R2", occurredOn: "2026-01-03", merchant: "Plain", amountCents: 100, currency: "GBP", memo: "ok" },
    ]);
  });

  it("reports malformed header and empty / header-only input as rejections without throwing", () => {
    expect(parseReceiptCsv("")).toEqual({ rows: [], rejected: [{ line: 1, reason: expect.any(String) }] });
    expect(parseReceiptCsv("ref,date,merchant,amount,currency,memo\nR1,2026-01-02,Store,1.00,USD,x\n")).toEqual({
      rows: [],
      rejected: [{ line: 1, reason: expect.any(String) }],
    });
    expect(parseReceiptCsv(`${header}\n`)).toEqual({ rows: [], rejected: [{ line: 2, reason: expect.any(String) }] });
    expect(parseReceiptCsv(`${header} \nR1,2026-01-02,Store,1.00,USD,x\n`).rows).toEqual([]);
  });

  it("rejects invalid dates, merchants, currencies, amounts and wrong column counts by physical start line", () => {
    const text = [
      header,
      "R1,2024-02-30,Store,1.00,USD,not a real date",
      "R2,2023-02-29,Store,1.00,USD,not a leap year",
      "R3,2026-13-01,Store,1.00,USD,bad month",
      "R4,01/02/2026,Store,1.00,USD,wrong format",
      "R5,2026-01-02,,1.00,USD,empty merchant",
      "R6,2026-01-02,   ,1.00,USD,blank merchant",
      "R7,2026-01-02,Store,1.00,ZZZ,unknown currency",
      "R8,2026-01-02,Store,1.00,usd,lowercase currency",
      "R9,2026-01-02,Store,1.000,USD,too precise",
      "R10,2026-01-02,Store,1000000000000.00,USD,over ledger bound",
      "R11,2026-01-02,Store,1.00,USD",
      "R12,2026-01-02,Store,1.00,USD,extra,field",
      "R13,2026-01-02,Store,1.00,USD,valid",
    ].join("\n");
    const result = parseReceiptCsv(text);
    expect(result.rows).toEqual([
      { sourceRowNumber: 13, referenceCode: "R13", occurredOn: "2026-01-02", merchant: "Store", amountCents: 100, currency: "USD", memo: "valid" },
    ]);
    expect(result.rejected.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(result.rejected.every((r) => typeof r.reason === "string" && r.reason.length > 0)).toBe(true);
  });

  it("accepts current currency codes and rejects noncodes and text Postgres cannot store", () => {
    const result = parseReceiptCsv([
      header,
      "R1,2026-01-01,Store,1.00,BYN,ok",
      "R2,2026-01-01,Store,1.00,NZ,short",
      "R3,2026-01-01,Store,1.00,constructor,not a code",
      "R4,2026-01-01,Store,1.00,USD,bad\0memo",
    ].join("\n"));
    expect(result.rows.map((row) => row.currency)).toEqual(["BYN"]);
    expect(result.rejected.map((r) => r.line)).toEqual([3, 4, 5]);
  });

  it("accepts a real leap day and the ledger bound", () => {
    const result = parseReceiptCsv(`${header}\nR1,2024-02-29,Store,999999999999.99,USD,max\n`);
    expect(result.rejected).toEqual([]);
    expect(result.rows[0].amountCents).toBe(99999999999999);
  });

  it("rejects malformed CSV quoting and unterminated quotes, continuing after a recoverable error", () => {
    const text = `${header}\nR1,2026-01-02,"unterminated,1.00,USD,x\nR2,2026-01-02,Store,2.00,USD,after\n`;
    // Unterminated quote swallows the rest, so both rows are lost in one record.
    expect(parseReceiptCsv(text).rows).toEqual([]);
    expect(parseReceiptCsv(text).rejected).toHaveLength(1);
    expect(parseReceiptCsv(text).rejected[0].line).toBe(2);

    const badQuote = `${header}\nR1,2026-01-02,"Store"x,1.00,USD,x\nR2,2026-01-02,Store,2.00,USD,after\n`;
    const result = parseReceiptCsv(badQuote);
    expect(result.rejected.map((r) => r.line)).toEqual([2]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].referenceCode).toBe("R2");
  });

  it("uses the physical start line for a multiline row that fails validation", () => {
    const text = `${header}\nR1,2026-01-02,Store,1.00,USD,"line one\nline two"\nR2,2026-02-30,Store,1.00,USD,bad\n`;
    const result = parseReceiptCsv(text);
    expect(result.rows).toHaveLength(1);
    expect(result.rejected).toEqual([{ line: 4, reason: expect.any(String) }]);
  });

  it("skips blank lines", () => {
    const result = parseReceiptCsv(`${header}\n\nR1,2026-01-02,Store,1.00,USD,x\n\n`);
    expect(result.rejected).toEqual([]);
    expect(result.rows).toHaveLength(1);
  });
});
