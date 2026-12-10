import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../../devices.ts";
import { loadLinkKey } from "../../link-key.ts";
import { MemorySecretStore } from "../../secrets/index.ts";
import { serve } from "../../server.ts";
import { TokenStore } from "../../tokens.ts";
import { connectionCommand } from "../cli.ts";
import { oauthSecret, readConnections, type Connection } from "../store.ts";
import { GIVE_UP } from "./cli.ts";
import { serveFakeOAuth } from "./fake-oauth.ts";
import { readSignIn } from "./signin.ts";

// `openshrimp connection login | logout` against a running hub (#137): the sign-in by the
// loopback redirect (the browser on this machine) and by the pasted address (a hub over SSH),
// the callback's guards, `/health` and `connection list`, and logout through the hub.

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const CLIENT = {
  "mcp/fake/client-id": "fake-client",
  "mcp/fake/client-secret": "fake-secret-123456",
};

async function hub() {
  const fake = serveFakeOAuth({ clients: { "fake-client": "fake-secret-123456" } });
  cleanups.push(() => fake.stop());
  const config = mkdtempSync(join(tmpdir(), "osh-login-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-login-data-"));
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  const conn = {
    transport: "http",
    url: fake.mcpUrl,
    headers: {},
    auth: "oauth",
    oauth: { client: "fake" },
    tools: {},
    added: "2026-12-10T00:00:00Z",
  } as Connection;
  writeFileSync(
    join(config, "connections.json"),
    JSON.stringify({ version: 1, connections: { mail: conn } }),
  );
  const secrets = new MemorySecretStore();
  for (const [k, v] of Object.entries(CLIENT)) await secrets.set(k, v);
  const lines: string[] = [];
  const serving = serve({
    port: 0,
    tokens: new TokenStore(config),
    devices: new DeviceStore(config),
    linkKey: loadLinkKey(config),
    dataDir: data,
    builtins: false,
    log: (l) => lines.push(l),
    version: "test",
    secrets,
  });
  cleanups.push(() => serving.stop());
  const out: string[] = [];
  const err: string[] = [];
  const cli = (action: string, args: string[], extra: Record<string, unknown> = {}) =>
    connectionCommand(action, args, {
      configDir: config,
      stateDir: data,
      dataDir: data,
      port: serving.port,
      secrets,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      ...extra,
    });
  const key = readFileSync(join(data, "brain", "say.key"), "utf8").trim();
  return { fake, serving, secrets, lines, out, err, cli, key, config, data };
}

/** The prompt: nothing typed until the sign-in ends another way. */
const silent = (_q: string, signal: AbortSignal) =>
  new Promise<string | null>((resolve) => signal.addEventListener("abort", () => resolve(null)));

