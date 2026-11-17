import { Bell, Moon, ShieldCheck, Sun, SunMoon } from "lucide-react";
import { useApp } from "../store/app";
import { setTheme, useUI } from "../store/ui";
import { Dot, Menu, cx } from "./ui";

/** Connection state in the sidebar footer, with the theme and notifications. */
export function ConnectionMenu() {
  const conn = useApp((s) => s.conn);
  const theme = useUI((s) => s.theme);
  const word = conn === "offline" ? "Reconnecting…" : conn === "connecting" ? "Connecting…" : "Connected";
  const dot = conn === "offline" ? "offline" : conn === "connecting" ? "working" : "done";

  const items: Parameters<typeof Menu>[0]["items"] = [
    { label: `Server: ${location.host}`, icon: <ShieldCheck size={16} strokeWidth={1.5} />, onSelect: () => undefined, checked: true },
    "sep",
    { label: "System theme", icon: <SunMoon size={16} strokeWidth={1.5} />, checked: theme === "system", onSelect: () => setTheme("system") },
    { label: "Light", icon: <Sun size={16} strokeWidth={1.5} />, checked: theme === "light", onSelect: () => setTheme("light") },
    { label: "Dark", icon: <Moon size={16} strokeWidth={1.5} />, checked: theme === "dark", onSelect: () => setTheme("dark") },
  ];
  if (typeof Notification !== "undefined" && Notification.permission === "default") {
    items.push("sep", { label: "Turn on notifications", icon: <Bell size={16} strokeWidth={1.5} />, onSelect: () => void Notification.requestPermission() });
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
          className={cx("flex h-[28px] min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-sm hover:bg-surface-2 touch:h-[44px]", conn === "offline" ? "text-waiting-text" : "text-muted")}
        >
          <Dot status={dot} />
          <span className="truncate">{word}</span>
        </button>
      )}
    />
  );
}
