// Pure UI rules, kept out of components so they can be unit-tested without a DOM.

/** Approval keyboard (spec §10.1): ⌘⏎ / Ctrl+⏎ approves, Esc denies, a plain Enter never approves. */
export function approvalKey(e: { key: string; metaKey?: boolean; ctrlKey?: boolean }): "approve" | "deny" | null {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return "approve";
  if (e.key === "Escape") return "deny";
  return null;
}

export const ANCHOR_GAP = 16;

/**
 * Scrolling (spec §8.4), decided after every layout change.
 *  - pinned: follow the bottom, unless a growing reply would outgrow the view; then anchor its top
 *    and stop following.
 *  - not pinned: never move the reader; keep the anchored item at the same offset.
 * Returns the scrollTop to apply (null = leave it) and whether the view is still pinned.
 */
export function scrollDecision(s: {
  pinned: boolean;
  /** scrollHeight - clientHeight */
  bottom: number;
  /** offsetTop of the streaming reply within the content, if one is streaming */
  streamingTop: number | null;
  /** current offsetTop of the anchored item and its offset from the viewport top */
  anchor: { top: number; delta: number } | null;
}): { scrollTop: number | null; pinned: boolean } {
  if (s.pinned) {
    if (s.streamingTop != null && s.streamingTop - ANCHOR_GAP < s.bottom) {
      return { scrollTop: Math.max(0, s.streamingTop - ANCHOR_GAP), pinned: false };
    }
    return { scrollTop: s.bottom, pinned: true };
  }
  if (s.anchor) return { scrollTop: s.anchor.top - s.anchor.delta, pinned: false };
  return { scrollTop: null, pinned: false };
}
