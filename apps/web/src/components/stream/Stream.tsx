// The conversation stream and its scrolling rules (spec §8.4):
//  - pinned to the bottom while the reader is at the bottom;
//  - a growing reply is followed until it would outgrow the view, then its top is anchored;
//  - a reader who scrolled up is never moved; new arrivals wait behind "Jump to latest";
//  - expanding something (Show more, a work card) keeps the clicked text in place.
// Native overflow-anchor is off; we anchor manually so WebKit (Tauri/Safari) behaves the same.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { cx } from "../ui";
import { scrollDecision } from "../../lib/rules";

type Ctx = { keep: (el: HTMLElement | null) => void };
const StreamCtx = createContext<Ctx>({ keep: () => undefined });
export const useStream = () => useContext(StreamCtx);

export function StreamScroller({
  children,
  itemCount,
  onNearTop,
  footer,
  channelKey,
  startAt,
}: {
  children: ReactNode;
  itemCount: number;
  onNearTop?: () => Promise<void> | void;
  footer?: ReactNode;
  channelKey: string;
  /** Element id to open at (the "New since you left" line) when the new content won't fit on screen. */
  startAt?: string | null;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const anchor = useRef<{ el: HTMLElement; delta: number } | null>(null);
  const programmatic = useRef(false);
  const lastCount = useRef(itemCount);
  const loadingOlder = useRef(false);
  const [atBottom, setAtBottom] = useState(true);
  const [newCount, setNewCount] = useState(0);

  const setScroll = (top: number) => {
    const el = scroller.current;
    if (!el) return;
    programmatic.current = true;
    el.scrollTop = top;
  };

  const recordAnchor = useCallback(() => {
    const sc = scroller.current;
    const ct = content.current;
    if (!sc || !ct) return;
    const top = sc.scrollTop;
    for (const child of Array.from(ct.children) as HTMLElement[]) {
      if (child.offsetTop + child.offsetHeight > top) {
        anchor.current = { el: child, delta: child.offsetTop - top };
        return;
      }
    }
    anchor.current = null;
  }, []);

  const toBottom = useCallback(() => {
    const sc = scroller.current;
    if (!sc) return;
    setScroll(sc.scrollHeight - sc.clientHeight);
  }, []);

  /** Follow, anchor, or hold — run after every layout change. */
  const settle = useCallback(() => {
    const sc = scroller.current;
    const ct = content.current;
    if (!sc || !ct) return;
    let streamingTop: number | null = null;
    const streaming = pinned.current ? ct.querySelector<HTMLElement>("[data-streaming='true']") : null;
    if (streaming) {
      // offsetTop relative to the content wrapper (position: relative)
      streamingTop = 0;
      let n: HTMLElement | null = streaming;
      while (n && n !== ct) {
        streamingTop += n.offsetTop;
        n = n.offsetParent as HTMLElement | null;
      }
    }
    const a = anchor.current;
    const d = scrollDecision({
      pinned: pinned.current,
      bottom: sc.scrollHeight - sc.clientHeight,
      streamingTop,
      anchor: a && a.el.isConnected ? { top: a.el.offsetTop, delta: a.delta } : null,
    });
    if (pinned.current && !d.pinned) {
      // The reply no longer fits: its top is anchored and following stops.
      pinned.current = false;
      setAtBottom(false);
      if (d.scrollTop != null) setScroll(d.scrollTop);
      recordAnchor();
      return;
    }
    if (d.scrollTop != null) setScroll(d.scrollTop);
  }, [recordAnchor]);

  useLayoutEffect(() => {
    const ct = content.current;
    if (!ct) return;
    const ro = new ResizeObserver(() => settle());
    ro.observe(ct);
    for (const c of Array.from(ct.children)) ro.observe(c);
    const mo = new MutationObserver(() => {
      for (const c of Array.from(ct.children)) ro.observe(c);
    });
    mo.observe(ct, { childList: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [settle]);

  // Start at the bottom when a channel opens.
  const placedFor = useRef<string | null>(null);
  useLayoutEffect(() => {
    pinned.current = true;
    placedFor.current = null;
    setAtBottom(true);
    setNewCount(0);
    lastCount.current = itemCount;
    toBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channelKey]);

  // ...unless there's more new since you left than fits: then open at that line, once per visit,
  // and hold it there (unpinned) like any reader who has scrolled up.
  useLayoutEffect(() => {
    if (!startAt || placedFor.current === channelKey) return;
    const sc = scroller.current;
    const el = document.getElementById(startAt);
    if (!sc || !el) return;
    placedFor.current = channelKey;
    const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop;
    if (sc.scrollHeight - top <= sc.clientHeight) return; // it all fits: the bottom shows it
    pinned.current = false;
    setAtBottom(false);
    setScroll(Math.max(0, top - 16));
    recordAnchor();
  }, [channelKey, itemCount, startAt, recordAnchor]);

  // Count arrivals while scrolled up.
  useEffect(() => {
    const diff = itemCount - lastCount.current;
    lastCount.current = itemCount;
    if (diff > 0 && !pinned.current) setNewCount((n) => n + diff);
  }, [itemCount]);

  const onScroll = () => {
    const sc = scroller.current;
    if (!sc) return;
    const wasProgrammatic = programmatic.current;
    programmatic.current = false;
    const bottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 24;
    if (!wasProgrammatic || bottom) {
      pinned.current = bottom;
      setAtBottom(bottom);
      if (bottom) setNewCount(0);
    }
    recordAnchor();
    if (!wasProgrammatic && sc.scrollTop < 120 && onNearTop && !loadingOlder.current) {
      loadingOlder.current = true;
      recordAnchor();
      void Promise.resolve(onNearTop()).finally(() => {
        loadingOlder.current = false;
      });
    }
  };

  const keep = useCallback((el: HTMLElement | null) => {
    const sc = scroller.current;
    const ct = content.current;
    if (!sc || !ct || !el) return;
    // Anchor the item that contains the clicked element.
    let item: HTMLElement | null = el;
    while (item && item.parentElement !== ct) item = item.parentElement;
    if (!item) return;
    pinned.current = false;
    setAtBottom(sc.scrollHeight - sc.scrollTop - sc.clientHeight < 24);
    anchor.current = { el: item, delta: item.offsetTop - sc.scrollTop };
  }, []);

  const jump = () => {
    pinned.current = true;
    setAtBottom(true);
    setNewCount(0);
    const sc = scroller.current;
    if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  return (
    <StreamCtx.Provider value={{ keep }}>
      <div className="relative min-h-0 flex-1">
        <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto" style={{ overflowAnchor: "none" }}>
          <div className="mx-auto w-full max-w-[calc(var(--transcript-max)+48px)] px-6 pb-4 pt-6 max-md:px-4 max-md:pt-4">
            <div ref={content} className="relative flex flex-col gap-6">
              {children}
            </div>
            {footer}
          </div>
        </div>
        {!atBottom && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
            <button
              type="button"
              onClick={jump}
              className={cx(
                "pointer-events-auto inline-flex h-[28px] items-center gap-1.5 rounded-full bg-surface-3 px-3 text-sm text-text transition-colors duration-fast hover:bg-[var(--border-strong)] fade-in",
              )}
            >
              <ArrowDown size={14} strokeWidth={1.75} />
              {newCount > 0 ? `${newCount} new · Jump to latest` : "Jump to latest"}
            </button>
          </div>
        )}
      </div>
    </StreamCtx.Provider>
  );
}
