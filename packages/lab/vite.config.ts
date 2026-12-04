import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The lab runs on 127.0.0.1:7971 (7970 is the hub's). No network at runtime: fonts are bundled.
export default defineConfig({
  plugins: [react()],
  // main.tsx awaits the fonts at the top level.
  build: { target: "esnext" },
  server: { host: "127.0.0.1", port: 7971, strictPort: true },
  preview: { host: "127.0.0.1", port: 7971, strictPort: true },
});
