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
    try {
      await loadBootstrap();
    } catch (e) {
      console.info("Server not reachable, using demo data", e);
      await useMock();
    }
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
