// Keeps the app inside the visible viewport on phones: when the on-screen keyboard opens, iOS
// shrinks only the visual viewport, so the composer would sit under the keyboard. We publish the
// visible height as --app-height (index.css sizes the root with it; 100dvh is the fallback).

export function trackVisualViewport(win: Window = window): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => undefined;
  const root = win.document.documentElement;
  const sync = () => {
    root.style.setProperty("--app-height", `${Math.round(vv.height)}px`);
    // iOS scrolls the page to reveal a focused field; the app scrolls inside itself, so undo it.
    if (win.scrollY !== 0 && vv.height >= win.innerHeight - 1) win.scrollTo(0, 0);
  };
  sync();
  vv.addEventListener("resize", sync);
  vv.addEventListener("scroll", sync);
  return () => {
    vv.removeEventListener("resize", sync);
    vv.removeEventListener("scroll", sync);
  };
}
