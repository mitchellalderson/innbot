// Mock mode: the two living docs and their history (server: apps/server/src/services/docs.ts).
import type { Doc, DocVersion } from "@innbot/shared";
import { ago, mkId } from "./seed";

const skeleton = (intro: string, sections: [string, string][]) =>
  `${intro}\n\n${sections.map(([h, body]) => `## ${h}\n\n${body}`).join("\n\n")}\n`;

const briefV1 = skeleton("Who we are for, the problem we solve and why we win. Strategist keeps it current from the team's evidence.", [
  ["Category", "*The market we compete in, in the buyer's words.*"],
  ["Audience", "*Who it is for, and who it is not for.*"],
  ["Problem", "*The pain that makes them look for something.*"],
  ["Our answer", "*What we do about it, and how it differs.*"],
  ["Proof", "*Evidence: customers, numbers, quotes, links.*"],
  ["Competitors", "*The alternatives they consider, and where each falls short.*"],
  ["Messaging", "*Headline, one-liner and the three points we lead with.*"],
]);
const briefV2 = briefV1.replace(
  "## Messaging\n\n*Headline, one-liner and the three points we lead with.*",
  "## Messaging\n\n**Headline:** Durable workflows without the infrastructure.\n\n**One-liner:** Write normal functions; we handle retries, state and scheduling.\n\n- Less infra than Temporal: no cluster to run ([HN thread](https://news.ycombinator.com/item?id=1))\n- Ships in an afternoon, not a quarter\n- Pricing you can predict (most negative mentions are confusion, not cost)",
);
const audienceV1 = skeleton("What we know about the people we serve, in their words. Analyst keeps it current from listening and research.", [
  ["Segments", "*The groups we serve and what sets each apart.*"],
  ["Pains in their words", "*Verbatim quotes, each with a link.*"],
  ["Jobs to be done", "*What they are trying to get done, and when.*"],
  ["Objections", "*Why they hesitate or say no.*"],
  ["Where they hang out", "*Communities, feeds and sites where they talk.*"],
  ["Open questions", "*What we don't know yet and how we could find out.*"],
]);

export function seedDocs(owners: { strategist: string; analyst: string }) {
  const docs: Doc[] = [
    { id: "doc_brief", slug: "positioning-brief", title: "Positioning brief", body: briefV2, ownerAgentId: owners.strategist, version: 2, updatedAt: ago(289), updatedBy: "strategist", tainted: true },
    { id: "doc_audience", slug: "audience-insights", title: "Audience insights", body: audienceV1, ownerAgentId: owners.analyst, version: 1, updatedAt: ago(60 * 24 * 6), updatedBy: "seed", tainted: false },
  ];
  const v = (docId: string, version: number, body: string, author: string, note: string, extra: Partial<DocVersion> = {}): DocVersion => ({
    id: mkId("dv"), docId, version, body, author, authorAgentId: null, note, section: null, unverified: false, runId: null, createdAt: ago(60 * 24 * 6), ...extra,
  });
  const versions: DocVersion[] = [
    v("doc_brief", 1, briefV1, "seed", "Section skeleton"),
    v("doc_brief", 2, briefV2, "strategist", "Lead with less infra; note pricing confusion", { authorAgentId: owners.strategist, section: "Messaging", unverified: true, runId: "run_strat_old", createdAt: ago(289) }),
    v("doc_audience", 1, audienceV1, "seed", "Section skeleton"),
  ];
  const brief = versions[1]!;
  return { docs, versions, briefCard: { docId: "doc_brief", slug: "positioning-brief", title: "Positioning brief", section: "Messaging", versionId: brief.id } };
}
