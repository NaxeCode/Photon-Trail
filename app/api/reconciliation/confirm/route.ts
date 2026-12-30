import { z } from "zod";
import { confirmMatch, markUnmatched } from "@/lib/reconciliation/service";
import { withReviewer } from "../session";

const decision = z.object({
  receiptId: z.string().uuid(),
  transactionId: z.string().uuid().nullable(),
  expectedVersion: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(500).regex(/^[^\0]+$/).optional(),
}).strict();

export async function POST(request: Request) {
  return withReviewer(async (userId) => {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return Response.json({ error: "Expected a JSON decision." }, { status: 415 });
    }
    const parsed = decision.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "Invalid decision." }, { status: 400 });
    const { transactionId, ...review } = parsed.data;
    const match = transactionId === null
      ? await markUnmatched(userId, review)
      : await confirmMatch(userId, { ...review, transactionId });
    return Response.json(match);
  });
}
