// Picks the transport (server or mock), loads bootstrap and keeps the stream connected.
import { setTransport, serverTransport, getTransport } from "./api";
import { applyEvent, loadBootstrap, refreshAll, useApp } from "../store/app";

let mock: import("../mock/server").MockServer | null = null;
export const getMock = () => mock;

async function useMock() {
  const { MockServer, mockTransport } = await import("../mock/server");
  mock = new MockServer();
  (window as unknown as { __innbotMock: unknown }).__innbotMock = mock;
  setTransport(mockTransport(mock));
  useApp.setState({ transportKind: "mock" });
}

export async function boot() {
  const forced = import.meta.env.VITE_MOCK === "1" || new URLSearchParams(location.search).has("mock");
  if (forced) {
    await useMock();
  } else {
    setTransport(serverTransport());
    // The server may be starting or restarting. Keep trying; demo data is only ever a choice the
    // user makes (?mock=1, or the button on the waiting screen), never a silent fallback.
    for (let attempt = 0; !useApp.getState().boot; attempt++) {
      try {
        await loadBootstrap();
      } catch {
        if (attempt >= 2) useApp.setState({ bootFailing: true });
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 5000)));
      }
    }
    useApp.setState({ bootFailing: false });
  }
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
