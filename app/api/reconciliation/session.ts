import { getServerAuthSession } from "@/lib/auth";
import { ReconciliationError } from "@/lib/reconciliation/service";

export async function withReviewer(handle: (userId: string) => Promise<Response>) {
  const session = await getServerAuthSession();
  if (!session?.user?.id) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const response = await handle(session.user.id);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    if (!(error instanceof ReconciliationError)) throw error;
    return Response.json({ error: error.message, code: error.code }, { status: error.code === "conflict" ? 409 : 404 });
  }
}
