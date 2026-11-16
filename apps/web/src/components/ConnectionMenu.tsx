import { Bell, FlaskConical, KeyRound, LogIn, Moon, Repeat, ShieldCheck, Sun, SunMoon, Unplug, Users, WifiOff } from "lucide-react";
import { useApp } from "../store/app";
import { getMock } from "../lib/boot";
import { openChannel, setTheme, useUI } from "../store/ui";
import { Dot, Menu, cx } from "./ui";

/** Connection state in the sidebar footer. Opens the server switcher (and demo triggers in mock mode). */
export function ConnectionMenu() {
  const conn = useApp((s) => s.conn);
  const kind = useApp((s) => s.transportKind);
  const theme = useUI((s) => s.theme);
  const mock = getMock();
  const word = conn === "offline" ? "Reconnecting…" : conn === "connecting" ? "Connecting…" : kind === "mock" ? "Demo data" : "Connected";
  const dot = conn === "offline" ? "offline" : conn === "connecting" ? "working" : "done";

  const items: Parameters<typeof Menu>[0]["items"] = [
    { label: kind === "mock" ? "Server: demo data in this browser" : "Server: this Mac (localhost:3001)", icon: <ShieldCheck size={16} strokeWidth={1.5} />, onSelect: () => undefined, checked: true },
    {
      label: kind === "mock" ? "Connect to local server" : "Use demo data",
      icon: <Unplug size={16} strokeWidth={1.5} />,
      onSelect: () => {
        const u = new URL(location.href);
        if (kind === "mock") u.searchParams.delete("mock");
        else u.searchParams.set("mock", "1");
        location.href = u.toString();
      },
    },
    "sep",
    { label: "System theme", icon: <SunMoon size={16} strokeWidth={1.5} />, checked: theme === "system", onSelect: () => setTheme("system") },
    { label: "Light", icon: <Sun size={16} strokeWidth={1.5} />, checked: theme === "light", onSelect: () => setTheme("light") },
    { label: "Dark", icon: <Moon size={16} strokeWidth={1.5} />, checked: theme === "dark", onSelect: () => setTheme("dark") },
  ];
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    items.push("sep", { label: "Turn on notifications", icon: <Bell size={16} strokeWidth={1.5} />, onSelect: () => void Notification.requestPermission() });
  }
  if (mock) {
    items.push(
      "sep",
      { label: "Demo: secret request", icon: <KeyRound size={16} strokeWidth={1.5} />, onSelect: () => openChannel(mock.demo.secret()) },
      { label: "Demo: read-only approvals", icon: <FlaskConical size={16} strokeWidth={1.5} />, onSelect: () => openChannel(mock.demo.bulk()) },
      { label: "Demo: routine result", icon: <Repeat size={16} strokeWidth={1.5} />, onSelect: () => openChannel(mock.demo.routine()) },
      { label: "Demo: channel suggestion", icon: <Users size={16} strokeWidth={1.5} />, onSelect: () => openChannel(mock.demo.suggestion()) },
      { label: "Demo: sign-in request", icon: <LogIn size={16} strokeWidth={1.5} />, onSelect: () => mock.demo.signin() },
      { label: "Demo: drop connection", icon: <WifiOff size={16} strokeWidth={1.5} />, onSelect: () => mock.demo.offline() },
    );
  }

  return (
    <Menu
      align="start"
      items={items}
      trigger={({ toggle, ref, open }) => (
        <button
          ref={ref}
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className={cx("flex h-[28px] min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm hover:bg-surface-2", conn === "offline" ? "text-waiting-text" : "text-muted")}
        >
          <Dot status={dot} />
          <span className="truncate">{word}</span>
        </button>
      )}
    />
  );
}
