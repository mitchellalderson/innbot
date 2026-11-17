import { beforeAll, describe, expect, it } from "vitest";
import { initDb } from "../src/db/client";
import { applySectionEdit, createDoc, docHistory, saveDoc } from "../src/services/docs";

beforeAll(async () => {
  await initDb({ url: "memory://" });
});

const BODY = "Intro.\n\n## Audience\n\n_Who._\n\n## Messaging\n\n_TBD._\n";

describe("living docs", () => {
  it("replaces one section and appends another, recording a version each", async () => {
    const doc = (await createDoc({ slug: "brief", title: "Brief", body: BODY, ownerAgentId: null, author: "seed", note: "Skeleton" }))!;

    const replaced = applySectionEdit(doc.body, { section: "messaging", content: "## Messaging\n\nShip faster. [src](https://x.test)" });
    expect(replaced).toMatchObject({ ok: true, mode: "replaced", section: "Messaging" });
    if (!replaced.ok) return;
    expect(replaced.body).toBe("Intro.\n\n## Audience\n\n_Who._\n\n## Messaging\n\nShip faster. [src](https://x.test)\n");
    await saveDoc({ docId: doc.id, body: replaced.body, author: "strategist", note: "Draft messaging", section: replaced.section, unverified: true, runId: "run_1" });

    const appended = applySectionEdit(replaced.body, { section: "Proof", content: "- Quote" });
    expect(appended).toMatchObject({ ok: true, mode: "appended" });
    if (!appended.ok) return;
    expect(appended.body.endsWith("## Messaging\n\nShip faster. [src](https://x.test)\n\n## Proof\n\n- Quote\n")).toBe(true);
    const { doc: after } = await saveDoc({ docId: doc.id, body: appended.body, author: "user", note: "Add proof", section: "Proof" });

    expect(after).toMatchObject({ version: 3, updatedBy: "user", tainted: false, body: appended.body });
    const history = await docHistory(doc.id);
    expect(history.map((v) => [v.version, v.author, v.note, v.unverified])).toEqual([
      [3, "user", "Add proof", false],
      [2, "strategist", "Draft messaging", true],
      [1, "seed", "Skeleton", false],
    ]);
    expect(applySectionEdit(BODY, { content: "no heading" }).ok).toBe(false);
  });
});
