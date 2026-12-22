import { describe, expect, it } from "vitest";
import { exaSearchBody, fromExa } from "../src/inngest/tools/builtins";

describe("web search via Exa", () => {
  it("asks for highlights focused on the query", () => {
    expect(exaSearchBody("durable agents", 6)).toEqual({
      query: "durable agents",
      type: "auto",
      numResults: 6,
      contents: { highlights: { query: "durable agents", maxCharacters: 1500 } },
    });
  });

  it("keeps highlights, date and author, and drops empty passages", () => {
    const out = fromExa({
      results: [
        { title: "A", url: "https://a.test", publishedDate: "2026-11-02T10:00:00.000Z", author: "Sam", highlights: [" Key fact. ", ""] },
        { title: null, url: "https://b.test" },
      ],
    });
    expect(out).toEqual([
      { title: "A", url: "https://a.test", published: "2026-11-02", author: "Sam", highlights: ["Key fact."] },
      { title: "https://b.test", url: "https://b.test", highlights: [] },
    ]);
  });

  it("caps each result's highlights when Exa sends more than asked", () => {
    const [r] = fromExa({ results: [{ url: "https://c.test", highlights: ["x".repeat(1000), "y".repeat(1000), "z"] }] });
    expect(r!.highlights).toHaveLength(2);
    expect(r!.highlights.join("").length).toBeLessThanOrEqual(1501);
  });
});
