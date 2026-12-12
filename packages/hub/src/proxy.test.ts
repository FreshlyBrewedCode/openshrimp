import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowedHosts } from "./config.ts";
import { isLoopbackHost, isLoopbackOrigin, serve, type Serving } from "./server.ts";
import { LAB_CSP } from "./static.ts";
import { TokenStore } from "./tokens.ts";

// Opting in to a reverse proxy's host name (`--allow-host`), and serving the built lab. Real
// hub on a free port, a temp dir for tokens and for a fake lab build.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "openshrimp-proxy-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function start(
  opts: { allowHosts?: string[]; labDir?: string; appDir?: string; appPlainHttp?: boolean } = {},
) {
  const lines: string[] = [];
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(tempDir()),
    log: (l) => lines.push(l),
    ...opts,
  });
  cleanups.push(() => serving.stop());
  return { serving, lines };
}

/** A raw HTTP request with any Host header (fetch won't let a client lie about it). */
function raw(port: number, path: string, headers: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    const lines = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`);
    const socket = connect(port, "127.0.0.1", () =>
      socket.write(`GET ${path} HTTP/1.1\r\n${lines.join("")}Connection: close\r\n\r\n`),
    );
    socket.on("data", (c) => (data += c.toString()));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
}

const status = (response: string) => response.split("\r\n")[0]!;
const PROXY = "device.example.ts.net";

describe("--allow-host", () => {
  test("off by default: a proxy's host name is refused, loopback works", async () => {
    const { serving, lines } = start();
    expect(status(await raw(serving.port, "/health", { Host: PROXY }))).toContain("403");
    expect(status(await raw(serving.port, "/health", { Host: "localhost:7970" }))).toContain("200");
    expect(lines.filter((l) => l.includes("WARNING: --allow-host"))).toEqual([]);
  });

  test("an allowed host passes Host and Origin; others still don't", async () => {
    const { serving, lines } = start({ allowHosts: [PROXY] });
    const port = serving.port;
    expect(status(await raw(port, "/health", { Host: PROXY }))).toContain("200");
    expect(status(await raw(port, "/health", { Host: PROXY.toUpperCase() }))).toContain("200");
    expect(
      status(await raw(port, "/health", { Host: PROXY, Origin: `https://${PROXY}` })),
    ).toContain("200");
    // Other names, other origins, a name that merely contains the allowed one.
    expect(status(await raw(port, "/health", { Host: "attacker.example" }))).toContain("403");
    expect(status(await raw(port, "/health", { Host: `evil.${PROXY}.example` }))).toContain("403");
    expect(status(await raw(port, "/health", { Host: `x.${PROXY}` }))).toContain("403");
    expect(
      status(await raw(port, "/health", { Host: PROXY, Origin: "https://attacker.example" })),
    ).toContain("403");
    // The warning says what is open.
    const warning = lines.find((l) => l.includes("WARNING: --allow-host"))!;
    expect(warning).toContain(PROXY);
    expect(warning).toContain("unpaired simulator");
  });

  test("a device socket from the allowed origin connects; the hub still binds loopback only", async () => {
    const { serving } = start({ allowHosts: [PROXY] });
    const ws = new WebSocket(`ws://127.0.0.1:${serving.port}/device`, {
      headers: { Host: PROXY, Origin: `https://${PROXY}` },
    } as never);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("refused"));
    });
    ws.close();
    expect(serving.url).toContain("127.0.0.1");
  });

  test("the checks themselves", () => {
    expect(isLoopbackHost(`${PROXY}:443`, [PROXY])).toBe(true);
    expect(isLoopbackHost(PROXY)).toBe(false);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackOrigin(`https://${PROXY}`, [PROXY])).toBe(true);
    expect(isLoopbackOrigin(`https://${PROXY}`)).toBe(false);
    expect(isLoopbackOrigin(null)).toBe(true);
  });

  test("allowedHosts: flags and env, names only", () => {
    expect(
      allowedHosts(["Device.Example.ts.net", "a.example"], {
        OPENSHRIMP_ALLOW_HOSTS: "b.example, a.example,",
      }),
    ).toEqual(["device.example.ts.net", "a.example", "b.example"]);
    expect(allowedHosts([], {})).toEqual([]);
    for (const bad of [
      "https://x.example",
      "x.example:443",
      "x.example/path",
      "*.example",
      "-x.example",
      "a b",
    ])
      expect(() => allowedHosts([bad], {})).toThrow("not a host name");
  });
});

