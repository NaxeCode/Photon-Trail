import { listReconciliationState } from "@/lib/reconciliation/service";
import { withReviewer } from "./session";

export const dynamic = "force-dynamic";

export async function GET() {
  return withReviewer(async (userId) => Response.json(await listReconciliationState(userId)));
}
