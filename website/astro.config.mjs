import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://freshlybrewedcode.github.io",
  base: "/openshrimp",
  output: "static",
  server: { host: "127.0.0.1", port: 7976 },
  devToolbar: { enabled: false },
});
