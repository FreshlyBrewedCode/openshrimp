// The browser for the screenshots: nix Chromium (headless, a throwaway profile) driven over the
// DevTools protocol, no browser library. Used by shots.ts (the mock) and real-shots.ts (a hub).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export class Cdp {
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

/** Start Chromium on `port` (with `args`), connect to its page; `stop` ends it and its profile. */
export async function launch(
  port: number,
  args: string[] = [],
): Promise<{ cdp: Cdp; stop: () => void }> {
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
      `--remote-debugging-port=${port}`,
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`,
      "--hide-scrollbars",
      "--no-first-run",
      "--font-render-hinting=none",
      ...args,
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
      page = await fetch(`http://127.0.0.1:${port}/json/list`)
        .then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>)
        .then((l) => l.find((t) => t.type === "page"))
        .catch(() => undefined);
    }
    if (!page) throw new Error("Chromium did not come up");
    const cdp = await Cdp.open(page.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    return { cdp, stop };
  } catch (e) {
    stop();
    throw e;
  }
}
