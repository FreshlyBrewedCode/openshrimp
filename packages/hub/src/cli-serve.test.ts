import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectGridId } from "./agents.ts";
import { FakeBrain } from "./brain/fake.ts";
import { serve } from "./server.ts";
import { FakeDevice, hello, waitFor } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The start-up smoke test: the CLI's own `serve` (the code path of `openshrimp serve`) on a
// data dir a previous run filled, started twice, each stopped by its PID. A hub that cannot start
// with the data it wrote (#210: "Cannot access 'brains' before initialization") fails here.
// Temp config, data and state dirs, port 0 on 127.0.0.1; brain.json names both roles over ACP as
// a real hub's does, and no model is ever asked (no device connects to the CLI's hub, the
// assistant gets no sentence).

const cli = join(import.meta.dir, "cli.ts");
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `osh-cli-serve-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};

const PROMPT = `Please find out why the OTA update stalls at 80 percent. ${"Log line. ".repeat(80)}`;

/** `openshrimp serve` in a child process: its URL once the banner is out, and how to stop it. */
async function cliServe(env: Record<string, string>, config: string, data: string) {
  const p = Bun.spawn(
    ["bun", cli, "serve", "--port", "0", "--config-dir", config, "--data-dir", data],
    {
      env: { ...process.env, ...env },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  // Stopped by its PID, whatever happens below.
  cleanups.push(() => {
    if (p.exitCode === null) p.kill("SIGKILL");
  });
  const reader = p.stdout.getReader();
  let out = "";
  // Until the banner's lines this test reads are out whole: the output comes in pieces, and the
  // `data` line follows the `agents` line (reading up to `agents` only failed in CI).
  while (!/\n {2}agents .*\n(.*\n)*? {2}data .*\n/.test(out)) {
    const { value, done } = await reader.read();
    if (done) break;
    out += new TextDecoder().decode(value);
  }
  const url = /on (http:\/\/127\.0\.0\.1:\d+)/.exec(out)?.[1];
  if (!url) {
    const err = await new Response(p.stderr).text();
    throw new Error(`serve did not start (exit ${await p.exited}): ${err}${out}`);
  }
  const stop = async () => {
    p.kill("SIGTERM");
    const code = await p.exited;
    return { code, err: await new Response(p.stderr).text() };
  };
  return { url, out, stop };
}

test("openshrimp serve starts again on the data it wrote, and stops cleanly", async () => {
  const config = temp("config");
  const data = join(temp("data"), "data");
  const env = {
    OPENSHRIMP_CONFIG_DIR: config,
    OPENSHRIMP_DATA_DIR: data,
    OPENSHRIMP_STATE_DIR: temp("state"),
  };
  writeFileSync(
    join(config, "brain.json"),
    JSON.stringify({
      assistant: { acp: { agent: "claude-code", model: "sonnet" } },
      cheap: { acp: { agent: "claude-code", model: "haiku" } },
      agentHeadlineStyle: "Start with a verb.",
    }),
  );
  const { token } = new TokenStore(config).create("claude-code");
  const put = (url: string, id: string, body: Record<string, unknown>) =>
    fetch(`${url}/api/agents/${id}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ project: "openshrimp", state: "working", ...body }),
    });

  // A run with a device and the (fake) cheap model leaves agents with short headlines: one made
  // from a long headline (what broke the start), one from a prompt.
  const seed = serve({
    dev: true,
    port: 0,
    tokens: new TokenStore(config),
    log: () => {},
    version: "test",
    dataDir: data,
    makeBrain: (role) =>
      new FakeBrain(() => (role === "cheap" ? [{ text: "Language: English\nShort one" }] : [])),
  });
  new FakeDevice(seed.hub).send(hello());
  expect(
    (await put(seed.url, "s1", { headline: "Can you look into why the login redirect loops" }))
      .status,
  ).toBe(200);
  expect((await put(seed.url, "s2", { headline: "Fix it", prompt: PROMPT })).status).toBe(200);
  await waitFor(
    () =>
      ["s1", "s2"].every(
        (id) =>
          (
            seed.hub.get(`agent-${id}`)?.spec.elements as Record<
              string,
              { props: { text?: string } }
            >
          )?.headline?.props.text === "Short one",
      ),
    "the short headlines",
  );
  await seed.stop();

  // The CLI's hub starts on that, takes a report with a long prompt through the plugin's API,
  // and stops; then starts again on what it wrote itself; then twice more with the agents in one
  // grid (#215: the setting from the environment), and once more one widget per agent.
  for (const round of [1, 2, 3, 4, 5]) {
    const grid = round === 3 || round === 4;
    const hub = await cliServe(
      { ...env, OPENSHRIMP_AGENTS_VIEW: grid ? "grid" : "each" },
      config,
      data,
    );
    expect(hub.out).toContain(`data    ${data}`);
    if (grid) expect(hub.out).toContain("  view    agents in one grid per project");
    else expect(hub.out).not.toContain("  view ");
    const health = (await (await fetch(`${hub.url}/health`)).json()) as {
      ok: boolean;
      brain: Record<string, string>;
    };
    expect(health).toMatchObject({ ok: true, brain: { assistant: "stopped", cheap: "stopped" } });
    const wanted = await fetch(`${hub.url}/api/agents`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(await wanted.json()).toEqual({ headline: { source: "prompt", promptMax: 8000 } });
    for (const id of ["s1", "s2"]) {
      const s = await fetch(`${hub.url}/api/agents/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect([id, s.status]).toEqual([id, 200]);
      expect((await s.json()).widget).toBe(grid ? projectGridId("openshrimp") : `agent-${id}`);
    }
    const r = await put(hub.url, `round-${round}`, {
      headline: "Please find out why the OTA update…",
      headlineFrom: "prompt",
      prompt: PROMPT,
    });
    expect(r.status).toBe(200);
    const stopped = await hub.stop();
    expect(stopped.code).toBe(0);
    expect(stopped.err).not.toContain("before initialization");
  }
});