describe("serving the lab", () => {
  function lab() {
    const dir = tempDir();
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>lab</title>");
    writeFileSync(join(dir, "assets", "app-abc123.js"), "console.log(1)");
    writeFileSync(join(dir, "secret.txt"), "in the lab dir");
    const outside = join(dir, "..", `outside-${Date.now()}.txt`);
    writeFileSync(outside, "outside the lab dir");
    cleanups.push(() => rmSync(outside, { force: true }));
    return { dir, outside };
  }

  test("index.html at /, assets with long caching, nothing outside the directory", async () => {
    const { dir, outside } = lab();
    const { serving } = start({ labDir: dir });
    expect(serving.labServed).toBe(true);
    const root = await fetch(`${serving.url}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get("content-type")).toContain("text/html");
    expect(root.headers.get("cache-control")).toBe("no-cache");
    expect(await root.text()).toContain("<title>lab</title>");
    const js = await fetch(`${serving.url}/assets/app-abc123.js`);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${serving.url}/nope.js`)).status).toBe(404);
    expect((await fetch(`${serving.url}/assets/`)).status).toBe(404);
    // Traversal, raw (fetch would normalise the dots away) and encoded.
    const name = outside.split("/").pop()!;
    expect(status(await raw(serving.port, `/../${name}`, { Host: "localhost" }))).toContain("404");
    expect(status(await raw(serving.port, `/%2e%2e/${name}`, { Host: "localhost" }))).toContain(
      "404",
    );
    expect(
      status(await raw(serving.port, `/assets/..%2f..%2f${name}`, { Host: "localhost" })),
    ).toContain("404");
  });

  test("the API and the device socket still win over files; /health says it is a hub", async () => {
    const { serving } = start({ labDir: lab().dir });
    const health = (await (await fetch(`${serving.url}/health`)).json()) as Record<string, unknown>;
    expect(health).toMatchObject({ ok: true, service: "openshrimp-hub" });
    expect((await fetch(`${serving.url}/mcp`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${serving.url}/device`)).status).toBe(426);
  });

  test("without a build nothing is served and the hub says so", async () => {
    const { serving } = start({ labDir: join(tempDir(), "missing") });
    expect(serving.labServed).toBe(false);
    expect((await fetch(`${serving.url}/`)).status).toBe(404);
    expect(start().serving.labServed).toBe(false);
  });

  test("the lab carries a policy that runs its own scripts only (it shares the app's origin)", async () => {
    const { serving } = start({ labDir: lab().dir });
    const page = await fetch(`${serving.url}/`);
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("a page served from the lab is subject to the same host checks", async () => {
    const { serving } = start({ labDir: lab().dir });
    expect(status(await raw(serving.port, "/", { Host: "attacker.example" }))).toContain("403");
  });
});

describe("serving the phone app", () => {
  function app() {
    const dir = tempDir();
    mkdirSync(join(dir, "assets"));
    mkdirSync(join(dir, "icons"));
    writeFileSync(join(dir, "index.html"), "<!doctype html><title>app</title>");
    writeFileSync(join(dir, "assets", "index-abc123.js"), "console.log(1)");
    writeFileSync(join(dir, "sw.js"), "self.x = 1");
    writeFileSync(join(dir, "manifest.webmanifest"), "{}");
    return dir;
  }

  test("under /app/ with the strict policy; the lab stays at /", async () => {
    const lab = tempDir();
    writeFileSync(join(lab, "index.html"), "<!doctype html><title>lab</title>");
    const { serving } = start({ appDir: app(), labDir: lab });
    expect(serving.appServed).toBe(true);
    const page = await fetch(`${serving.url}/app/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>app</title>");
    const csp = page.headers.get("content-security-policy")!;
    for (const d of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ])
      expect(csp).toContain(d);
    expect(csp).not.toContain("unsafe-inline");
    // WebAssembly for the link may compile; `eval` may not.
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/ 'unsafe-eval'/);
    // The link's WebSocket on the page's own origin (older Safari does not count it as 'self').
    expect(csp).toContain(`connect-src 'self' ws://127.0.0.1:${serving.port}`);
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    expect(page.headers.get("cache-control")).toBe("no-cache");
    const js = await fetch(`${serving.url}/app/assets/index-abc123.js`);
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect(js.headers.get("content-security-policy")).toBe(csp);
    // The service worker: no-cache, and never a wider scope than /app/.
    const sw = await fetch(`${serving.url}/app/sw.js`);
    expect(sw.status).toBe(200);
    expect(sw.headers.get("content-type")).toContain("javascript");
    expect(sw.headers.get("cache-control")).toBe("no-cache");
    expect(sw.headers.get("service-worker-allowed")).toBeNull();
    // /app is sent to /app/; the lab keeps its own, looser policy (scripts only: LAB_CSP).
    const bare = await fetch(`${serving.url}/app`, { redirect: "manual" });
    expect(bare.status).toBe(308);
    expect(bare.headers.get("location")).toBe("/app/");
    const root = await fetch(`${serving.url}/`);
    expect(await root.text()).toContain("<title>lab</title>");
    expect(root.headers.get("content-security-policy")).toBe(LAB_CSP);
  });

  test("nothing outside its directory; unknown files are a 404 under the same policy", async () => {
    const dir = app();
    const { serving } = start({ appDir: dir });
    const missing = await fetch(`${serving.url}/app/nope.js`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(
      status(await raw(serving.port, "/app/%2e%2e/%2e%2e/package.json", { Host: "localhost" })),
    ).toContain("404");
    expect(
      status(await raw(serving.port, "/app/../app/index.html", { Host: "attacker.example" })),
    ).toContain("403");
  });

  test("refused on plain HTTP away from this machine; HTTPS through the proxy and loopback work", async () => {
    const { serving } = start({ appDir: app(), allowHosts: [PROXY] });
    const port = serving.port;
    // tailscale serve: HTTPS, its headers say so.
    const https = await raw(port, "/app/", {
      Host: PROXY,
      "X-Forwarded-For": "100.64.0.7",
      "X-Forwarded-Proto": "https",
    });
    expect(status(https)).toContain("200");
    expect(https).toContain(`connect-src 'self' wss://${PROXY}`);
    expect(
      status(await raw(port, "/app/", { Host: PROXY, Forwarded: "for=100.64.0.7;proto=https" })),
    ).toContain("200");
    // The same name over plain HTTP (or a proxy that says nothing): the page that says why.
    const plain = await raw(port, "/app/", {
      Host: PROXY,
      "X-Forwarded-For": "192.0.2.7",
      "X-Forwarded-Proto": "http",
    });
    expect(status(plain)).toContain("403");
    expect(plain).toContain("This address isn't secure");
    expect(status(await raw(port, "/app/assets/index-abc123.js", { Host: PROXY }))).toContain(
      "403",
    );
    // Loopback is a secure context: the lab, the device path and the app all work there.
    expect(status(await raw(port, "/app/", { Host: "localhost" }))).toContain("200");
    expect(status(await raw(port, "/health", { Host: PROXY }))).toContain("200");
  });

  test("--app-plain-http serves it on plain HTTP too", async () => {
    const { serving } = start({ appDir: app(), allowHosts: [PROXY], appPlainHttp: true });
    expect(
      status(await raw(serving.port, "/app/", { Host: PROXY, "X-Forwarded-Proto": "http" })),
    ).toContain("200");
  });

  test("without a build /app/ says how to build it, and the API still answers", async () => {
    const { serving } = start({ appDir: join(tempDir(), "missing") });
    expect(serving.appServed).toBe(false);
    const r = await fetch(`${serving.url}/app/`);
    expect(r.status).toBe(404);
    expect(((await r.json()) as { error: string }).error).toContain("bun run app:build");
    expect((await fetch(`${serving.url}/health`)).status).toBe(200);
  });
});

