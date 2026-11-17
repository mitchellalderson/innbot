// Design-system primitives (DESIGN.md §6). Tokens only; no ad-hoc colours.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Loader2, X } from "lucide-react";
import type { Effect, FleetStatus } from "@innbot/shared";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

// ---- Buttons ---------------------------------------------------------------------------------

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
};

export function Button({ variant = "secondary", size = "md", loading, icon, className, children, disabled, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", size === "lg" && "btn-lg", className)}
    >
      {loading ? <Loader2 size={14} className="motion-safe:animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  children,
  className,
  tip = true,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; tip?: boolean }) {
  const btn = (
    <button type="button" aria-label={label} {...rest} className={cx("icon-btn", className)}>
      {children}
    </button>
  );
  return tip ? <Tooltip text={label}>{btn}</Tooltip> : btn;
}

// ---- Tooltip -------------------------------------------------------------------------------

export function Tooltip({ text, children, side = "top" }: { text: ReactNode; children: ReactNode; side?: "top" | "bottom" | "right" }) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  // Where it ends up after measuring: flipped if the preferred side has no room, kept on screen.
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = (delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const el = ref.current?.firstElementChild ?? ref.current;
      if (!el) return;
      setAnchor(el.getBoundingClientRect());
      setPlaced(null);
      setOpen(true);
    }, delay);
  };
  const hide = () => {
    if (timer.current) clearTimeout(timer.current);
    setOpen(false);
  };
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // Touch has no hover: a tap on non-interactive content shows the tip for a moment.
  const pointer = useRef<string>("mouse");
  const tap = (e: React.MouseEvent) => {
    if (pointer.current !== "touch" || (e.target as HTMLElement).closest("button, a, input, select, textarea, label")) return;
    if (open) return hide();
    show(0);
    if (timer.current) clearTimeout(timer.current);
    const el = ref.current?.firstElementChild ?? ref.current;
    if (el) { setAnchor(el.getBoundingClientRect()); setPlaced(null); setOpen(true); }
    timer.current = setTimeout(() => setOpen(false), 2500);
  };
  useLayoutEffect(() => {
    if (!open || !anchor || !tip.current || placed) return;
    const t = tip.current.getBoundingClientRect();
    setPlaced(placeTooltip(side, anchor, { width: t.width, height: t.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [open, anchor, placed, side]);
  return (
    <span
      ref={ref}
      className="contents"
      onPointerDown={(e) => (pointer.current = e.pointerType)}
      onMouseEnter={() => pointer.current !== "touch" && show(400)}
      onMouseLeave={() => pointer.current !== "touch" && hide()}
      onFocus={() => pointer.current !== "touch" && show(0)}
      onBlur={hide}
      onClick={tap}
    >
      {children}
      {open && anchor &&
        createPortal(
          <div
            ref={tip}
            role="tooltip"
            className="pointer-events-none fixed z-tooltip max-w-[240px] rounded-sm bg-surface-3 px-2 py-1 text-xs text-text fade-in"
            // Rendered once off-screen to measure, then placed.
            style={placed ? { left: placed.left, top: placed.top } : { left: -9999, top: -9999, visibility: "hidden" }}
          >
            {text}
          </div>,
          document.body,
        )}
    </span>
  );
}

const TIP_GAP = 6;
const TIP_MARGIN = 8;

/**
 * Top-left position for a tooltip of `size` next to `anchor`. Prefers `side`, flips to the
 * opposite side when it would leave the viewport, and keeps it within an 8px margin.
 */
export function placeTooltip(
  side: "top" | "bottom" | "right",
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  if (side === "right") {
    let left = anchor.right + TIP_GAP;
    if (left + size.width > viewport.width - TIP_MARGIN) left = anchor.left - TIP_GAP - size.width; // flip left
    const top = anchor.top + anchor.height / 2 - size.height / 2;
    return { left: clamp(left, TIP_MARGIN, viewport.width - TIP_MARGIN - size.width), top: clamp(top, TIP_MARGIN, viewport.height - TIP_MARGIN - size.height) };
  }
  const above = anchor.top - TIP_GAP - size.height;
  const below = anchor.bottom + TIP_GAP;
  let top = side === "top" ? above : below;
  if (side === "top" && above < TIP_MARGIN) top = below;
  if (side === "bottom" && below + size.height > viewport.height - TIP_MARGIN && above >= TIP_MARGIN) top = above;
  const left = anchor.left + anchor.width / 2 - size.width / 2;
  return { left: clamp(left, TIP_MARGIN, viewport.width - TIP_MARGIN - size.width), top };
}

// ---- Status --------------------------------------------------------------------------------

export const STATUS_WORD: Record<FleetStatus, string> = {
  offline: "Offline",
  needs_you: "Needs you",
  working: "Working",
  over_budget: "Over budget",
  archived: "Archived",
  done_recently: "Done",
  idle: "Idle",
};

type DotKind = FleetStatus | "failed" | "queued" | "done";

/** 8px dot; shape differs by state so colour is never the only signal (DESIGN §6.19). */
export function Dot({ status, className, size = 8 }: { status: DotKind; className?: string; size?: number }) {
  const s = { width: size, height: size };
  const base = "inline-block shrink-0";
  switch (status) {
    case "needs_you":
      return <span aria-hidden style={s} className={cx(base, "rounded-full border-2 border-status-waiting", className)} />;
    case "working":
      return <span aria-hidden style={s} className={cx(base, "rounded-full bg-status-working motion-safe:animate-working", className)} />;
    case "done_recently":
    case "done":
      return <span aria-hidden style={s} className={cx(base, "rounded-full bg-status-done", className)} />;
    case "failed":
      return <span aria-hidden style={s} className={cx(base, "rounded-[1px] bg-status-failed", className)} />;
    case "queued":
      return <span aria-hidden style={s} className={cx(base, "rounded-full bg-status-queued", className)} />;
    case "over_budget":
      return (
        <span aria-hidden style={s} className={cx(base, "relative overflow-hidden rounded-full border border-status-over-budget", className)}>
          <span className="absolute inset-y-0 left-0 w-1/2 bg-status-over-budget" />
        </span>
      );
    case "offline":
      return <span aria-hidden style={s} className={cx(base, "rounded-full border border-status-offline", className)} />;
    case "archived":
      return null;
    case "idle":
    default:
      return <span aria-hidden style={s} className={cx(base, "rounded-full bg-status-idle", className)} />;
  }
}

export function Status({ status, word, className }: { status: DotKind; word?: string; className?: string }) {
  const w = word ?? (status in STATUS_WORD ? STATUS_WORD[status as FleetStatus] : status === "failed" ? "Failed" : status === "queued" ? "Queued" : "Done");
  return (
    <span className={cx("inline-flex items-center gap-1.5 text-muted", className)}>
      <Dot status={status} />
      <span>{w}</span>
    </span>
  );
}

const EFFECT_WORD: Record<Effect, string> = { read: "Read", write: "Write", destructive: "Destructive" };
export function EffectTag({ effect, className }: { effect: Effect; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-1.5", effect === "destructive" ? "text-danger-text" : "text-muted", className)}>
      <span
        aria-hidden
        className={cx(
          "inline-block h-2 w-2 shrink-0",
          effect === "read" && "rounded-full bg-status-idle",
          effect === "write" && "rounded-full bg-status-waiting",
          effect === "destructive" && "rounded-[1px] bg-danger",
        )}
      />
      {EFFECT_WORD[effect]}
    </span>
  );
}

// ---- Avatar ------------------------------------------------------------------------------

const AVATAR_VARS: Record<string, string> = {
  matcha: "var(--matcha-500)",
  breeze: "var(--breeze-500)",
  honey: "var(--honey-400)",
  purplehaze: "var(--purplehaze-600)",
  salmon: "var(--brand-salmon)",
  ruby: "var(--ruby-600)",
  stone: "var(--stone-500)",
};
export const AVATAR_COLORS = Object.keys(AVATAR_VARS);

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Generated face: a circle in the agent's colour with a simple seeded face. */
export function Avatar({
  name,
  avatar,
  size = 20,
  status,
  ring = "var(--surface-1)",
  className,
}: {
  name: string;
  avatar?: { seed: string; color: string } | null;
  size?: number;
  status?: FleetStatus;
  ring?: string;
  className?: string;
}) {
  const color = avatar ? (AVATAR_VARS[avatar.color] ?? avatar.color) : "var(--stone-500)";
  const h = hash(avatar?.seed ?? name);
  const eyeY = 9 + (h % 2);
  const eyeGap = 3 + (h % 3) * 0.5;
  const mouth = h % 3;
  return (
    <span className={cx("relative inline-flex shrink-0", className)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className="rounded-full">
        <circle cx="12" cy="12" r="12" fill={color} />
        <circle cx={12 - eyeGap} cy={eyeY} r="1.6" fill="var(--text-on-accent)" />
        <circle cx={12 + eyeGap} cy={eyeY} r="1.6" fill="var(--text-on-accent)" />
        {mouth === 0 && <path d="M8 15.5 Q12 18.5 16 15.5" stroke="var(--text-on-accent)" strokeWidth="1.6" fill="none" strokeLinecap="round" />}
        {mouth === 1 && <path d="M9 16 H15" stroke="var(--text-on-accent)" strokeWidth="1.6" strokeLinecap="round" />}
        {mouth === 2 && <circle cx="12" cy="16" r="1.4" fill="var(--text-on-accent)" />}
      </svg>
      {status && status !== "archived" && (
        <span className="absolute -bottom-0.5 -right-0.5 inline-flex rounded-full" style={{ padding: 2, background: ring }}>
          <Dot status={status} size={8} />
        </span>
      )}
    </span>
  );
}

// ---- Form controls -------------------------------------------------------------------------

export function Field({ label, help, error, children, htmlFor }: { label?: ReactNode; help?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      {label && (
        <label className="label" htmlFor={htmlFor}>
          {label}
        </label>
      )}
      {children}
      {error ? <p className="mt-1.5 text-sm text-danger-text">{error}</p> : help ? <p className="help">{help}</p> : null}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  note,
  noteWarn,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: ReactNode;
  note?: ReactNode;
  noteWarn?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <label htmlFor={id} className={cx("min-w-0 flex-1 cursor-pointer", disabled && "cursor-not-allowed")}>
        <span className={cx("block text-base", disabled ? "text-disabled" : "text-text")}>{label}</span>
        {note && <span className={cx("mt-0.5 block text-sm", noteWarn ? "text-waiting-text" : "text-muted")}>{note}</span>}
      </label>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative mt-0.5 inline-flex h-[18px] w-8 shrink-0 items-center rounded-full transition-colors duration-fast",
          disabled ? "bg-surface-2" : checked ? "bg-accent" : "bg-surface-3",
        )}
      >
        <span
          className={cx(
            "inline-block h-[14px] w-[14px] rounded-full transition-transform duration-fast",
            disabled ? "bg-disabled" : checked ? "bg-[var(--text-on-accent)]" : "bg-[var(--text-muted)]",
          )}
          style={{ transform: `translateX(${checked ? 16 : 2}px)` }}
        />
      </button>
    </div>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <select aria-label={ariaLabel} className={cx("input appearance-auto pr-2", className)} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cx("kbd", className)}>{children}</kbd>;
}

// ---- Disclosure ----------------------------------------------------------------------------

export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  className,
  summaryClass,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  summaryClass?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={cx("inline-flex items-center gap-1 rounded-sm text-subtle hover:text-text", summaryClass)}
      >
        <ChevronRight size={14} strokeWidth={1.75} className={cx("transition-transform duration-base", open && "rotate-90")} />
        {summary}
      </button>
      {open && <div className="fade-in">{children}</div>}
    </div>
  );
}

