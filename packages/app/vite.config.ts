import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { iconSvg, manifest } from "./src/pwa.ts";

// The phone app, served by the hub under /app/ (the lab stays at /). Its dev server runs it on
// the mock at http://127.0.0.1:7973/app/ (7970 is the hub's, 7971 the lab's).
const BASE = "/app/";

/** The manifest and the SVG icon, made from the shared tokens and glyphs (src/pwa.ts). */
function pwa(): Plugin {
  const files: Record<string, () => { body: string; type: string }> = {
    "manifest.webmanifest": () => ({
      body: JSON.stringify(manifest(BASE), null, 2),
      type: "application/manifest+json",
    }),
    "icons/icon.svg": () => ({ body: iconSvg(), type: "image/svg+xml" }),
  };
  return {
    name: "openshrimp-pwa",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const f = req.url && files[req.url.replace(BASE, "").split("?")[0]!];
        if (!f) return next();
        const { body, type } = f();
        res.setHeader("Content-Type", type);
        res.end(body);
      });
    },
    generateBundle() {
      for (const [fileName, f] of Object.entries(files))
        this.emitFile({ type: "asset", fileName, source: f().body });
    },
  };
}

export default defineConfig({
  base: BASE,
  plugins: [react(), pwa()],
  define: { __BUILD__: JSON.stringify(Date.now().toString(36)) },
  build: {
    // main.tsx awaits the fonts at the top level.
    target: "esnext",
    // The shell is about 165 kB gzipped: React, the shared schema (zod) and the lab's renderer.
    // The QR decoder (jsQR, 47 kB gzipped) loads only on the scan.
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      input: { index: "index.html", sw: "src/sw.ts" },
      output: {
        // The service worker keeps a fixed name at the scope's root.
        entryFileNames: (c) => (c.name === "sw" ? "sw.js" : "assets/[name]-[hash].js"),
      },
    },
  },
  server: { host: "127.0.0.1", port: 7973, strictPort: true },
  preview: { host: "127.0.0.1", port: 7973, strictPort: true },
});
