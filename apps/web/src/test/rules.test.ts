import { describe, expect, it } from "vitest";
import { approvalKey, scrollDecision } from "../lib/rules";
import { inline, parseBlocks, splitRow } from "../components/Markdown";

describe("approval keys (§10.1)", () => {
  it("approves only with ⌘⏎ or Ctrl+⏎, denies with Esc", () => {
    expect(approvalKey({ key: "Enter" })).toBeNull();
    expect(approvalKey({ key: "Enter", metaKey: true })).toBe("approve");
    expect(approvalKey({ key: "Enter", ctrlKey: true })).toBe("approve");
    expect(approvalKey({ key: "Escape" })).toBe("deny");
  });
});

describe("scrolling (§8.4)", () => {
  it("follows the bottom while pinned", () => {
    expect(scrollDecision({ pinned: true, bottom: 900, streamingTop: null, anchor: null })).toEqual({ scrollTop: 900, pinned: true });
    // A short reply that still fits keeps following.
    expect(scrollDecision({ pinned: true, bottom: 900, streamingTop: 1200, anchor: null })).toEqual({ scrollTop: 900, pinned: true });
  });

  it("anchors a growing reply's top once it outgrows the view, then stops following", () => {
    expect(scrollDecision({ pinned: true, bottom: 1500, streamingTop: 1200, anchor: null })).toEqual({ scrollTop: 1184, pinned: false });
  });

  it("never moves a reader who scrolled up", () => {
    expect(scrollDecision({ pinned: false, bottom: 5000, streamingTop: null, anchor: null }).scrollTop).toBeNull();
    // Content above grew by 300px: the anchored item stays at the same offset.
    expect(scrollDecision({ pinned: false, bottom: 5000, streamingTop: null, anchor: { top: 1300, delta: 40 } }).scrollTop).toBe(1260);
  });
});

describe("markdown", () => {
  it("terminates on nested bold and unclosed fences", () => {
    expect(inline("**a** then **b** and `c`").length).toBeGreaterThan(0);
    expect(parseBlocks("```json {\nx\n").length).toBeGreaterThan(0);
  });

  it("parses GFM tables, even straight after a paragraph", () => {
    const b = parseBlocks("Intro:\n| | A | B |\n|---|:-:|---|\n| **x** | `a|b` | c \\| d |\nafter");
    expect(b[0]).toEqual({ t: "p", text: "Intro:" });
    expect(b[1]).toEqual({ t: "table", head: ["", "A", "B"], align: [undefined, "center", undefined], rows: [["**x**", "`a|b`", "c | d"]] });
    expect(b[2]).toEqual({ t: "p", text: "after" });
    expect(splitRow("a | b")).toEqual(["a", "b"]);
  });
});
