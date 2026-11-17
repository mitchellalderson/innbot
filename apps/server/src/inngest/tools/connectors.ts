// connector_call, connector_draft, connector_test (spec §3).
import { step } from "inngest";
import { z } from "zod";
import { truncate } from "../../lib/ids";
import { createPost } from "../../services/channels";
import { driverKind, getPackageRow, getVersion, runConnectorTool, saveDraft } from "../../services/connectors";
import type { ConnectorCatalogEntry } from "../context";
import { taint, toolError, type ToolRunCtx, type ToolSpec } from "./wrap";

const CallInput = z.object({
  package: z.string().describe("Connector name"),
  tool: z.string(),
  input: z.record(z.string(), z.unknown()).default({}),
  account: z.string().optional().describe("Connection label. Reads use the default; writes must name it."),
});
type Call = z.infer<typeof CallInput>;

const resolveActive = async (input: Call, allowed: string[]) => {
  const pkg = await getPackageRow(input.package);
  if (!pkg || pkg.status === "removed") return { error: `No connector named ${input.package}.` } as const;
  if (!allowed.includes(pkg.id) && !allowed.includes(pkg.name)) return { error: `You don't have ${pkg.name} in your tools. Ask the user to add it.` } as const;
  if (!pkg.activeHash) return { error: `${pkg.name} isn't active yet. The user must activate it.` } as const;
  const v = await getVersion(pkg.id, pkg.activeHash);
  const decl = v?.manifest.tools.find((t) => t.name === input.tool);
  if (!v || !decl) return { error: `${pkg.name} has no tool ${input.tool}.` } as const;
  return { error: null, pkg, v, decl } as const;
};

/** Lists each connector, its tools and their inputs, so the model knows what it can call. */
const catalogText = (catalog: ConnectorCatalogEntry[]) =>
  catalog
    .map(
      (c) =>
        `- ${c.name} (${c.title}): ${c.description}\n` +
        c.tools.map((t) => `  - ${t.name} [${t.effect}]: ${t.description} Input schema: ${JSON.stringify(t.input)}`).join("\n"),
    )
    .join("\n");

export const connectorCall = (allowedPackages: string[], catalog: ConnectorCatalogEntry[] = [], readOnly = false): ToolSpec<Call> => ({
  name: "connector_call",
  description:
    "Call a tool of an active connector (a Lua package run in a sandbox). Prefer these over web_read for the services they cover. " +
    (readOnly ? "You may only call read tools. " : "Reads run straight away; writes follow your approval rules. ") +
    "Credentials are attached by the host; you never see them. Pass `package`, `tool` and `input`.\n\nYour connectors:\n" +
    (catalog.length ? catalogText(catalog) : "(none active)"),
  input: CallInput,
  effect: async (input) => {
    const r = await resolveActive(input, allowedPackages);
    return r.error === null ? r.decl.effect : "read";
  },
  summary: (i) => `${i.package}.${i.tool} ${truncate(JSON.stringify(i.input), 60)}`,
  untrusted: (i) => `connector ${i.package}.${i.tool}`,
  gate: async (input) => {
    const r = await resolveActive(input, allowedPackages);
    if (r.error !== null) return {};
    return { host: r.v.manifest.hosts[0] ?? null, account: input.account ?? (r.decl.effect === "read" ? null : "default"), movesMoney: r.decl.movesMoney };
  },
  // With Inngest Sandboxes, the driver's own steps (create, setup, the call with its HTTP shim) are
  // the durable record, so the body runs at the group level. The WASM driver stays in one step.
  durableExecute: () => driverKind() === "inngest-sandbox",
  execute: async (input, c, durable) => {
    const r = await resolveActive(input, allowedPackages);
    if (r.error !== null) throw new Error(r.error);
    if (readOnly && r.decl.effect !== "read") throw new Error("You can only call read tools in this task.");
    if (r.decl.effect !== "read" && !input.account && r.pkg.accounts.length > 1) throw new Error("Writes must name the account.");
    if (r.decl.untrusted) await taint(c);
    const res = await runConnectorTool({
      packageId: r.pkg.id,
      hash: r.pkg.activeHash!,
      tool: input.tool,
      input: input.input,
      account: input.account,
      mode: "call",
      ...(durable ? { sandbox: { step: durable.step } } : {}),
    });
    if (!res.ok) {
      const msg = res.error ?? "The connector failed.";
      // Built-in connectors are active from the start; the first call may find no key yet.
      if (/is not set|Set [A-Z0-9_]+ and/.test(msg)) {
        return toolError(`${msg} Ask the user for it with request_secret (they paste it into a private card; you never see it), then try again.`);
      }
      // A stored key the service rejects: the user replaces it in a card, not in settings.
      const creds = r.v.manifest.credentials.map((x) => x.name);
      if (creds.length && /invalid (api )?key|invalid token|unauthori[sz]ed|\b401\b|expired (key|token)|revoked/i.test(msg)) {
        const which = creds.length === 1 ? creds[0] : `the right one of ${creds.join(", ")}`;
        return toolError(`${msg} The stored key looks wrong. Ask the user for a new ${which} with request_secret and replace: true (a private card), then try again.`);
      }
      throw new Error(msg);
    }
    // A sign-in link becomes a card the user can click, posted once even when steps replay.
    const out = res.output;
    if (!signInOf(out, r.v.manifest.hosts)) return out;
    const post = () => postSignInCard(out as Record<string, unknown>, r.v.manifest, c);
    return durable ? durable.step.run("sign-in-card", post) : post();
  },
});

