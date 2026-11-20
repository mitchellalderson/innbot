// "All connectors": new agents reach every active connector, including ones added later; an agent
// made by another agent reaches at most what its maker does. No network.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initDb } from "../src/db/client";
import { configAt, createAgent, getAgentRow } from "../src/services/agents";
import { seedConnectors } from "../src/services/connectors";
import { connectorIds, inheritReach } from "../src/services/toolReach";

vi.mock("../src/inngest/client", async (orig) => ({ ...(await orig<object>()), send: vi.fn(async () => {}) }));

beforeAll(async () => {
  await initDb({ url: "memory://" });
  await seedConnectors();
});

describe("tool reach", () => {
  it("gives a new agent every active connector", async () => {
    const a = await createAgent({ name: "Reach" });
    const row = (await getAgentRow(a.id))!;
    const cfg = (await configAt(row.id, row.configVersion))!;
    expect(cfg.toolScope.allConnectors).toBe(true);
    const ids = await connectorIds(cfg.toolScope);
    expect(ids.length).toBeGreaterThan(5);
  });

  it("uses the list when the scope isn't 'all', and never widens a made agent", async () => {
    const scope = { builtins: [], packages: ["pkg_x"], mcpServers: [], skills: null, allConnectors: false };
    expect(await connectorIds(scope)).toEqual(["pkg_x"]);
    expect(inheritReach(scope)).toMatchObject({ allConnectors: false, packages: ["pkg_x"] });
    expect(inheritReach({ ...scope, allConnectors: true })).toMatchObject({ allConnectors: true, packages: [] });
  });
});
