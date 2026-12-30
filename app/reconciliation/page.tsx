import { redirect } from "next/navigation";
import { getServerAuthSession } from "@/lib/auth";
import { listReconciliationState } from "@/lib/reconciliation/service";
import { ReviewDesk } from "./review-desk";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reconciliation | Photon Trail" };

export default async function ReconciliationPage() {
  const session = await getServerAuthSession();
  if (!session?.user?.id) redirect("/signin");
  return <ReviewDesk initialState={await listReconciliationState(session.user.id)} />;
}