type SignIn = { url: string; label: string; expiresAt: string | null };

/** Registrable-ish domain: the last two labels (connect.composio.dev → composio.dev). */
const baseDomain = (host: string) => host.toLowerCase().split(".").slice(-2).join(".");

/**
 * A connector's `sign_in: { url, label?, expires_at? }` output, if it's safe to show as a card:
 * https, and on the same domain as one of the connector's declared hosts, so an agent-written
 * connector can't put a lookalike sign-in page in front of the user.
 */
export const signInOf = (output: unknown, hosts: string[]): SignIn | null => {
  const s = (output as { sign_in?: unknown } | null)?.sign_in as { url?: unknown; label?: unknown; expires_at?: unknown } | undefined;
  if (!s || typeof s.url !== "string") return null;
  let u: URL;
  try {
    u = new URL(s.url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  const allowed = hosts.map((h) => baseDomain(h.split("/")[0]!.split(":")[0]!));
  if (!allowed.includes(baseDomain(u.hostname))) return null;
  const exp = typeof s.expires_at === "string" && !Number.isNaN(Date.parse(s.expires_at)) ? new Date(s.expires_at).toISOString() : null;
  return { url: u.toString(), label: typeof s.label === "string" && s.label.trim() ? s.label.trim().slice(0, 60) : "your account", expiresAt: exp };
};

const postSignInCard = async (out: Record<string, unknown>, manifest: { title: string; hosts: string[] }, c: ToolRunCtx) => {
  const link = signInOf(out, manifest.hosts)!;
  await createPost({
    channelId: c.run.channel.id,
    kind: "system",
    text: `Sign in to ${link.label}`,
    runId: c.runId,
    attachments: [{ type: "sign_in_link", url: link.url, label: link.label, connector: manifest.title, expiresAt: link.expiresAt }],
  });
  // The model doesn't need the URL: the user has a card. Keep the rest of the output as it was.
  const { sign_in: _, ...rest } = out;
  return { ...rest, sign_in: { shown_to_user: true, app: link.label, expires_at: link.expiresAt }, note: `The user has a "Sign in to ${link.label}" card with the link. Don't repeat the link; tell them to use the card.` };
};

export const connectorDraft: ToolSpec<{ manifest: Record<string, unknown>; files: Record<string, string> }> = {
  name: "connector_draft",
  description:
    "Save a draft connector: a manifest (name, hosts, credentials and how they attach, rate limit, limits, tools with effect/untrusted/idempotent/movesMoney/input schema) and Lua files at tools/<tool>.lua. A draft does nothing until the user activates it. Never put credentials in source. A tool that gives the user a link to sign in or authorise should return sign_in = { url, label, expires_at }: the user gets a card with a button (only for links on the connector's own domain).",
  input: z.object({ manifest: z.record(z.string(), z.unknown()), files: z.record(z.string(), z.string()) }),
  effect: "read",
  summary: (i) => `Draft connector ${String(i.manifest.name ?? "")}`,
  run: async (input, c) => {
    if (c.run.data.parent) return toolError("Sub-agents can't build connectors.");
    const { validation, packageId } = await saveDraft("new", input.manifest, input.files, c.run.agent.id);
    if (!validation.ok || !packageId) return { ok: false, errors: validation.errors };
    await createPost({
      channelId: c.run.channel.id,
      kind: "system",
      text: `Draft connector saved: ${validation.manifest?.title ?? ""}`,
      attachments: [{ type: "connector_card", packageId, versionHash: validation.hash! }],
      runId: c.runId,
    });
    return { ok: true, packageId, hash: validation.hash, next: "Test a tool with connector_test, then ask the user to activate it." };
  },
};

const TestInput = z.object({ package: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()).default({}) });

export const connectorTest: ToolSpec<z.infer<typeof TestInput>> = {
  name: "connector_test",
  description:
    "Run one tool of a draft connector. The first real call is recorded; the same call later replays offline. Tests carry the tool's effect; money-moving tools can't be tested.",
  input: TestInput,
  effect: "read",
  summary: (i) => `Test ${i.package}.${i.tool}`,
  untrusted: (i) => `connector test ${i.package}.${i.tool}`,
  group: true,
  run: async (input, c) => {
    if (c.run.data.parent) return toolError("Sub-agents can't test connectors.");
    const pkg = await getPackageRow(input.package);
    const hash = pkg?.draftHash ?? pkg?.activeHash;
    const v = pkg && hash ? await getVersion(pkg.id, hash) : null;
    const decl = v?.manifest.tools.find((t) => t.name === input.tool);
    if (!pkg || !v || !decl) return toolError(`No draft tool ${input.package}.${input.tool}.`);
    if (decl.movesMoney) return toolError("Money-moving tools can't be tested.");
    const args = { packageId: pkg.id, hash: hash!, tool: input.tool, input: input.input, mode: "test" as const, by: c.run.agent.name };
    // In a sandbox (always on Cloud) the driver's own steps are the durable record, as for calls.
    const res =
      driverKind() === "inngest-sandbox"
        ? await (async () => {
            if (decl.untrusted) await step.run("connector-test-taint", () => taint(c));
            return runConnectorTool({ ...args, sandbox: { step } });
          })()
        : await step.run("connector-test", async () => {
            if (decl.untrusted) await taint(c);
            return runConnectorTool(args);
          });
    return { ok: res.ok, output: res.output, error: res.error, replayed: res.replayed, driver: res.driver, logs: res.logs.slice(-20) };
  },
};