// ---- Menu ----------------------------------------------------------------------------------

type MenuItem =
  | { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; checked?: boolean; shortcut?: string; disabled?: boolean }
  | "sep";

export function Menu({ trigger, items, align = "end" }: { trigger: (p: { open: boolean; toggle: () => void; ref: React.Ref<HTMLButtonElement> }) => ReactNode; items: MenuItem[]; align?: "start" | "end" }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ x: number; y: number; up: boolean }>({ x: 0, y: 0, up: false });
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(-1);
  const toggle = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (r) {
      const up = r.bottom + 220 > window.innerHeight;
      // Keep a 180px menu on screen on narrow windows.
      const x = align === "end" ? Math.max(r.right, 188) : Math.min(r.left, window.innerWidth - 188);
      setPos({ x, y: up ? r.top - 4 : r.bottom + 4, up });
    }
    setOpen((o) => !o);
  }, [align]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  useLayoutEffect(() => {
    if (open) menu.current?.focus();
  }, [open]);
  const real = items.map((it, i) => (it === "sep" ? -1 : i)).filter((i) => i >= 0);
  return (
    <>
      {trigger({ open, toggle, ref: btn })}
      {open &&
        createPortal(
          <div
            ref={menu}
            role="menu"
            tabIndex={-1}
            onKeyDown={(e) => {
              if (e.key === "Escape") { setOpen(false); btn.current?.focus(); }
              if (e.key === "ArrowDown") { e.preventDefault(); setActive(real[(real.indexOf(active) + 1) % real.length] ?? -1); }
              if (e.key === "ArrowUp") { e.preventDefault(); setActive(real[(real.indexOf(active) - 1 + real.length) % real.length] ?? -1); }
              if (e.key === "Enter" && active >= 0) { const it = items[active]; if (it && it !== "sep" && !it.disabled) { setOpen(false); it.onSelect(); } }
            }}
            className="fixed z-dropdown min-w-[180px] rounded-lg border border-subtle bg-surface-2 p-1 outline-none fade-in"
            style={{
              left: pos.x,
              top: pos.y,
              transform: `translate(${align === "end" ? "-100%" : "0"}, ${pos.up ? "-100%" : "0"})`,
            }}
          >
            {items.map((it, i) =>
              it === "sep" ? (
                <div key={i} className="my-1 border-t border-subtle" />
              ) : (
                <button
                  key={i}
                  role="menuitem"
                  type="button"
                  disabled={it.disabled}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => { setOpen(false); it.onSelect(); }}
                  className={cx(
                    "flex h-[28px] w-full items-center gap-2 rounded-sm px-2 text-left text-base touch:h-[44px]",
                    active === i && "bg-surface-3",
                    it.danger ? "text-danger-text" : "text-text",
                    it.disabled && "text-disabled",
                  )}
                >
                  <span className={cx("inline-flex w-4 justify-center", it.danger ? "text-danger-text" : it.checked ? "text-accent-text" : "text-muted")}>{it.icon}</span>
                  <span className="flex-1">{it.label}</span>
                  {it.shortcut && <span className="font-mono text-xs text-subtle touch:hidden">{it.shortcut}</span>}
                </button>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

// ---- Dialog and sheet ---------------------------------------------------------------------

const LayerCtx = createContext(0);

/**
 * Props for a scrim that closes its layer when tapped or clicked outside the content. Works for
 * touch and mouse, and ignores a press that started inside (e.g. selecting text and releasing outside).
 */
export function scrimProps(onClose: () => void) {
  let downOnScrim = false;
  return {
    onPointerDown: (e: React.PointerEvent) => {
      downOnScrim = e.target === e.currentTarget;
    },
    onClick: (e: React.MouseEvent) => {
      if (downOnScrim && e.target === e.currentTarget) onClose();
      downOnScrim = false;
    },
  };
}

function useTrap(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    // On touch, focusing a field would pop the keyboard over a sheet the user hasn't read yet.
    const touch = typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
    const first = el?.querySelector<HTMLElement>(touch ? "[data-autofocus-touch]" : "[autofocus], input, textarea, select, button:not([data-close])");
    (first ?? el)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && el) {
        const f = Array.from(el.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])")).filter((x) => !x.hasAttribute("disabled"));
        if (!f.length) return;
        const a = f[0]!;
        const b = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
        else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
      }
    };
    el?.addEventListener("keydown", onKey);
    return () => {
      el?.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export function Dialog({ title, children, onClose, footer, width = 440 }: { title: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useTrap(ref, onClose);
  const depth = useContext(LayerCtx);
  return createPortal(
    <LayerCtx.Provider value={depth + 1}>
      {/* Phones: a bottom sheet with its own scroll and the buttons always in reach. */}
      <div
        className="fixed inset-0 z-dialog flex items-center justify-center bg-overlay p-4 fade-in max-md:items-end max-md:p-0 max-md:pt-6"
        {...scrimProps(onClose)}
      >
        <div
          ref={ref}
          role="dialog"
          aria-modal
          tabIndex={-1}
          className="flex max-h-full w-full flex-col rounded-xl border border-subtle bg-surface-1 outline-none md:max-w-[var(--dialog-w)] max-md:sheet-up max-md:rounded-b-none max-md:border-b-0"
          style={{ "--dialog-w": `${width}px` } as React.CSSProperties}
        >
          <div className="min-h-0 flex-1 overflow-auto p-6 max-md:px-4 max-md:pt-4">
            <div className="mb-3 flex items-start gap-2">
              <h2 className="min-w-0 flex-1 text-lg font-medium max-md:pt-[10px]">{title}</h2>
              <IconButton label="Close" tip={false} data-close className="-mr-2 -mt-1 md:hidden" onClick={onClose}>
                <X size={20} strokeWidth={1.5} />
              </IconButton>
            </div>
            <div className="text-base text-muted">{children}</div>
          </div>
          {footer ? (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-6 pb-6 max-md:border-t max-md:border-subtle max-md:px-4 max-md:pb-[max(12px,env(safe-area-inset-bottom))] max-md:pt-3">
              {footer}
            </div>
          ) : (
            <div className="pb-safe" />
          )}
        </div>
      </div>
    </LayerCtx.Provider>,
    document.body,
  );
}

export function Sheet({ title, children, onClose, footer, width = 480 }: { title: ReactNode; children: ReactNode; onClose: () => void; footer?: ReactNode; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useTrap(ref, onClose);
  return createPortal(
    <div className="fixed inset-0 z-sheet flex justify-end bg-overlay fade-in" {...scrimProps(onClose)}>
      <div ref={ref} role="dialog" aria-modal tabIndex={-1} className="sheet-in flex h-full w-full flex-col border-l border-subtle bg-surface-1 pt-safe outline-none max-md:border-l-0" style={{ maxWidth: width }}>
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-subtle px-5 touch:pl-4 touch:pr-1">
          <h2 className="text-md font-medium">{title}</h2>
          <IconButton label="Close" data-close onClick={onClose}>
            <X size={16} strokeWidth={1.5} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 max-md:px-4">{children}</div>
        {footer ? <div className="shrink-0 border-t border-subtle px-5 py-3 max-md:px-4 max-md:pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</div> : <div className="pb-safe" />}
      </div>
    </div>,
    document.body,
  );
}

export function EmptyState({ icon, title, children }: { icon?: ReactNode; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      {icon && <div className="mb-3 text-subtle">{icon}</div>}
      <p className="text-md text-text">{title}</p>
      {children && <div className="mt-1 max-w-[420px] text-base text-muted">{children}</div>}
    </div>
  );
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <Loader2 size={size} className="motion-safe:animate-spin text-subtle" aria-hidden />;
}

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 pb-6 max-md:pb-4">
      <div className="min-w-0">
        <h1 className="font-display text-xl">{title}</h1>
        {sub && <p className="mt-1 text-base text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
