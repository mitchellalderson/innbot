// View state only (never server data): route, right panel, dialogs, theme.
import { create } from "zustand";

export type Route =
  | { page: "channel"; id: string | null }
  | { page: "tasks" }
  | { page: "routines" }
  | { page: "connectors"; id: string | null }
  | { page: "activity" }
  | { page: "memory" }
  | { page: "docs"; id: string | null }
  | { page: "mcp" }
  | { page: "skills"; id: string | null }
  | { page: "people" };

export type Panel =
  | { kind: "info" } // side panel for the current conversation (agent or channel)
  | { kind: "run"; runId: string }
  | { kind: "conversation"; conversationId: string }
  | { kind: "file"; fileId: string; name?: string } // preview of a file sent in chat
  | null;

export type Theme = "system" | "light" | "dark";

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  switch (parts[0]) {
    case "c":
      return { page: "channel", id: parts[1] ?? null };
    case "tasks":
      return { page: "tasks" };
    case "routines":
      return { page: "routines" };
    case "connectors":
      return { page: "connectors", id: parts[1] ?? null };
    case "activity":
      return { page: "activity" };
    case "memory":
      return { page: "memory" };
    case "docs":
      return { page: "docs", id: parts[1] ?? null };
    case "mcp":
      return { page: "mcp" };
    case "skills":
      return { page: "skills", id: parts[1] ?? null };
    case "people":
      return { page: "people" };
    default:
      return { page: "channel", id: null };
  }
}

export function routeHref(r: Route): string {
  switch (r.page) {
    case "channel":
      return r.id ? `#/c/${encodeURIComponent(r.id)}` : "#/";
    case "connectors":
      return r.id ? `#/connectors/${encodeURIComponent(r.id)}` : "#/connectors";
    case "docs":
      return r.id ? `#/docs/${encodeURIComponent(r.id)}` : "#/docs";
    case "skills":
      return r.id ? `#/skills/${encodeURIComponent(r.id)}` : "#/skills";
    default:
      return `#/${r.page}`;
  }
}

function readTheme(): Theme {
  try {
    const t = localStorage.getItem("innbot.theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

type UI = {
  route: Route;
  panel: Panel;
  panelOpen: boolean;
  /** Narrow windows: the info panel shows as an overlay only when asked for. */
  infoOverlay: boolean;
  /** Phones: the sidebar as an off-canvas drawer. Closes on every navigation. */
  drawer: boolean;
  settingsOpen: boolean;
  settingsQuery: string;
  agentSheet: { mode: "create" } | { mode: "edit"; agentId: string } | null;
  routineEditor: { routineId: string | null; agentId?: string; channelId?: string } | null;
  theme: Theme;
  /** Scroll positions per channel, kept for the session only. */
  scroll: Record<string, number>;
};

export const useUI = create<UI>(() => ({
  route: parseHash(location.hash),
  panel: { kind: "info" },
  panelOpen: true,
  infoOverlay: false,
  drawer: false,
  settingsOpen: false,
  settingsQuery: "",
  agentSheet: null,
  routineEditor: null,
  theme: readTheme(),
  scroll: {},
}));

window.addEventListener("hashchange", () => useUI.setState({ route: parseHash(location.hash), drawer: false }));

export function setDrawer(open: boolean) {
  useUI.setState({ drawer: open });
}

export function go(r: Route) {
  location.hash = routeHref(r);
}
export function openChannel(id: string) {
  go({ page: "channel", id });
}
export function openPanel(p: Panel) {
  useUI.setState({ panel: p, panelOpen: true });
}

export function setTheme(t: Theme) {
  try {
    if (t === "system") localStorage.removeItem("innbot.theme");
    else localStorage.setItem("innbot.theme", t);
  } catch {
    /* storage may be unavailable */
  }
  useUI.setState({ theme: t });
  applyTheme(t);
}

export function applyTheme(t: Theme) {
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
}
