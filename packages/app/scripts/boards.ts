// The overview boards from the screenshots of shots.ts: every screen in light, every screen in
// dark, and the checks (the narrowest phone, larger text), each phone in a frame with a status
// bar drawn over the safe area the shots leave for it, as the round's boards draw phones.
//
//   bun packages/app/scripts/boards.ts <shots dir>      → <shots dir>/App{Light,Dark,Checks}.png
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SHOTS_LIST } from "./shot-list.ts";

const dir = resolve(process.argv[2] ?? "");
if (!process.argv[2]) {
  console.error("usage: boards.ts <shots dir>");
  process.exit(1);
}

const W = 1440;
const COLS = 4;
const PHONE = 300; // 390 at about three quarters
const scale = PHONE / 390;
const ph = Math.round(844 * scale);

const frame = (file: string, caption: string, dark: boolean, width = 390) => {
  const w = Math.round(width * scale);
  const ink = dark ? "#F4EFE8" : "#000";
  return `<figure style="margin:0;width:${PHONE}px">
  <div style="position:relative;width:${w}px;height:${ph}px;border-radius:44px;overflow:hidden;box-shadow:0 0 0 8px #0a0a0b;margin:8px">
    <img src="${file}" style="width:${w}px;height:${ph}px;display:block">
    <div style="position:absolute;left:0;right:0;top:0;height:40px;font:600 13px/16px Inter,system-ui,sans-serif;color:${ink}">
      <span style="position:absolute;left:34px;top:15px">9:41</span>
      <span style="position:absolute;left:${w / 2 - 47}px;top:8px;width:94px;height:27px;border-radius:14px;background:#000"></span>
    </div>
  </div>
  <figcaption style="font:500 15px/20px 'Space Grotesk',system-ui,sans-serif;color:#3a3734;margin:14px 8px 0">${caption}</figcaption>
</figure>`;
};

function board(name: string, title: string, sub: string, items: string[]) {
  const rows = Math.ceil(items.length / COLS);
  const height = 190 + rows * (ph + 80);
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#E9E6E1;font-family:'Space Grotesk',system-ui,sans-serif}</style>
<div style="padding:44px 56px 0"><div style="font:700 13px/16px system-ui,sans-serif;letter-spacing:.12em;color:#C9502C">TASK #153 · THE PHONE APP · FROM THE MOCK</div>
<div style="font:700 44px/50px 'Space Grotesk',system-ui,sans-serif;margin-top:6px">${title}</div>
<div style="font:500 17px/24px system-ui,sans-serif;color:#3a3734;margin-top:6px;max-width:1100px">${sub}</div></div>
<div style="display:grid;grid-template-columns:repeat(${COLS},${PHONE + 16}px);gap:28px 30px;padding:34px 56px 40px">${items.join("")}</div>`;
  const page = join(dir, `${name}.html`);
  writeFileSync(page, html);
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
    "--allow-file-access-from-files",
    `--user-data-dir=${join(dir, ".profile")}`,
    `--window-size=${W},${height}`,
    `--screenshot=${join(dir, `${name}.png`)}`,
    `file://${page}`,
  ]);
  rmSync(page);
  if (r.exitCode !== 0) throw new Error(`chromium failed for ${name}`);
  console.log(join(dir, `${name}.png`));
}

const frames = (theme: "light" | "dark") =>
  SHOTS_LIST.filter(
    (s) => !s.name.startsWith("check-") && existsSync(join(dir, `${s.name}-${theme}.png`)),
  ).map((s) => frame(`${s.name}-${theme}.png`, s.caption, theme === "dark"));

board(
  "AppLight",
  "The phone app, light",
  "Every screen at 390 × 844 from the mock, drawn by the app itself (React, the shared tokens, the lab's renderer for the shrimp's screens). Status bar drawn over the safe area.",
  frames("light"),
);
board(
  "AppDark",
  "The phone app, dark",
  "The same screens with the phone set to dark.",
  frames("dark"),
);
board(
  "AppChecks",
  "Checks: 360 wide, larger text",
  "The narrowest phone (360) and the root text at 20 px instead of 16 (the phone's larger-text setting): nothing scrolls sideways, panes grow.",
  SHOTS_LIST.filter(
    (s) =>
      s.name.startsWith("check-") &&
      s.name !== "check-sw" &&
      existsSync(join(dir, `${s.name}-light.png`)),
  ).map((s) => frame(`${s.name}-light.png`, s.caption, false, s.width ?? 390)),
);
rmSync(join(dir, ".profile"), { recursive: true, force: true });
