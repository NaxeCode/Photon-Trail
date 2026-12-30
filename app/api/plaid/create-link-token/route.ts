import { CountryCode, Products } from "plaid";
import { getServerAuthSession } from "@/lib/auth";
import { plaidClient } from "@/lib/plaid";
import { NextResponse } from "next/server";

export async function POST() {
  const session = await getServerAuthSession();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!process.env.PLAID_CLIENT_ID || !process.env.PLAID_SECRET) {
    return NextResponse.json(
      { error: "Plaid keys missing on server" },
      { status: 500 },
    );
  }

  try {
    const response = await plaidClient.linkTokenCreate({
      user: { client_user_id: session.user.id },
      client_name: "Photon Trail",
      products: [Products.Transactions],
      language: "en",
      country_codes: [CountryCode.Us],
      redirect_uri: process.env.PLAID_REDIRECT_URI ?? undefined,
      webhook: process.env.PLAID_WEBHOOK_URL || undefined,
    });

    return NextResponse.json({ link_token: response.data.link_token });
  } catch (error) {
    console.error("Plaid link token error", error);
    return NextResponse.json({ error: "Failed to create link token" }, { status: 500 });
  }
}
