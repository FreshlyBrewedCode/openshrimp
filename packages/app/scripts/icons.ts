// The PNG icons (iOS takes no SVG for the home screen): src/pwa.ts's SVG, made from the shared
// glyph and tokens, rendered by nix Chromium at each size into public/icons/. Run again after
// the shrimp glyph or the colours change:  nix develop -c bun packages/app/scripts/icons.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { iconSvg } from "../src/pwa.ts";

const out = join(import.meta.dir, "..", "public", "icons");
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "app-icons-"));
try {
  for (const [name, size, maskable] of [
    ["icon-180", 180, false],
    ["icon-192", 192, false],
    ["icon-512", 512, false],
    ["icon-maskable-512", 512, true],
  ] as const) {
    const html = join(tmp, `${name}.html`);
    writeFileSync(
      html,
      `<!doctype html><style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${iconSvg(maskable)}`,
    );
    const r = Bun.spawnSync([
      "env",
      "-u",
      "LD_LIBRARY_PATH",
      "nix",
      "shell",
      "nixpkgs#chromium",
      "-c",
      "chromium",
      "--headless=new",
      "--hide-scrollbars",
      `--user-data-dir=${join(tmp, "profile")}`,
      `--window-size=${size},${size}`,
      `--screenshot=${join(out, `${name}.png`)}`,
      `file://${html}`,
    ]);
    if (r.exitCode !== 0) throw new Error(`chromium failed for ${name}`);
    console.log(join(out, `${name}.png`));
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
