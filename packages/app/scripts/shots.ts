// Every screen of the phone app at 390 × 844, light and dark, from the mock: nix Chromium driven
// over the DevTools protocol (no browser library), so a step can tap, type or prod the mock
// (`window.__mock`) before the picture. Then the overview boards (`boards.ts`).
//
//   bun packages/app/scripts/shots.ts <out dir> [name filter]
//
// APP_URL points at a running app (default http://127.0.0.1:7973/app/, `bun run app:dev`);
// CDP_PORT is the browser's debugging port (default 7978).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

// ---- the browser -----------------------------------------------------------------------------------

class Cdp {
  private id = 0;
  private waiting = new Map<
    number,
    (v: { result?: unknown; error?: { message: string } }) => void
  >();
  /** Errors the page logged (a refused script or style under the CSP, an exception). */
  errors: string[] = [];
  private constructor(private ws: WebSocket) {
    ws.onmessage = (m) => {
      const msg = JSON.parse(String(m.data)) as {
        id?: number;
        method?: string;
        params?: {
          entry?: { level: string; text: string };
          exceptionDetails?: { exception?: { description?: string }; text?: string };
        };
        result?: unknown;
        error?: { message: string };
      };
      if (msg.id !== undefined) this.waiting.get(msg.id)?.(msg);
      if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error")
        this.errors.push(msg.params.entry.text);
      if (msg.method === "Runtime.exceptionThrown")
        this.errors.push(
          msg.params?.exceptionDetails?.exception?.description ??
            msg.params?.exceptionDetails?.text ??
            "exception",
        );
    };
  }
  static open(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => resolve(new Cdp(ws));
      ws.onerror = reject;
    });
  }
  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.waiting.set(id, (m) =>
        m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result as T),
      ),
    );
  }
  close() {
    this.ws.close();
  }
}

const profile = mkdtempSync(join(tmpdir(), "app-shots-"));
const browser = Bun.spawn(
  [
    "env",
    "-u",
    "LD_LIBRARY_PATH",
    "nix",
    "shell",
    "nixpkgs#chromium",
    "-c",
    "chromium",
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    "--remote-debugging-address=127.0.0.1",
    `--user-data-dir=${profile}`,
    "--hide-scrollbars",
    "--no-first-run",
    "--font-render-hinting=none",
    "about:blank",
  ],
  { stdout: "ignore", stderr: "ignore" },
);
const stop = () => {
  browser.kill();
  rmSync(profile, { recursive: true, force: true });
};

try {
  let page: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 60 && !page; i++) {
    await Bun.sleep(500);
    page = await fetch(`http://127.0.0.1:${PORT}/json/list`)
      .then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>)
      .then((l) => l.find((t) => t.type === "page"))
      .catch(() => undefined);
  }
  if (!page) throw new Error("Chromium did not come up");
  const cdp = await Cdp.open(page.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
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
