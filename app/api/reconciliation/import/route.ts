import { z } from "zod";
import { importReceipts } from "@/lib/reconciliation/import";
import { withReviewer } from "../session";

const identifier = z.string().trim().min(1).max(256).regex(/^[^\0]+$/);
const file = z.object({ csv: z.string(), plaidItemId: identifier.optional(), accountId: identifier.optional() }).strict();

export async function POST(request: Request) {
  return withReviewer(async (userId) => {
    const type = request.headers.get("content-type")?.split(";")[0];
    if (type !== "application/json" && type !== "text/csv") {
      return Response.json({ error: "Expected a CSV file or JSON upload." }, { status: 415 });
    }
    const parsed = file.safeParse(type === "text/csv" ? { csv: await request.text() } : await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid receipt upload." }, { status: 400 });
    if (Buffer.byteLength(parsed.data.csv) > 2 * 1024 * 1024) {
      return Response.json({ error: "Choose a file no larger than 2 MB." }, { status: 413 });
    }
    const report = await importReceipts(userId, parsed.data);
    return Response.json(report, { status: report.duplicateFile ? 409 : report.importedRows ? 201 : 422 });
  });
}
