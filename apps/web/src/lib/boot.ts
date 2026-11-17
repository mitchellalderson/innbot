// Connects to the server (local Dev Server or Inngest Cloud), loads bootstrap and keeps the stream
// connected. There is no demo-data mode in the app; the in-browser mock exists only for tests.
import { api, setTransport, serverTransport, getTransport } from "./api";
import { applyEvent, loadBootstrap, refreshAll, useApp } from "../store/app";

/** Always null in the app: the mock server is only used by tests, which set their own transport. */
export const getMock = (): import("../mock/server").MockServer | null => null;

export async function boot() {
  setTransport(serverTransport());
  // The server may be starting or restarting: keep trying until it answers.
  for (let attempt = 0; !useApp.getState().boot; attempt++) {
    try {
      await loadBootstrap();
    } catch {
      if (attempt >= 2) useApp.setState({ bootFailing: true });
      await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 5000)));
    }
  }
  useApp.setState({ bootFailing: false });
  if (!useApp.getState().boot) await loadBootstrap();
  connect();
  keepPresence();
}

const PRESENCE_EVERY_MS = 5 * 60_000;

/**
 * Tells the server the person is here: on open, when the window becomes visible again, and every few
 * minutes while visible. The server uses it for the day's "While you were away" brief.
 */
function keepPresence() {
  const ping = () => {
    if (document.visibilityState === "visible") void api.presence().catch(() => undefined);
  };
  ping();
  document.addEventListener("visibilitychange", ping);
  setInterval(ping, PRESENCE_EVERY_MS);
}

function connect() {
  getTransport().subscribe({
    onEvent: applyEvent,
    onOpen: (reconnect) => {
      useApp.setState({ conn: "online" });
      if (reconnect) void refreshAll().catch(() => useApp.setState({ conn: "offline" }));
    },
    onDown: () => useApp.setState({ conn: "offline" }),
  });
}
