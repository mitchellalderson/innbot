// Library: MCP servers and skills (§3.5, §13), plus the public OAuth callback for MCP sign-in.
import { Hono } from "hono";
import { mcpCallback } from "inngest/experimental";
import { McpServerBody, McpTestBody, SkillBody, routes } from "@innbot/shared";
import { answerConnectionOffer, getConnectionOffer } from "../services/connectionOffers";
import {
  addServer,
  deleteImpact,
  getServerRow,
  listServers,
  oauthStore,
  removeServer,
  retestServer,
  signOut,
  startSignIn,
  testServer,
  updateServer,
} from "../services/mcp";
import {
  acceptOffer,
  createSkill,
  deleteSkill,
  dismissOffer,
  getOffer,
  getSkillRow,
  listSkills,
  setSkillStatus,
  skillDeleteImpact,
  toSkill,
  updateSkill,
} from "../services/skills";
import { newId } from "../lib/ids";
import { body, notFound } from "./http";

export const libraryApi = new Hono()
  // ---- MCP servers ----
  .get("/mcp-servers", async (c) => c.json(await listServers()))
  .post("/mcp-servers/test", async (c) => {
    const b = await body(c, McpTestBody);
    return c.json(await testServer({ id: newId("mcptest"), url: b.url, auth: b.auth, name: b.name }));
  })
  .post("/mcp-servers", async (c) => c.json(await addServer(await body(c, McpServerBody))))
  .patch("/mcp-servers/:id", async (c) => c.json(await updateServer(c.req.param("id"), await body(c, McpServerBody.partial()))))
  .post("/mcp-servers/:id/test", async (c) => c.json(await retestServer(c.req.param("id"))))
  .post("/mcp-servers/:id/sign-in", async (c) => c.json(await startSignIn(c.req.param("id"))))
  .post("/mcp-servers/:id/sign-out", async (c) => c.json(await signOut(c.req.param("id"))))
  .get("/mcp-servers/:id/delete-impact", async (c) => {
    if (!(await getServerRow(c.req.param("id")))) throw notFound("MCP server");
    return c.json(await deleteImpact(c.req.param("id")));
  })
  .delete("/mcp-servers/:id", async (c) => c.json({ ok: await removeServer(c.req.param("id")) }))

  // ---- Skills ----
  .get("/skills", async (c) => c.json(await listSkills()))
  .get("/skills/:id", async (c) => {
    const row = await getSkillRow(c.req.param("id"));
    if (!row) throw notFound("Skill");
    return c.json(toSkill(row));
  })
  .post("/skills", async (c) => {
    const b = await body(c, SkillBody);
    return c.json(await createSkill({ markdown: b.markdown, files: b.files, source: "user" }));
  })
  .put("/skills/:id", async (c) => c.json(await updateSkill(c.req.param("id"), await body(c, SkillBody))))
  .post("/skills/:id/publish", async (c) => c.json(await setSkillStatus(c.req.param("id"), "published")))
  .post("/skills/:id/unpublish", async (c) => c.json(await setSkillStatus(c.req.param("id"), "draft")))
  .get("/skills/:id/delete-impact", async (c) => c.json(await skillDeleteImpact(c.req.param("id"))))
  .delete("/skills/:id", async (c) => c.json({ ok: await deleteSkill(c.req.param("id")) }))
  .get("/skill-offers/:runId", async (c) => c.json(await getOffer(c.req.param("runId"))))
  .post("/skill-offers/:runId/accept", async (c) => c.json(await acceptOffer(c.req.param("runId"))))
  .post("/skill-offers/:runId/dismiss", async (c) => c.json(await dismissOffer(c.req.param("runId"))))
  .get("/connection-offers/:id", async (c) => c.json(await getConnectionOffer(c.req.param("id"))))
  .post("/connection-offers/:id", async (c) => {
    const b = await body(c, routes.answerConnectionOffer.body);
    return c.json(await answerConnectionOffer(c.req.param("id"), b.choice));
  });

/** Public: finishes a per-user OAuth sign-in (the SDK ties it to the browser that opened the link). */
const callback = mcpCallback({ store: oauthStore });
export const mcpCallbackApi = new Hono().get("/mcp/callback", (c) => callback(c.req.raw));
