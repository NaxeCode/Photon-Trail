import { createHash, createPublicKey, timingSafeEqual, type KeyObject } from "node:crypto";
import { decodeProtectedHeader, jwtVerify } from "jose";
import type { JWKPublicKey } from "plaid";
import { plaidClient } from "./plaid";

interface VerificationClient {
  webhookVerificationKeyGet(request: { key_id: string }): Promise<{ data: { key: JWKPublicKey } }>;
}

type Verification = { ok: true } | { ok: false; reason: "invalid" | "unavailable" };
const invalid: Verification = { ok: false, reason: "invalid" };
const fiveMinutes = 300;

export class PlaidWebhookVerifier {
  private readonly client: VerificationClient;
  private readonly now: () => number;
  private readonly cache = new Map<string, { publicKey: KeyObject; expires: number }>();

  constructor(options: { client?: VerificationClient; now?: () => number } = {}) {
    this.client = options.client ?? plaidClient;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async verify({ header, rawBody }: {
    header: string | undefined | null;
    rawBody: string | Uint8Array;
  }): Promise<Verification> {
    if (!header) return invalid;
    try {
      const { alg, kid } = decodeProtectedHeader(header);
      if (alg !== "ES256" || typeof kid !== "string" || !kid.trim()) return invalid;
      const key = await this.keyFor(kid);
      if (!key) return { ok: false, reason: "unavailable" };
      const { payload } = await jwtVerify(header, key, {
        algorithms: ["ES256"], maxTokenAge: fiveMinutes, currentDate: new Date(this.now() * 1000),
      });
      const claimed = payload.request_body_sha256;
      if (typeof claimed !== "string" || !/^[0-9a-f]{64}$/i.test(claimed)) return invalid;
      const actual = createHash("sha256").update(rawBody).digest();
      return timingSafeEqual(actual, Buffer.from(claimed, "hex")) ? { ok: true } : invalid;
    } catch {
      // A malformed JWT, unusable public key or failed signature never authorizes sync.
      return invalid;
    }
  }

  private async keyFor(kid: string) {
    const now = this.now();
    const cached = this.cache.get(kid);
    if (cached && now < cached.expires) return cached.publicKey;
    const response = await this.client.webhookVerificationKeyGet({ key_id: kid }).catch(() => null);
    if (!response) return null;
    const { key } = response.data;
    if (key.kid !== kid || key.alg !== "ES256" || key.kty !== "EC" || key.crv !== "P-256" || key.use !== "sig") {
      throw new Error("Invalid Plaid signing key");
    }
    const expires = Math.min(now + fiveMinutes, key.expired_at ?? Infinity);
    if (!(expires > now)) throw new Error("Expired Plaid signing key");
    const publicKey = createPublicKey({ key: { ...key }, format: "jwk" });
    for (const [id, entry] of this.cache) if (entry.expires <= now) this.cache.delete(id);
    this.cache.set(kid, { publicKey, expires });
    return publicKey;
  }
}

export function verifyPlaidWebhookSecret(expected: string | undefined, provided: string | null) {
  if (!expected?.trim() || !provided) return false;
  return timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(provided).digest());
}
