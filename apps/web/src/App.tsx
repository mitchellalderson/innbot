import { useEffect } from "react";
import { useApp } from "./store/app";
import { setDrawer, useUI } from "./store/ui";
import { PANEL_MIN, PHONE_MAX, useWidth } from "./lib/useWidth";
import { api } from "./lib/api";
import { MenuButton, Sidebar } from "./components/Sidebar";
import { ConversationScreen } from "./screens/ConversationScreen";
import { RightPanel } from "./components/RightPanel";
import { TasksPage } from "./screens/TasksPage";
import { RoutinesPage } from "./screens/RoutinesPage";
import { ConnectorsPage } from "./screens/ConnectorsPage";
import { ActivityPage } from "./screens/ActivityPage";
import { PeoplePage } from "./screens/PeoplePage";
import { MemoryPage } from "./screens/MemoryPage";
import { DocsPage } from "./screens/DocsPage";
import { McpServersPage } from "./screens/McpServersPage";
import { SkillsPage } from "./screens/SkillsPage";
import { SettingsWindow } from "./components/SettingsWindow";
import { AgentSheet } from "./components/AgentSheet";
import { RoutineEditor } from "./components/RoutineEditor";
import { SignInCard } from "./components/SignInCard";
import { Toasts } from "./components/Toasts";
import { Button, Spinner, scrimProps } from "./components/ui";

export function App() {
  const boot = useApp((s) => s.boot);
  const bootFailing = useApp((s) => s.bootFailing);
  const mismatch = useApp((s) => s.versionMismatch);
  const route = useUI((s) => s.route);
  const panelOpen = useUI((s) => s.panelOpen);
  const panel = useUI((s) => s.panel);
  const infoOverlay = useUI((s) => s.infoOverlay);
  const width = useWidth();
  const drawer = useUI((s) => s.drawer);
  const narrow = width < PHONE_MAX;
  const roomForPanel = width >= PANEL_MIN;

  // The drawer only exists on phone widths; Esc closes it.
  useEffect(() => {
    if (!narrow && drawer) setDrawer(false);
  }, [narrow, drawer]);
  useEffect(() => {
    if (!drawer) return;
    const on = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [drawer]);

  // Shortcuts (§14): ⌘N new topic · ⌘, settings · ⌘⌥I side panel
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key === ",") {
        e.preventDefault();
        useUI.setState({ settingsOpen: true });
      } else if (e.key.toLowerCase() === "i" && e.altKey) {
        e.preventDefault();
        useUI.setState((s) => ({ panelOpen: !s.panelOpen }));
      } else if (e.key.toLowerCase() === "n" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        const r = useUI.getState().route;
        const id = (r.page === "channel" && r.id) || useApp.getState().boot?.homeChannelId;
        if (id) void api.newTopic({ params: { id } });
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  if (!boot) {
    return bootFailing ? (
      <div className="flex h-full items-center justify-center gap-2 text-muted">
        <Spinner /> Can't reach the innbot server. Retrying…
      </div>
    ) : (
      <div className="flex h-full items-center justify-center gap-2 text-muted">
        <Spinner /> Starting innbot…
      </div>
    );
  }

  const showPanel = route.page === "channel" && panelOpen;

  return (
    <div className="flex h-full flex-col">
      {mismatch && (
        <div role="status" className="flex shrink-0 items-center justify-center gap-3 border-b border-subtle bg-surface-1 px-4 py-1.5 text-sm text-muted">
          The server was updated to {mismatch}. Restart to load the new app.
          <Button size="sm" variant="secondary" onClick={() => location.reload()}>
            Restart
          </Button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1">
        {!narrow && <Sidebar />}
        {narrow && drawer && (
          <div className="fixed inset-0 z-sheet flex bg-overlay fade-in" {...scrimProps(() => setDrawer(false))}>
            <div role="dialog" aria-modal aria-label="Menu" className="drawer-in h-full w-[min(304px,85vw)]">
              <Sidebar phone onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        )}
        <main className="flex min-w-0 flex-1 flex-col pt-safe px-safe">
          {narrow && route.page !== "channel" && (
            <div className="flex h-12 shrink-0 items-center gap-1 border-b border-subtle px-1">
              <MenuButton />
              <span className="font-display text-md">innbot</span>
              {boot.waitingTotal > 0 && (
                <span className="ml-auto mr-3 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-waiting px-1 text-xs text-waiting-text" aria-label={`${boot.waitingTotal} waiting on you`}>
                  {boot.waitingTotal}
                </span>
              )}
            </div>
          )}
          <div className="min-h-0 flex-1">
            {route.page === "channel" && <ConversationScreen channelId={route.id ?? boot.homeChannelId} />}
            {route.page === "tasks" && <TasksPage />}
            {route.page === "routines" && <RoutinesPage />}
            {route.page === "connectors" && <ConnectorsPage id={route.id} />}
            {route.page === "activity" && <ActivityPage />}
            {route.page === "people" && <PeoplePage />}
            {route.page === "memory" && <MemoryPage />}
            {route.page === "docs" && <DocsPage id={route.id} />}
            {route.page === "mcp" && <McpServersPage />}
            {route.page === "skills" && <SkillsPage id={route.id} />}
          </div>
        </main>
        {showPanel && roomForPanel && <RightPanel channelId={(route.page === "channel" && route.id) || boot.homeChannelId} />}
        {route.page === "channel" && !roomForPanel && (panel?.kind !== "info" || infoOverlay) && panel && (
          <div
            className="fixed inset-0 z-sheet flex justify-end bg-overlay fade-in"
            {...scrimProps(() => useUI.setState({ panel: { kind: "info" }, infoOverlay: false }))}
          >
            <RightPanel channelId={(route.page === "channel" && route.id) || boot.homeChannelId} overlay full={narrow} />
          </div>
        )}
      </div>
      <SignInCard />
      <Toasts />
      <SettingsWindow />
      <AgentSheet />
      <RoutineEditor />
    </div>
  );
}
