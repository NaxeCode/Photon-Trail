import { exportDifferences } from "@/lib/reconciliation/export";
import { listReconciliationState } from "@/lib/reconciliation/service";
import { withReviewer } from "../session";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return withReviewer(async (userId) => {
    const format = new URL(request.url).searchParams.get("format") ?? "csv";
    if (format !== "csv" && format !== "json") {
      return Response.json({ error: "Choose CSV or JSON." }, { status: 400 });
    }
    const state = await listReconciliationState(userId, false);
    return new Response(exportDifferences(state, format), { headers: {
      "Content-Type": format === "csv" ? "text/csv; charset=utf-8" : "application/json",
      "Content-Disposition": `attachment; filename="differences.${format}"`,
    } });
  });
}
