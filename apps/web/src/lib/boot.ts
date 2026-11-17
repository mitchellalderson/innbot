// Connects to the server (local Dev Server or Inngest Cloud), loads bootstrap and keeps the stream
// connected. There is no demo-data mode in the app; the in-browser mock exists only for tests.
import { setTransport, serverTransport, getTransport } from "./api";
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
