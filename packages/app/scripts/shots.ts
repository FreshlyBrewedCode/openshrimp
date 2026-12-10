// Every screen of the phone app at 390 × 844, light and dark, from the mock: nix Chromium driven
// over the DevTools protocol (no browser library), so a step can tap, type or prod the mock
// (`window.__mock`) before the picture. Then the overview boards (`boards.ts`).
//
//   bun packages/app/scripts/shots.ts <out dir> [name filter]
//
// APP_URL points at a running app (default http://127.0.0.1:7973/app/, `bun run app:dev`);
// CDP_PORT is the browser's debugging port (default 7978).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./cdp.ts";
import { SHOTS_LIST as SHOTS, sleep } from "./shot-list.ts";

const APP = process.env.APP_URL ?? "http://127.0.0.1:7973/app/";
const PORT = Number(process.env.CDP_PORT ?? 7978);
const out = process.argv[2];
const only = process.argv[3];
if (!out) {
  console.error("usage: shots.ts <out dir> [name filter]");
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const { cdp, stop } = await launch(PORT);
try {
  const report: string[] = [];
  for (const theme of ["light", "dark"] as const)
    for (const s of SHOTS) {
      if (only && !s.name.includes(only)) continue;
      if (s.name.startsWith("check-") && theme === "dark") continue;
      const width = s.width ?? 390;
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 844,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await cdp.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-color-scheme", value: theme },
          { name: "prefers-reduced-motion", value: "no-preference" },
        ],
      });
      const q = new URLSearchParams({
        fixture: s.fixture ?? "one",
        latency: "0",
        inset: "54,34",
        freeze: "",
      });
      await cdp.send("Page.navigate", { url: "about:blank" });
      await cdp.send("Page.navigate", { url: `${APP}?${q}#${s.route}` });
      await Bun.sleep(900);
      const js = `(async () => { ${s.rootFont ? `document.documentElement.style.fontSize = "${s.rootFont}px";` : ""} ${s.steps ?? ""} ${sleep(s.wait ?? 150)} return { w: document.documentElement.scrollWidth, title: ${s.name === "check-sw" ? "document.title" : '(document.querySelector("h1")?.textContent ?? "")'} }; })()`;
      const r = await cdp.send<{
        result: { value?: { w: number; title: string } };
        exceptionDetails?: { exception?: { description?: string } };
      }>("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails)
        throw new Error(`${s.name}: ${r.exceptionDetails.exception?.description}`);
      const v = r.result.value!;
      if (v.w > width) report.push(`${s.name} (${theme}): scrolls sideways, ${v.w} > ${width}`);
      if (cdp.errors.length)
        report.push(`${s.name} (${theme}): ${cdp.errors.splice(0).join(" | ")}`);
      const shot = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const file = join(out, `${s.name}-${theme}.png`);
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      console.log(`${file}  ${v.title.replace(/\s+/g, " ")}`);
    }
  cdp.close();
  console.log(
    report.length ? report.join("\n") : "no page scrolls sideways, no errors in the console",
  );
  if (report.length) process.exitCode = 1;
} finally {
  stop();
}
