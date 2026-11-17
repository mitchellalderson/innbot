import { useEffect, useState } from "react";
import { Menu as MenuIcon } from "lucide-react";
import { useApp } from "./store/app";
import { useUI } from "./store/ui";
import { api } from "./lib/api";
import { Sidebar } from "./components/Sidebar";
import { ConversationScreen } from "./screens/ConversationScreen";
import { RightPanel } from "./components/RightPanel";
import { TasksPage } from "./screens/TasksPage";
import { RoutinesPage } from "./screens/RoutinesPage";
import { ConnectorsPage } from "./screens/ConnectorsPage";
import { ActivityPage } from "./screens/ActivityPage";
import { MemoryPage } from "./screens/MemoryPage";
import { DocsPage } from "./screens/DocsPage";
import { SettingsWindow } from "./components/SettingsWindow";
import { AgentSheet } from "./components/AgentSheet";
import { RoutineEditor } from "./components/RoutineEditor";
import { SignInCard } from "./components/SignInCard";
import { Toasts } from "./components/Toasts";
import { Button, IconButton, Spinner } from "./components/ui";

function useWidth() {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const on = () => setW(document.documentElement.clientWidth || window.innerWidth);
    window.addEventListener("resize", on);
    const ro = new ResizeObserver(on);
    ro.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", on);
      ro.disconnect();
    };
  }, []);
  return w;
}

export function App() {
  const boot = useApp((s) => s.boot);
  const bootFailing = useApp((s) => s.bootFailing);
  const mismatch = useApp((s) => s.versionMismatch);
  const route = useUI((s) => s.route);
  const panelOpen = useUI((s) => s.panelOpen);
  const panel = useUI((s) => s.panel);
  const infoOverlay = useUI((s) => s.infoOverlay);
  const width = useWidth();
  const [drawer, setDrawer] = useState(false);
  const narrow = width < 760;
  const roomForPanel = width >= 1180;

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
      <div className="flex h-full flex-col items-center justify-center gap-3 text-muted">
        <div className="flex items-center gap-2">
          <Spinner /> Can't reach the innbot server. Retrying…
        </div>
        <button
          type="button"
          className="text-sm text-subtle underline-offset-2 hover:text-text hover:underline"
          onClick={() => {
            const u = new URL(location.href);
            u.searchParams.set("mock", "1");
            location.href = u.toString();
          }}
        >
          Use demo data instead
        </button>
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
          <div className="fixed inset-0 z-sheet flex bg-overlay fade-in" onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}>
            <Sidebar onNavigate={() => setDrawer(false)} />
          </div>
        )}
        <main className="flex min-w-0 flex-1 flex-col">
          {narrow && (
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-subtle px-2">
              <IconButton label="Open sidebar" onClick={() => setDrawer(true)}>
                <MenuIcon size={16} strokeWidth={1.5} />
              </IconButton>
              <span className="font-display text-md">innbot</span>
              {boot.waitingTotal > 0 && (
                <span className="ml-auto inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full border border-waiting px-1 text-xs text-waiting-text" aria-label={`${boot.waitingTotal} waiting on you`}>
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
            {route.page === "memory" && <MemoryPage />}
            {route.page === "docs" && <DocsPage id={route.id} />}
          </div>
        </main>
        {showPanel && roomForPanel && <RightPanel channelId={(route.page === "channel" && route.id) || boot.homeChannelId} />}
        {route.page === "channel" && !roomForPanel && (panel?.kind !== "info" || infoOverlay) && panel && (
          <div className="fixed inset-0 z-sheet flex justify-end bg-overlay fade-in" onMouseDown={(e) => e.target === e.currentTarget && useUI.setState({ panel: { kind: "info" }, infoOverlay: false })}>
            <RightPanel channelId={(route.page === "channel" && route.id) || boot.homeChannelId} overlay />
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
