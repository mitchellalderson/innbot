import type { Config } from "tailwindcss";
import innbot from "../../design-system/tailwind-preset";

export default {
  presets: [innbot as unknown as Config],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
} satisfies Config;
