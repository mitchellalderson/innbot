// Phone layout: the sidebar drawer closes on navigation, the scrim ignores presses that start
// inside a sheet, and the composer follows the visible viewport when the keyboard opens.
import { describe, expect, it, vi } from "vitest";

const listeners: Record<string, (() => void)[]> = {};
vi.stubGlobal("location", { search: "", hash: "#/" });
vi.stubGlobal("window", { addEventListener: (type: string, fn: () => void) => (listeners[type] ??= []).push(fn) });
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

const { useUI, setDrawer } = await import("../store/ui");
const { scrimProps } = await import("../components/ui");
const { trackVisualViewport } = await import("../lib/viewport");

describe("phone layout", () => {
  it("opens the drawer and closes it when the route changes", () => {
    setDrawer(true);
    expect(useUI.getState().drawer).toBe(true);
    location.hash = "#/tasks";
    for (const fn of listeners.hashchange ?? []) fn();
    expect(useUI.getState().drawer).toBe(false);
    expect(useUI.getState().route).toEqual({ page: "tasks" });
  });

  it("closes from a tap on the scrim, not from a press that started inside", () => {
    const onClose = vi.fn();
    const scrim = {};
    const p = scrimProps(onClose);
    const ev = (target: object) => ({ target, currentTarget: scrim }) as never;
    p.onPointerDown(ev({}));
    p.onClick(ev(scrim));
    expect(onClose).not.toHaveBeenCalled();
    p.onPointerDown(ev(scrim));
    p.onClick(ev(scrim));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("publishes the visible height so the composer stays above the keyboard", () => {
    const handlers: Record<string, () => void> = {};
    const vv = { height: 812, addEventListener: (t: string, fn: () => void) => (handlers[t] = fn), removeEventListener: () => undefined };
    const props = new Map<string, string>();
    const win = { visualViewport: vv, innerHeight: 812, scrollY: 0, scrollTo: vi.fn(), document: { documentElement: { style: { setProperty: (k: string, v: string) => props.set(k, v) } } } };
    trackVisualViewport(win as unknown as Window);
    expect(props.get("--app-height")).toBe("812px");
    vv.height = 476; // keyboard up
    handlers.resize!();
    expect(props.get("--app-height")).toBe("476px");
  });
});
