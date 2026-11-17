// A connector's sign_in link only becomes a card when it's https on the connector's own domain.
import { describe, expect, it, vi } from "vitest";
import { signInOf } from "../src/inngest/tools/connectors";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

const hosts = ["backend.composio.dev/api/v3.1"];
const out = (url: string) => ({ sign_in: { url, label: "Gmail", expires_at: "2026-11-17T16:55:00Z" } });

describe("sign-in links", () => {
  it("accepts https on the connector's domain", () => {
    expect(signInOf(out("https://connect.composio.dev/link/lk_abc"), hosts)).toEqual({ url: "https://connect.composio.dev/link/lk_abc", label: "Gmail", expiresAt: "2026-11-17T16:55:00.000Z" });
  });
  it("refuses other domains, lookalikes, plain http and embedded credentials", () => {
    for (const u of ["https://evil.example/login", "https://composio.dev.evil.example/x", "http://connect.composio.dev/x", "https://a:b@connect.composio.dev/x", "javascript:alert(1)"]) {
      expect(signInOf(out(u), hosts), u).toBeNull();
    }
    expect(signInOf({ link: "https://connect.composio.dev/x" }, hosts)).toBeNull();
  });
});
