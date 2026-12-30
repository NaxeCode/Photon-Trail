import { POST } from "@/app/api/plaid/webhook/route";
import { POST as createLinkToken } from "@/app/api/plaid/create-link-token/route";
import { syncPlaidItemById } from "@/lib/plaid-sync";
import { plaidClient } from "@/lib/plaid";
import { PlaidWebhookVerifier } from "@/lib/plaid-webhook-verify";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import type { JWKPublicKey } from "plaid";

vi.mock("@/lib/plaid-sync", () => ({ syncPlaidItemById: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getServerAuthSession: async () => ({ user: { id: "user" } }) }));
vi.mock("@/lib/plaid", () => ({
  plaidClient: { webhookVerificationKeyGet: vi.fn(), linkTokenCreate: vi.fn() },
}));

const NOW = 1_700_000_000;
const fetchKey = vi.mocked(plaidClient.webhookVerificationKeyGet, { partial: true });

function b64url(input: Buffer | string) {
  return Buffer.from(input).toString("base64url");
}

function makeKey(kid = "kid-1", expiredAt: number | null = null) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  if (!jwk.x || !jwk.y) throw new Error("Expected EC coordinates");
  const key: JWKPublicKey = {
    alg: "ES256",
    crv: "P-256",
    kid,
    kty: "EC",
    use: "sig",
    x: jwk.x,
    y: jwk.y,
    created_at: NOW - 1000,
    expired_at: expiredAt,
  };
  return { privateKey, key };
}

