import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // The repo-root .env holds VITE_CLERK_PUBLISHABLE_KEY next to the server's settings.
  envDir: "../..",
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // API_TARGET (a full URL) or API_PORT lets a second checkout run its own server beside the default one.
      "/api": { target: process.env.API_TARGET ?? `http://localhost:${process.env.API_PORT ?? 3001}`, changeOrigin: true },
    },
  },
});
