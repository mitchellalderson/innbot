import { describe, expect, it } from "vitest";
import { placeTooltip } from "../components/ui";

const vp = { width: 800, height: 600 };
const box = { width: 100, height: 24 };
const at = (left: number, top: number) => ({ left, top, right: left + 32, bottom: top + 32, width: 32, height: 32 });

describe("tooltip placement", () => {
  it("flips below when there is no room above (header buttons)", () => {
    const p = placeTooltip("top", at(400, 8), box, vp);
    expect(p.top).toBe(8 + 32 + 6);
  });
  it("stays above when there is room", () => {
    expect(placeTooltip("top", at(400, 300), box, vp).top).toBe(300 - 6 - 24);
  });
  it("is kept inside the right edge", () => {
    const p = placeTooltip("bottom", at(780, 300), box, vp);
    expect(p.left + box.width).toBeLessThanOrEqual(vp.width - 8);
  });
});
