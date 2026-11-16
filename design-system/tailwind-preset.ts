/**
 * innbot Tailwind preset
 *
 * Format: a Tailwind CSS v3 preset object. It also works in Tailwind v4 through the legacy
 * config bridge:  @config "./design-system/tailwind-preset.ts";
 * (For a CSS-first v4 setup, see "Tailwind v4 (@theme)" in DESIGN.md, which maps the same names.)
 *
 * Every value points at a CSS custom property from tokens.css, so themes switch at runtime with
 * [data-theme] and no class changes. Import tokens.css once at the app root.
 *
 * v3 usage:
 *   // tailwind.config.ts
 *   import innbot from "./design-system/tailwind-preset";
 *   export default { presets: [innbot], content: ["./src/**\/*.{ts,tsx}"] };
 *
 * Class examples: bg-bg bg-surface-1 text-text text-muted text-subtle border-subtle border-strong
 * bg-accent hover:bg-accent-hover text-accent ring-focus border-waiting text-danger font-display
 * text-base rounded-md p-4 duration-base ease-out.
 *
 * Opacity modifiers (bg-accent/50) are not supported because tokens are plain colours; use the
 * dedicated soft tokens (bg-accent-soft) instead.
 */

const v = (name: string) => `var(--${name})`;

/** Colours shared by bg-, text-, border-, ring-, outline-, fill-, stroke- utilities. */
const colors = {
  transparent: "transparent",
  current: "currentColor",

  bg: v("bg"),
  surface: {
    1: v("surface-1"),
    2: v("surface-2"),
    3: v("surface-3"),
  },
  overlay: v("overlay"),

  accent: {
    DEFAULT: v("accent"),
    hover: v("accent-hover"),
    pressed: v("accent-pressed"),
    text: v("accent-text"),
    soft: v("accent-soft"),
  },
  focus: v("focus"),
  link: v("link"),

  danger: {
    DEFAULT: v("danger"),
    fill: v("danger-fill"),
    "fill-hover": v("danger-fill-hover"),
    text: v("danger-text"),
  },
  waiting: {
    DEFAULT: v("waiting"),
    text: v("waiting-text"),
  },
  success: v("success"),
  info: v("info"),

  status: {
    working: v("status-working"),
    waiting: v("status-waiting"),
    done: v("status-done"),
    failed: v("status-failed"),
    queued: v("status-queued"),
    idle: v("status-idle"),
    offline: v("status-offline"),
    "over-budget": v("status-over-budget"),
  },

  brand: {
    salmon: v("brand-salmon"),
    blue: v("brand-blue"),
    green: v("brand-green"),
  },
};

/** Text-only names: text-text, text-muted, text-subtle, text-disabled, text-on-accent. */
const textColor = {
  ...colors,
  text: v("text"),
  muted: v("text-muted"),
  subtle: v("text-subtle"),
  disabled: v("text-disabled"),
  "on-accent": v("text-on-accent"),
  "on-danger": v("text-on-danger"),
};

/** Border-only names: border-subtle (hairline), border-strong (clickable). */
const borderColor = {
  ...colors,
  DEFAULT: v("border-subtle"),
  subtle: v("border-subtle"),
  strong: v("border-strong"),
  "strong-hover": v("border-strong-hover"),
};

const fontSize: Record<string, [string, { lineHeight: string; letterSpacing?: string }]> = {
  xs: [v("text-xs"), { lineHeight: v("leading-xs") }],
  sm: [v("text-sm"), { lineHeight: v("leading-sm") }],
  base: [v("text-base"), { lineHeight: v("leading-base") }],
  md: [v("text-md"), { lineHeight: v("leading-md") }],
  lg: [v("text-lg"), { lineHeight: v("leading-lg") }],
  xl: [v("text-xl"), { lineHeight: v("leading-xl"), letterSpacing: v("tracking-display") }],
  "2xl": [v("text-2xl"), { lineHeight: v("leading-2xl"), letterSpacing: v("tracking-display") }],
  display: [v("text-display"), { lineHeight: v("leading-display"), letterSpacing: v("tracking-display") }],
};

const spacing = {
  0: "0px",
  px: "1px",
  0.5: v("space-0-5"),
  1: v("space-1"),
  1.5: v("space-1-5"),
  2: v("space-2"),
  3: v("space-3"),
  4: v("space-4"),
  5: v("space-5"),
  6: v("space-6"),
  8: v("space-8"),
  10: v("space-10"),
  12: v("space-12"),
  16: v("space-16"),
  20: v("space-20"),
  sidebar: v("sidebar-width"),
  panel: v("panel-width"),
  transcript: v("transcript-max"),
  row: v("row-height"),
  control: v("control-height"),
  "control-lg": v("control-height-lg"),
};

const preset = {
  darkMode: ["selector", '[data-theme="dark"]'],
  theme: {
    // Replace (not extend) so off-system colours and shadows are not available by accident.
    colors,
    textColor,
    borderColor,
    ringColor: { ...colors, DEFAULT: v("focus") },
    outlineColor: { ...colors, DEFAULT: v("focus") },
    fontFamily: {
      display: v("font-display"),
      sans: v("font-sans"),
      mono: v("font-mono"),
    },
    fontSize,
    fontWeight: {
      normal: v("weight-regular"),
      medium: v("weight-medium"),
    },
    spacing,
    borderRadius: {
      none: "0px",
      sm: v("radius-sm"),
      DEFAULT: v("radius-md"),
      md: v("radius-md"),
      lg: v("radius-lg"),
      xl: v("radius-xl"),
      full: v("radius-full"),
    },
    borderWidth: { 0: "0px", DEFAULT: v("border-width"), 2: "2px" },
    // Depth comes from surface tone only.
    boxShadow: { none: "none" },
    dropShadow: { none: "0 0 #0000" },
    backgroundImage: { none: "none" },
    backdropBlur: { none: "0" },
    extend: {
      maxWidth: { transcript: v("transcript-max") },
      width: { sidebar: v("sidebar-width"), panel: v("panel-width") },
      height: { row: v("row-height"), control: v("control-height"), "control-lg": v("control-height-lg") },
      transitionDuration: {
        instant: v("duration-instant"),
        fast: v("duration-fast"),
        base: v("duration-base"),
        slow: v("duration-slow"),
      },
      transitionTimingFunction: {
        out: v("ease-out"),
        "in-out": v("ease-in-out"),
      },
      zIndex: {
        dropdown: v("z-dropdown"),
        sheet: v("z-sheet"),
        dialog: v("z-dialog"),
        toast: v("z-toast"),
        tooltip: v("z-tooltip"),
      },
      keyframes: {
        "innbot-pulse": { "0%, 100%": { opacity: "1" }, "50%": { opacity: "0.35" } },
        "innbot-caret": { "0%, 49%": { opacity: "1" }, "50%, 100%": { opacity: "0" } },
      },
      animation: {
        // Pair with motion-safe: e.g. motion-safe:animate-working
        working: "innbot-pulse var(--duration-pulse) ease-in-out infinite",
        caret: "innbot-caret var(--duration-caret) steps(1) infinite",
      },
    },
  },
} as const;

export default preset;
