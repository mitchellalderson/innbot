import { describe, expect, it } from "vitest";
import { checkUrl, isPrivateAddress } from "../src/lib/egress";

describe("egress guard", () => {
  it("refuses private, loopback, link-local and mapped addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::ffff:127.0.0.1", "fd00::1", "fe80::1"]) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ["93.184.216.34", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(ip), ip).toBe(false);
  });
  it("checks literal hosts without DNS", async () => {
    await expect(checkUrl("http://[::ffff:127.0.0.1]/")).rejects.toThrow("Private");
    await expect(checkUrl("file:///etc/passwd")).rejects.toThrow("http");
    await expect(checkUrl("https://93.184.216.34/x")).resolves.toBeInstanceOf(URL);
  });
});