describe("connection login", () => {
  test("the browser on this machine: scopes first, the redirect lands on the hub, the CLI sees it", async () => {
    const t = await hub();
    let opened = "";
    const code = await t.cli("login", ["mail"], {
      login: {
        ask: silent,
        // The "browser": consents at the fake and follows the redirect to the hub's callback.
        openBrowser: (url: string) => {
          opened = url;
          void t.fake.authorize(url).then(async (back) => {
            const page = await fetch(back);
            expect(page.status).toBe(200);
            expect(await page.text()).toContain("Signed in to mail");
          });
          return true;
        },
      },
    });
    expect(t.err).toEqual([]);
    expect(code).toBe(0);
    expect(t.out[0]).toBe("Signing in to mail (with your registered client).");
    expect(t.out.slice(1, 4)).toEqual([
      "It asks for:",
      "  mail.read  (the hub has no words for this one)",
      "  mail.send  (the hub has no words for this one)",
    ]);
    expect(t.out).toContain("Your browser opens this address (if it did not, open it yourself):");
    expect(t.out).toContain(opened);
    expect(t.out).toContain("Signed in to mail.");
    // The redirect is the hub's own loopback address.
    expect(new URL(opened).searchParams.get("redirect_uri")).toBe(
      `${t.serving.url}/oauth/callback`,
    );
    expect((await readSignIn(t.secrets, "mail"))?.refresh).toBeTruthy();
    // /health on this machine says so; the log has no token.
    const health = (await (await fetch(`${t.serving.url}/health`)).json()) as { signIns: unknown };
    expect(health.signIns).toEqual({ mail: "signed in" });
    const s = (await readSignIn(t.secrets, "mail"))!;
    expect(t.lines.join("\n")).not.toContain(s.access!);
    expect(t.lines.join("\n")).not.toContain(s.refresh!);
    // connection list shows it.
    t.out.length = 0;
    expect(await t.cli("list", [])).toBe(0);
    expect(t.out.find((l) => l.startsWith("  sign-in"))).toMatch(
      /^ {2}sign-in {2}signed in \(client fake\), this token until \d\d:\d\d UTC, renews by itself$/,
    );
  });

  test("a hub over SSH: no browser, the address printed, the final address pasted (not echoed)", async () => {
    const t = await hub();
    let printed = "";
    const code = await t.cli("login", ["mail"], {
      noBrowser: true,
      login: {
        openBrowser: () => {
          throw new Error("no browser here");
        },
        // The person opens the printed address elsewhere and pastes where the browser ended.
        ask: async () => {
          printed = t.out.find((l) => l.startsWith(t.fake.asUrl))!;
          return t.fake.authorize(printed);
        },
      },
    });
    expect(t.err).toEqual([]);
    expect(code).toBe(0);
    expect(t.out).toContain("Open this address in a browser (on any machine):");
    expect(t.out.some((l) => l.includes("which may not load there: copy that whole address"))).toBe(
      true,
    );
    expect(t.out).toContain("Signed in to mail.");
    expect(t.out.some((l) => /^\(received \d+ characters\)$/.test(l))).toBe(true);
    // The pasted address (with its code) is not printed back.
    expect(t.out.join("\n")).not.toContain("code=");
    expect(await t.secrets.get(oauthSecret("mail"))).not.toBeNull();
  });

  test("Ctrl-C gives up: nothing is stored, the sign-in no longer waits", async () => {
    const t = await hub();
    let address = "";
    const code = await t.cli("login", ["mail"], {
      noBrowser: true,
      login: {
        ask: async () => {
          address = t.out.find((l) => l.startsWith(t.fake.asUrl))!;
          return GIVE_UP;
        },
      },
    });
    expect(code).toBe(1);
    expect(t.err).toEqual(["openshrimp: given up; nothing was stored"]);
    // The browser comes back late: the hub has nothing waiting for it.
    const back = await t.fake.authorize(address);
    const page = await fetch(back);
    expect(page.status).toBe(400);
    expect(await page.text()).toContain("No sign-in is waiting for this");
    expect(await readSignIn(t.secrets, "mail")).toBeNull();
  });

  test("the callback: from this machine only, one use; the API needs the local key", async () => {
    const t = await hub();
    const start = await fetch(`${t.serving.url}/api/connections/mail/login`, {
      method: "POST",
      headers: { Authorization: `Bearer ${t.key}` },
      body: "{}",
    });
    const started = (await start.json()) as { id: string; authorizationUrl: string };
    const back = await t.fake.authorize(started.authorizationUrl);
    // Through a proxy (tailscale serve): refused, even with a loopback Host.
    const proxied = await fetch(back, { headers: { "X-Forwarded-For": "100.64.0.9" } });
    expect(proxied.status).toBe(403);
    expect(await readSignIn(t.secrets, "mail")).toBeNull();
    // From this machine: signed in; the same address again: nothing waits for it.
    expect((await fetch(back)).status).toBe(200);
    const again = await fetch(back);
    expect(again.status).toBe(400);
    expect((await readSignIn(t.secrets, "mail"))?.access).toBeTruthy();
    // The CLI's wait sees it ended.
    const wait = await fetch(`${t.serving.url}/api/connections/mail/login/${started.id}`, {
      headers: { Authorization: `Bearer ${t.key}` },
    });
    expect(await wait.json()).toEqual({ state: "done", text: "Signed in to mail." });
    // Without the key, or through a proxy with it: refused.
    expect(
      (await fetch(`${t.serving.url}/api/connections/mail/login`, { method: "POST" })).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${t.serving.url}/api/connections/mail/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${t.key}`, Forwarded: "for=100.64.0.9" },
        })
      ).status,
    ).toBe(403);
  });

  test("a connection that does not sign in, or no hub running, says what to do", async () => {
    const t = await hub();
    expect(await t.cli("login", ["nope"])).toBe(1);
    expect(t.err.pop()).toBe('openshrimp: no connection "nope"');
    rmSync(join(t.data, "brain", "say.key"));
    expect(await t.cli("login", ["mail"])).toBe(1);
    expect(t.err.pop()).toContain("no running hub with this data dir");
  });
});

describe("connection add, list and logout", () => {
  test("add --oauth-client: says which secrets to keep and to sign in; list says not signed in", async () => {
    const t = await hub();
    await t.secrets.remove("mcp/fake/client-secret");
    expect(
      await t.cli("add", ["cal"], {
        url: t.fake.mcpUrl,
        oauthClient: "fake",
        scopes: ["cal.read cal.write"],
      }),
    ).toBe(0);
    expect(t.out).toContain(
      "Keep the client's id and secret first: openshrimp secret set mcp/fake/client-secret",
    );
    expect(t.out).toContain("Then sign in: openshrimp connection login cal");
    // The tool list reads before signing in (as Google's does).
    expect(t.out).toContain("3 tools:");
    expect(readConnections(t.config).connections.cal).toMatchObject({
      auth: "oauth",
      oauth: { client: "fake", scopes: ["cal.read", "cal.write"] },
    });
    t.out.length = 0;
    await t.cli("list", []);
    expect(t.out).toContain(
      "  sign-in  not signed in (client fake): openshrimp connection login cal",
    );
    expect(t.out).toContain(
      "  secrets  mcp/fake/client-id (set), mcp/fake/client-secret (MISSING)",
    );
    // Flags that don't go together.
    expect(
      await t.cli("add", ["x"], { url: t.fake.mcpUrl, oauth: true, bearer: "mcp/x/key" }),
    ).toBe(1);
    expect(await t.cli("add", ["y"], { url: t.fake.mcpUrl, scopes: ["a"] })).toBe(1);
    expect(await t.cli("add", ["z"], { command: "/bin/true", oauth: true })).toBe(1);
  });

  test("logout through the hub revokes and removes; a sign-in that stopped working shows in list and /health", async () => {
    const t = await hub();
    await t.cli("login", ["mail"], {
      noBrowser: true,
      login: { ask: async () => t.fake.authorize(t.out.find((l) => l.startsWith(t.fake.asUrl))!) },
    });
    // The server refuses renewals; the next call finds out.
    t.fake.revokeRefresh();
    t.fake.expireAccess();
    const r = await t.serving.connections.handle("connection_call", {
      connection: "mail",
      tool: "list_unread",
    });
    expect(r?.isError).toBe(true);
    const health = (await (await fetch(`${t.serving.url}/health`)).json()) as { signIns: unknown };
    expect(health.signIns).toEqual({ mail: "sign in again" });
    t.out.length = 0;
    await t.cli("list", []);
    expect(t.out.find((l) => l.startsWith("  sign-in"))).toContain(
      "SIGN IN AGAIN: the server refused to renew it: invalid_grant",
    );
    // Sign in again, then out.
    t.out.length = 0;
    await t.cli("login", ["mail"], {
      noBrowser: true,
      login: { ask: async () => t.fake.authorize(t.out.find((l) => l.startsWith(t.fake.asUrl))!) },
    });
    const s = (await readSignIn(t.secrets, "mail"))!;
    t.out.length = 0;
    expect(await t.cli("logout", ["mail"])).toBe(0);
    expect(t.out).toEqual([
      "Signed out of mail: the sign-in was revoked at the server and removed here.",
    ]);
    expect(t.fake.state.revoked).toContain(s.refresh!);
    expect(await t.secrets.get(oauthSecret("mail"))).toBeNull();
    const after = (await (await fetch(`${t.serving.url}/health`)).json()) as { signIns: unknown };
    expect(after.signIns).toEqual({ mail: "not signed in" });
    // remove of a signed-in one signs out first.
    await t.cli("login", ["mail"], {
      noBrowser: true,
      login: { ask: async () => t.fake.authorize(t.out.find((l) => l.startsWith(t.fake.asUrl))!) },
    });
    const n = t.fake.state.revoked.length;
    expect(await t.cli("remove", ["mail"])).toBe(0);
    expect(t.fake.state.revoked.length).toBe(n + 1);
    expect(await t.secrets.get(oauthSecret("mail"))).toBeNull();
  });
});
