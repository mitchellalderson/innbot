import { describe, expect, it } from "vitest";
import { redact } from "../src/lib/crypto";

describe("secret redaction", () => {
  it("catches a value inside serialized JSON", () => {
    const pem = '-----BEGIN KEY-----\nabc"def\n-----END KEY-----';
    const out = redact(JSON.stringify({ key: pem, ok: "x" }), [{ name: "SA", value: pem }]);
    expect(out).not.toContain("abc");
    expect(JSON.parse(out).key).toBe("[secret SA]");
  });

  it("catches the parts of a key a service echoes back, and leaves markdown alone", () => {
    const key = "ck_Zq81mWpL7vRt3pNe";
    const out = redact("Invalid API key: ck_**3pNe. It ends in 3pNe and starts ck_Zq81m… **Next step:** retry", [{ name: "K", value: key }]);
    expect(out).not.toContain("3pNe");
    expect(out).toContain("[masked key]");
    expect(out).toContain("**Next step:**");
  });
});