describe("the CLI", () => {
  const cli = join(import.meta.dir, "cli.ts");

  async function serveWith(args: string[], env: Record<string, string> = {}) {
    const p = Bun.spawn(
      [
        "bun",
        cli,
        "serve",
        "--port",
        "0",
        "--config-dir",
        tempDir(),
        "--data-dir",
        tempDir(),
        ...args,
      ],
      {
        stdout: "pipe",
        env: {
          ...process.env,
          OPENSHRIMP_ALLOW_HOSTS: "",
          OPENSHRIMP_LAB_DIR: join(tempDir(), "none"),
          ...env,
        },
      },
    );
    cleanups.push(() => p.kill("SIGTERM"));
    const reader = p.stdout.getReader();
    let out = "";
    while (!/agents /.test(out)) {
      const { value, done } = await reader.read();
      if (done) break;
      out += new TextDecoder().decode(value);
    }
    return { out, port: Number(/127\.0\.0\.1:(\d+)/.exec(out)![1]) };
  }

  test("--allow-host and the env var are repeatable and warn at start", async () => {
    const a = await serveWith(["--allow-host", PROXY, "--allow-host", "other.example"]);
    expect(a.out).toContain(`WARNING: --allow-host ${PROXY}`);
    expect(a.out).toContain("WARNING: --allow-host other.example");
    expect(status(await raw(a.port, "/health", { Host: PROXY }))).toContain("200");
    const b = await serveWith([], { OPENSHRIMP_ALLOW_HOSTS: PROXY });
    expect(status(await raw(b.port, "/health", { Host: PROXY }))).toContain("200");
    const c = await serveWith([]);
    expect(c.out).not.toContain("WARNING");
    expect(c.out).toContain("lab     not built");
    expect(status(await raw(c.port, "/health", { Host: PROXY }))).toContain("403");
  });

  test("a bad host name stops the hub with a message", () => {
    const p = Bun.spawnSync([
      "bun",
      cli,
      "serve",
      "--port",
      "0",
      "--config-dir",
      tempDir(),
      "--data-dir",
      tempDir(),
      "--allow-host",
      "https://x.example",
    ]);
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain("not a host name");
  });
});
