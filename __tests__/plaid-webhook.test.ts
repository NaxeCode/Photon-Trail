import { POST } from "@/app/api/plaid/webhook/route";
import { syncPlaidItemById } from "@/lib/plaid-sync";

vi.mock("@/lib/plaid-sync", () => ({ syncPlaidItemById: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

function webhook(query: string) {
  return POST(new Request(`http://localhost/api/plaid/webhook${query}`, {
    method: "POST",
    body: JSON.stringify({ item_id: "fixture-item" }),
  }));
}

it.each<[string | undefined, string]>([
  [undefined, ""],
  ["", "?secret="],
  ["   ", "?secret=+++"],
  ["configured", ""],
  ["configured", "?secret=wrong"],
])("rejects unauthorized webhook requests before sync (case %#)", async (configured, query) => {
  vi.stubEnv("PLAID_WEBHOOK_SECRET", configured);
  const response = await webhook(query);
  expect([401, 503]).toContain(response.status);
  expect(syncPlaidItemById).not.toHaveBeenCalled();
});

it("syncs the requested item when the configured secret matches", async () => {
  vi.stubEnv("PLAID_WEBHOOK_SECRET", "configured");
  const response = await webhook("?secret=configured");
  expect(response.status).toBe(200);
  expect(syncPlaidItemById).toHaveBeenCalledWith("fixture-item");
});
