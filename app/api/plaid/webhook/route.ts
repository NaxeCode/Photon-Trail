import { syncPlaidItemById } from "@/lib/plaid-sync";
import {
  PlaidWebhookVerifier,
  verifyPlaidWebhookSecret,
} from "@/lib/plaid-webhook-verify";
import { NextResponse } from "next/server";

const verifier = new PlaidWebhookVerifier();

export async function POST(request: Request) {
  const rawBody = Buffer.from(await request.arrayBuffer());
  const header = request.headers.get("Plaid-Verification");
  const secretOk = verifyPlaidWebhookSecret(
    process.env.PLAID_WEBHOOK_SECRET,
    new URL(request.url).searchParams.get("secret"),
  );

  if (!secretOk) {
    const result = await verifier.verify({ header, rawBody });
    if (!result.ok) {
      if (result.reason === "unavailable" || (!header && !process.env.PLAID_WEBHOOK_SECRET?.trim())) {
        return NextResponse.json({ error: "Webhook unavailable" }, { status: 503 });
      }
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const itemId = body && typeof body === "object" && "item_id" in body ? body.item_id : null;
  if (typeof itemId !== "string" || !itemId) {
    return NextResponse.json({ error: "Missing item_id" }, { status: 400 });
  }

  try {
    const summary = await syncPlaidItemById(itemId);
    return NextResponse.json({ ok: true, summary });
  } catch (error) {
    console.error("Plaid webhook error", error);
    return NextResponse.json({ error: "Webhook sync failed" }, { status: 500 });
  }
}
