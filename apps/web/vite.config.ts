import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // API_PORT lets a second checkout run its own server beside the default one.
      "/api": { target: `http://localhost:${process.env.API_PORT ?? 3001}`, changeOrigin: true },
    },
  },
});