async function signToken(
  body: string,
  privateKey: KeyObject,
  overrides: { header?: Record<string, unknown>; payload?: Record<string, unknown> } = {},
) {
  const header = { alg: "ES256", kid: "kid-1", ...overrides.header };
  const payload = {
    iat: NOW,
    request_body_sha256: createHash("sha256").update(body).digest("hex"),
    ...overrides.payload,
  };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${b64url(signature)}`;
}

function mockKeyFetch(key: JWKPublicKey) {
  fetchKey.mockResolvedValue({ data: { key, request_id: "local" } });
}

beforeEach(() => {
  vi.setSystemTime(NOW * 1000);
  vi.stubEnv("PLAID_WEBHOOK_SECRET", "");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("PlaidWebhookVerifier", () => {
  it("accepts a real locally signed token for the raw body", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    await expect(
      verifier.verify({ header: await signToken('{"item_id":"x"}', privateKey), rawBody: '{"item_id":"x"}' }),
    ).resolves.toEqual({ ok: true });
    expect(fetchKey).toHaveBeenCalledWith({ key_id: "kid-1" });
  });

  it("rejects a wrong alg", async () => {
    const { privateKey } = makeKey();
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken("{}", privateKey, { header: { alg: "none" } });
    await expect(verifier.verify({ header, rawBody: "{}" })).resolves.toMatchObject({ ok: false });
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it("rejects a tampered signature", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const token = await signToken("{}", privateKey);
    const tampered = `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`;
    await expect(verifier.verify({ header: tampered, rawBody: "{}" })).resolves.toMatchObject({ ok: false });
  });

  it("requires Plaid's hexadecimal request_body_sha256 claim", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const payload = { request_body_sha256: undefined, data: b64url(createHash("sha256").update("{}").digest()) };
    const header = await signToken("{}", privateKey, { payload });
    expect((await verifier.verify({ header, rawBody: "{}" })).ok).toBe(false);
  });

  it("rejects a tampered body", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken('{"item_id":"x"}', privateKey);
    await expect(verifier.verify({ header, rawBody: '{"item_id":"y"}' })).resolves.toMatchObject({ ok: false });
  });

  it.each([NOW - 301, NOW + 301])("rejects iat outside five minutes: %s", async (iat) => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken("{}", privateKey, { payload: { iat } });
    await expect(verifier.verify({ header, rawBody: "{}" })).resolves.toMatchObject({ ok: false });
  });

  it("rejects a missing or malformed header without fetching a key", async () => {
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    await expect(verifier.verify({ header: undefined, rawBody: "{}" })).resolves.toMatchObject({ ok: false });
    await expect(verifier.verify({ header: "not-a-jwt", rawBody: "{}" })).resolves.toMatchObject({ ok: false });
    expect(fetchKey).not.toHaveBeenCalled();
  });

  it("caches a fetched key by kid", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken("{}", privateKey);
    await verifier.verify({ header, rawBody: "{}" });
    await verifier.verify({ header, rawBody: "{}" });
    expect(fetchKey).toHaveBeenCalledTimes(1);
  });

  it("rejects an expired verification key", async () => {
    const { privateKey, key } = makeKey("kid-1", NOW - 1);
    mockKeyFetch(key);
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken("{}", privateKey);
    await expect(verifier.verify({ header, rawBody: "{}" })).resolves.toMatchObject({ ok: false });
  });

  it("reports unavailable when key retrieval throws", async () => {
    fetchKey.mockRejectedValue(new Error("plaid down"));
    const { privateKey } = makeKey();
    const verifier = new PlaidWebhookVerifier({ client: plaidClient, now: () => NOW });
    const header = await signToken("{}", privateKey);
    await expect(verifier.verify({ header, rawBody: "{}" })).resolves.toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

it("registers the configured webhook URL without appending a secret", async () => {
  const webhook = "https://example.org/api/plaid/webhook?source=bank";
  vi.stubEnv("PLAID_WEBHOOK_URL", webhook);
  vi.stubEnv("PLAID_WEBHOOK_SECRET", "configured");
  vi.stubEnv("PLAID_CLIENT_ID", "client");
  vi.stubEnv("PLAID_SECRET", "fixture");
  vi.mocked(plaidClient.linkTokenCreate, { partial: true }).mockResolvedValue({
    data: { link_token: "token", expiration: "2030-01-01", request_id: "local" },
  });
  expect((await createLinkToken()).status).toBe(200);
  expect(plaidClient.linkTokenCreate).toHaveBeenCalledWith(expect.objectContaining({ webhook }));
});

describe("POST /api/plaid/webhook", () => {
  const sync = vi.mocked(syncPlaidItemById);
  const summary = { itemId: "fixture-item", added: 1, modified: 0, removed: 0, conflict: false };
  const conflict = { ...summary, added: 0, conflict: true };

  beforeEach(() => {
    sync.mockReset().mockResolvedValue(summary);
  });

  async function signedRequest(kid: string, body = JSON.stringify({ item_id: summary.itemId })) {
    const { privateKey, key } = makeKey(kid);
    mockKeyFetch(key);
    const token = await signToken(body, privateKey, { header: { kid } });
    return request(body, { headers: { "Plaid-Verification": token } });
  }

  it("returns 503 for redelivery after three sync conflicts", async () => {
    sync.mockResolvedValue(conflict);
    const response = await POST(await signedRequest("persistent"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "Sync conflict, retry later" });
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it("retries a transient conflict and returns the committed summary", async () => {
    sync.mockResolvedValueOnce(conflict);
    const response = await POST(await signedRequest("transient"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, summary });
    expect(sync).toHaveBeenNthCalledWith(2, summary.itemId);
  });

  function request(rawBody: string, init: RequestInit = {}) {
    return new Request("http://localhost/api/plaid/webhook", {
      method: "POST",
      body: rawBody,
      ...init,
    });
  }

  it("syncs on a valid signature and parses the raw body", async () => {
    const { privateKey, key } = makeKey();
    mockKeyFetch(key);
    vi.stubEnv("PLAID_WEBHOOK_SECRET", "");
    const rawBody = '{  "item_id": "fixture-item" }\n';
    const header = await signToken(rawBody, privateKey);
    const changed = await POST(request(`\uFEFF${rawBody}`, { headers: { "Plaid-Verification": header } }));
    expect(changed.status).toBe(401);
    expect(syncPlaidItemById).not.toHaveBeenCalled();
    const response = await POST(
      request(rawBody, { headers: { "Plaid-Verification": header } }),
    );
    expect(response.status).toBe(200);
    expect(syncPlaidItemById).toHaveBeenCalledWith("fixture-item");
  });

  it.each([
    ["replace-me", undefined],
    ["configured", undefined],
    ["configured", "invalid"],
  ])("rejects a matching query secret without a valid signature (case %#)", async (secret, token) => {
    vi.stubEnv("PLAID_WEBHOOK_SECRET", secret);
    const response = await POST(new Request(`http://localhost/api/plaid/webhook?secret=${secret}`, {
      method: "POST",
      headers: token ? { "Plaid-Verification": token } : {},
      body: JSON.stringify({ item_id: "fixture-item" }),
    }));
    expect(response.status).toBe(401);
    expect(sync).not.toHaveBeenCalled();
  });

  it("rejects unsigned requests without a query string", async () => {
    const response = await POST(request(JSON.stringify({ item_id: "x" })));
    expect(response.status).toBe(401);
    expect(sync).not.toHaveBeenCalled();
  });

  it("returns 401 for a bad signature and no secret", async () => {
    vi.stubEnv("PLAID_WEBHOOK_SECRET", "");
    const response = await POST(
      request(JSON.stringify({ item_id: "x" }), {
        headers: { "Plaid-Verification": "bogus" },
      }),
    );
    expect(response.status).toBe(401);
    expect(syncPlaidItemById).not.toHaveBeenCalled();
  });

  it("returns 503 when verification is unavailable and no secret is configured", async () => {
    fetchKey.mockRejectedValue(new Error("plaid down"));
    const { privateKey } = makeKey();
    const rawBody = JSON.stringify({ item_id: "x" });
    const response = await POST(
      request(rawBody, {
        headers: { "Plaid-Verification": await signToken(rawBody, privateKey, { header: { kid: "not-cached" } }) },
      }),
    );
    expect(response.status).toBe(503);
    expect(syncPlaidItemById).not.toHaveBeenCalled();
  });

  it("returns 400 for an authenticated request with malformed JSON or missing item_id", async () => {
    const bad = await POST(await signedRequest("malformed", "{not json"));
    expect(bad.status).toBe(400);
    const missing = await POST(await signedRequest("missing", "{}"));
    expect(missing.status).toBe(400);
    expect(syncPlaidItemById).not.toHaveBeenCalled();
  });
});
