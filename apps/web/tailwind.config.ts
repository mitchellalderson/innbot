import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
import innbot from "../../design-system/tailwind-preset";

export default {
  presets: [innbot as unknown as Config],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  plugins: [
    // `touch:` applies on phones and touch-first devices (no hover) and in any window under 768px.
    // Use it for 44px targets and to show hover-only actions. Desktop with a mouse is unchanged.
    plugin(({ addVariant }) => {
      addVariant("touch", "@media (hover: none), (max-width: 767px)");
    }),
  ],
} satisfies Config;
