import { useEffect, useState } from "react";

/** Below this the app is a phone layout: drawer sidebar, full-screen panels, bottom sheets. */
export const PHONE_MAX = 768;
/** At or above this the side panel fits beside the conversation. */
export const PANEL_MIN = 1180;

export function useWidth() {
  const [w, setW] = useState(() => document.documentElement.clientWidth || window.innerWidth);
  useEffect(() => {
    const on = () => setW(document.documentElement.clientWidth || window.innerWidth);
    window.addEventListener("resize", on);
    const ro = new ResizeObserver(on);
    ro.observe(document.documentElement);
    return () => {
      window.removeEventListener("resize", on);
      ro.disconnect();
    };
  }, []);
  return w;
}

export function usePhone() {
  return useWidth() < PHONE_MAX;
}
