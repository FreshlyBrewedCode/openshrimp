import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AcpBrain, approvalTool, redact, type AcpBrainOptions } from "./acp.ts";
import type { BrainEvent } from "./brain.ts";

// The real ACP client (acp.ts) against a fake ACP agent over stdio (test-acp-agent.ts).

const AGENT = join(import.meta.dir, "test-acp-agent.ts");
const TOKEN = "osh_brain_test";
let dirs: string[] = [];
let brains: AcpBrain[] = [];

afterEach(async () => {
  await Promise.all(brains.map((b) => b.stop()));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
  brains = [];
});

function setup(
  scenario: Record<string, unknown> = {},
  opts: { dir?: string; timeout?: number; brain?: Partial<AcpBrainOptions> } = {},
) {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "osh-acp-"));
  if (!opts.dir) dirs.push(dir);
  const logFile = join(dir, "agent.jsonl");
  const lines: string[] = [];
  const brain = new AcpBrain({
    dir: join(dir, "brain"),
    role: "assistant",
    instructions: "be a shrimp",
    mcp: () => ({ url: "http://127.0.0.1:1/mcp", token: TOKEN }),
    allowedTools: ["list"],
    command: [process.execPath, AGENT],
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      FAKE_ACP: JSON.stringify(scenario),
      FAKE_ACP_LOG: logFile,
      CLAUDECODE: "1",
      CLAUDE_CODE_ENTRYPOINT: "cli",
      ANTHROPIC_API_KEY: "sk-test-not-real",
      OPENSHRIMP_TOKEN: "x",
    },
    log: (l) => lines.push(l),
    approvalTimeoutMs: opts.timeout,
    startTimeoutMs: 15_000,
    ...opts.brain,
  });
  brains.push(brain);
  const agentLog = () =>
    existsSync(logFile)
      ? readFileSync(logFile, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, any>)
      : [];
  return { dir, brain, lines, agentLog };
}

async function collect(
  it: AsyncIterable<BrainEvent>,
  onEvent?: (e: BrainEvent) => void,
): Promise<BrainEvent[]> {
  const out: BrainEvent[] = [];
  for await (const e of it) {
    out.push(e);
    onEvent?.(e);
  }
  return out;
}
async function until(what: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!what()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await Bun.sleep(10);
  }
}
const end = (events: BrainEvent[]) => events.at(-1) as Extract<BrainEvent, { type: "end" }>;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("AcpBrain", () => {
  test("the agent's stderr (it reaches the hub's log) never carries the hub's tokens", () => {
    expect(redact('mcp: {"Authorization":"Bearer osh_brain_AbC-12_x"} osh_say_k9')).toBe(
      'mcp: {"Authorization":"Bearer osh_brain_[redacted]"} osh_say_[redacted]',
    );
  });

  test("a turn: a new lean, fenced session, its events, the session kept", async () => {
    const { dir, brain, agentLog } = setup();
    expect(brain.status().state).toBe("stopped");
    const events = await collect(brain.send("hello"));
    expect(events).toEqual([
      { type: "usage", contextTokens: 2000, windowTokens: 1_000_000 },
      { type: "text", text: "Hi there" },
      { type: "tool", id: "t1", name: "mcp__openshrimp__list", status: "pending", input: {} },
      { type: "tool", id: "t1", name: "mcp__openshrimp__list", status: "done" },
      { type: "end", reason: "end_turn" },
    ]);
    const st = brain.status();
    expect(st.state).toBe("ready");
    expect(st.sessionId).toStartWith("fake-");
    expect(brain.storedSession()).toBe(st.sessionId);

    const log = agentLog();
    const started = log.find((l) => l.started)!;
    expect(started.cwd).toBe(join(dir, "brain", "assistant"));
    // A parent Claude Code's markers are gone; an API key passes through untouched.
    expect(started.env).toEqual({
      CLAUDECODE: null,
      CLAUDE_CODE_ENTRYPOINT: null,
      ANTHROPIC_API_KEY: "set",
    });
    const created = log.find((l) => l.method === "session/new")!.params;
    expect(created.cwd).toBe(join(dir, "brain", "assistant"));
    expect(created.mcpServers).toEqual([
      {
        type: "http",
        name: "openshrimp",
        url: "http://127.0.0.1:1/mcp",
        headers: [{ name: "Authorization", value: `Bearer ${TOKEN}` }],
      },
    ]);
    expect(created.systemPrompt).toEqual({
      mode: "override",
      content: [{ type: "text", text: "be a shrimp" }],
    });
    expect(created._meta.claudeCode.options).toEqual({
      settingSources: [],
      plugins: [],
      strictMcpConfig: true,
      settings: {
        disableClaudeAiConnectors: true,
        syncClaudeAiPlugins: false,
        syncClaudeAiSkills: false,
        disableAutoMode: "disable",
        permissions: { disableBypassPermissionsMode: "disable" },
      },
      allowDangerouslySkipPermissions: false,
      skills: [],
      tools: [],
      allowedTools: ["mcp__openshrimp__list"],
    });
    expect(created._meta.claudeCode.emitRawSDKMessages).toEqual([
      { type: "system", subtype: "init" },
      { type: "system", subtype: "session_state_changed" },
    ]);
    const set = log.find((l) => l.method === "session/set_config_option")!.params;
    expect(set).toMatchObject({ configId: "mode", value: "default" });
    expect(brain.lastInit?.tools).toEqual(["mcp__openshrimp__list", "mcp__openshrimp__show"]);
  });

  test("after a restart the kept session is resumed, and checked again", async () => {
    const first = setup();
    await collect(first.brain.send("hello"));
    const id = first.brain.status().sessionId!;
    await first.brain.stop();
    expect(first.brain.status().state).toBe("stopped");

    const again = setup({}, { dir: first.dir });
    const events = await collect(again.brain.send("hello"));
    expect(end(events).reason).toBe("end_turn");
    expect(again.brain.status().sessionId).toBe(id);
    const log = again.agentLog();
    const resumes = log.filter((l) => l.method === "session/resume");
    expect(resumes).toHaveLength(1);
    expect(resumes[0]!.params.sessionId).toBe(id);
    expect(resumes[0]!.params._meta.claudeCode.options.tools).toEqual([]);
    // One session/new from the first run only; the mode is set after the resume too.
    expect(log.filter((l) => l.method === "session/new")).toHaveLength(1);
    expect(log.filter((l) => l.method === "session/set_config_option")).toHaveLength(2);
  });

  test("a resume that fails opens a new session and keeps that one", async () => {
    const first = setup();
    await collect(first.brain.send("hello"));
    const old = first.brain.status().sessionId!;
    await first.brain.stop();
    const again = setup({ resumeFails: true }, { dir: first.dir });
    expect(end(await collect(again.brain.send("hello"))).reason).toBe("end_turn");
    const now = again.brain.status().sessionId!;
    expect(now).not.toBe(old);
    expect(again.brain.storedSession()).toBe(now);
    expect(again.lines.some((l) => l.includes("could not be resumed"))).toBe(true);
  });

  test("a mode that is not default refuses to start: no sentence is sent", async () => {
    const { brain, agentLog } = setup({ modeAfterSet: "auto" });
    const events = await collect(brain.send("hello"));
    expect(events).toHaveLength(1);
    expect(end(events)).toMatchObject({ reason: "error" });
    expect(end(events).message).toContain("fence: the permission mode is auto, not default");
    expect(brain.status()).toMatchObject({ state: "failed" });
    expect(brain.status().detail).toContain("permission mode is auto");
    const log = agentLog();
    expect(log.some((l) => l.method === "session/prompt")).toBe(false);
    expect(log.some((l) => l.method === "session/close")).toBe(true);
  });

  for (const [what, init, message] of [
    [
      "built-in tools",
      { tools: ["Bash", "mcp__openshrimp__list"] },
      "tools that are not the hub's: Bash",
    ],
    [
      "a connector",
      { mcp_servers: [{ name: "openshrimp" }, { name: "claude.ai Gmail" }] },
      "MCP servers that are not the hub's: claude.ai Gmail",
    ],
    ["plugins", { plugins: [{ name: "openshrimp-status" }] }, "plugins loaded: openshrimp-status"],
    ["the auto mode", { permissionMode: "auto" }, "the permission mode is auto"],
  ] as const)
    test(`an init message with ${what} fails the fence: nothing of the turn gets out`, async () => {
      const { brain, agentLog } = setup({ init });
      const events = await collect(brain.send("hello"));
      expect(events).toHaveLength(1);
      expect(end(events).reason).toBe("error");
      expect(end(events).message).toContain(message);
      expect(brain.status().state).toBe("failed");
      expect(brain.status().detail).toContain(message);
      const log = agentLog();
      expect(log.some((l) => l.method === "session/close")).toBe(true);
      const pid = log.find((l) => l.started)!.started as number;
      expect(alive(pid)).toBe(false);
    });

  test("Claude Code's own built-in plugins pass the fence", async () => {
    const { brain } = setup({
      init: { plugins: [{ name: "cc-plugin-verbs", path: "/$bunfs/verbs" }] },
    });
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    expect(brain.lastInit?.plugins).toEqual(["cc-plugin-verbs"]);
  });

  test("a plugin from the user's Claude Code config dir fails it, whatever its name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osh-acp-"));
    dirs.push(dir);
    const path = join(dir, ".claude", "plugins", "synced", "x", "cc-plugin-verbs");
    const { brain } = setup({ init: { plugins: [{ name: "cc-plugin-verbs", path }] } }, { dir });
    const events = await collect(brain.send("hello"));
    expect(end(events).message).toContain(`plugins loaded: cc-plugin-verbs (${path})`);
  });

  test("a turn without an init message fails closed", async () => {
    const { brain } = setup();
    const events = await collect(brain.send("silent"));
    expect(events).toHaveLength(1);
    expect(end(events).message).toContain("did not report its tools");
    expect(brain.status().state).toBe("failed");
  });

  test("an approval: Yes allows this one call, No refuses it", async () => {
    const { brain, agentLog } = setup();
    const approvals: BrainEvent[] = [];
    const yes = await collect(brain.send("approve"), (e) => {
      if (e.type === "approval") {
        approvals.push(e);
        expect(brain.answerApproval(e.id, true)).toBe(true);
      }
    });
    expect(approvals).toEqual([
      {
        type: "approval",
        id: expect.any(String),
        tool: "mcp__openshrimp__reminders_add",
        title: "reminders_add",
        input: { text: "Dentist", at: "15:00" },
      },
    ]);
    expect(yes).toContainEqual({ type: "text", text: "answer: allow" });
    const no = await collect(brain.send("approve"), (e) => {
      if (e.type === "approval") brain.answerApproval(e.id, false);
    });
    expect(no).toContainEqual({ type: "text", text: "answer: reject" });
    expect(no).toContainEqual({
      type: "tool",
      id: "t2",
      name: "mcp__openshrimp__reminders_add",
      status: "failed",
    });
    expect(
      agentLog()
        .filter((l) => l.permission)
        .map((l) => l.permission),
    ).toEqual(["allow", "reject"]);
  });

  test("an approval for Claude Code's own tool (a title, no tool name) is named by its call, or its title", async () => {
    for (const prompt of ["readfile", "readfile-untold"]) {
      const { brain, agentLog } = setup({}, { brain: { tools: "default" } });
      const events = await collect(brain.send(prompt), (e) => {
        if (e.type === "approval") brain.answerApproval(e.id, false);
      });
      expect(events.find((e) => e.type === "approval")).toMatchObject({
        tool: "Read",
        title: "Read /home/someone/.ssh/id_ed25519",
        input: { file_path: "/home/someone/.ssh/id_ed25519" },
      });
      expect(agentLog().find((l) => l.permission)?.permission).toBe("reject");
    }
    expect(approvalTool({ toolCallId: "x", title: "git push --force" })).toBe("git push --force");
    expect(approvalTool({ toolCallId: "x", title: "Reading the news" })).toBe("Reading the news");
  });

  test("an approval nobody answers is refused after the timeout", async () => {
    const { brain } = setup({}, { timeout: 50 });
    const events = await collect(brain.send("approve"));
    expect(events.some((e) => e.type === "approval")).toBe(true);
    expect(events).toContainEqual({ type: "text", text: "answer: reject" });
    expect(brain.answerApproval("ap-1", true)).toBe(false);
  });

  test("cancel ends a running turn; the session goes on; a second send while busy is refused", async () => {
    const { brain, agentLog } = setup();
    let busy: BrainEvent[] = [];
    const events = await collect(brain.send("slow"), (e) => {
      if (e.type === "text" && e.text === "2 ") {
        void collect(brain.send("hello")).then((b) => (busy = b));
        void brain.cancel();
      }
    });
    expect(end(events).reason).toBe("cancelled");
    expect(busy).toEqual([
      { type: "end", reason: "error", message: "busy: a turn is running; cancel it or wait" },
    ]);
    expect(agentLog().some((l) => l.method === "session/cancel")).toBe(true);
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
  });

  test("a turn that never ends by itself is cancelled at the turn time-out", async () => {
    const { brain, lines, agentLog } = setup({}, { brain: { turnTimeoutMs: 300 } });
    const events = await collect(brain.send("busy"));
    expect(end(events)).toEqual({
      type: "end",
      reason: "error",
      message: "the turn ran longer than 0.3 s: cancelled",
    });
    expect(lines).toContain("brain: the turn ran longer than 0.3 s: cancelled");
    expect(agentLog().some((l) => l.method === "session/cancel")).toBe(true);
    // The session goes on.
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
  });

  test("a wedged agent that ignores the cancel: the turn ends anyway, the process stops, the next sentence resumes", async () => {
    const { brain, lines, agentLog } = setup(
      {},
      { brain: { turnTimeoutMs: 300, cancelGraceMs: 200 } },
    );
    await collect(brain.send("hello"));
    const id = brain.status().sessionId;
    const pid = agentLog().find((l) => l.started)!.started as number;
    const events = await collect(brain.send("stuck"));
    expect(end(events).reason).toBe("error");
    expect(end(events).message).toBe("the turn ran longer than 0.3 s: cancelled");
    expect(lines.some((l) => l.includes("did not stop within 0 s of a cancel"))).toBe(true);
    await until(() => !alive(pid));
    expect(brain.status().state).toBe("stopped");
    // The user's dismiss of a wedged turn goes the same way, and the next sentence resumes.
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    expect(brain.status().sessionId).toBe(id);
    const second = brain.send("stuck");
    await Bun.sleep(100);
    await brain.cancel();
    expect(end(await collect(second)).reason).toBe("cancelled");
    expect(brain.status().state).not.toBe("busy");
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
  });

  test("a crash ends the turn; the next sentence starts it again and resumes", async () => {
    const { brain, agentLog } = setup();
    await collect(brain.send("hello"));
    const id = brain.status().sessionId;
    const crashed = await collect(brain.send("crash"));
    expect(end(crashed).reason).toBe("error");
    expect(end(crashed).message).toContain("the agent exited (3)");
    expect(brain.status().state).toBe("stopped");
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    expect(brain.status().sessionId).toBe(id);
    expect(agentLog().filter((l) => l.started)).toHaveLength(2);
  });

  test("stop ends the process and its children by PID", async () => {
    const { brain, agentLog } = setup({ child: true });
    await collect(brain.send("hello"));
    const log = agentLog();
    const pid = log.find((l) => l.started)!.started as number;
    const child = log.find((l) => l.child)!.child as number;
    expect(alive(pid)).toBe(true);
    expect(alive(child)).toBe(true);
    await brain.stop();
    expect(alive(pid)).toBe(false);
    expect(alive(child)).toBe(false);
    expect(brain.status().state).toBe("stopped");
  });

  test('tools "default": the harness\'s tools on, the reading ones allowed; the fence passes them', async () => {
    const harness = ["Bash", "Read", "Write", "WebSearch", "WebFetch", "TodoWrite"];
    const { brain, agentLog } = setup(
      { init: { tools: [...harness, "mcp__openshrimp__list"] } },
      { brain: { tools: "default", harnessAllowed: ["WebSearch", "WebFetch", "Read"] } },
    );
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    const options = agentLog().find((l) => l.method === "session/new")!.params._meta.claudeCode
      .options;
    expect(options.tools).toEqual({ type: "preset", preset: "claude_code" });
    expect(options.allowedTools).toEqual([
      "mcp__openshrimp__list",
      "WebSearch",
      "WebFetch",
      "Read",
    ]);
    expect(brain.lastInit?.tools).toContain("Bash");
  });

  test("the denied tools: passed as disallowed, a session that still has one fails the fence, an approval for one is refused", async () => {
    const deny = ["RemoteTrigger", "PushNotification"];
    const { brain, agentLog } = setup(
      { init: { tools: ["Bash", "WebFetch", "mcp__openshrimp__list"] } },
      { brain: { tools: "default", harnessAllowed: ["WebFetch", "PushNotification"], deny } },
    );
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    const options = agentLog().find((l) => l.method === "session/new")!.params._meta.claudeCode
      .options;
    expect(options.disallowedTools).toEqual(deny);
    // A denied tool is never also allowed.
    expect(options.allowedTools).toEqual(["mcp__openshrimp__list", "WebFetch"]);

    const leaky = setup(
      { init: { tools: ["Bash", "RemoteTrigger", "mcp__openshrimp__list"] } },
      { brain: { tools: "default", deny } },
    );
    const events = await collect(leaky.brain.send("hello"));
    expect(events.filter((e) => e.type !== "end")).toEqual([]);
    expect(end(events).message).toContain("denied tools: RemoteTrigger");
    expect(leaky.brain.status().state).toBe("failed");
  });

  test("tools \"default\" still fails on a connector's or a plugin's MCP tool", async () => {
    const { brain } = setup(
      { init: { tools: ["Bash", "mcp__openshrimp__list", "mcp__claude_ai_Gmail__send"] } },
      { brain: { tools: "default" } },
    );
    const events = await collect(brain.send("hello"));
    expect(end(events).message).toContain(
      "tools that are not the hub's or configured: mcp__claude_ai_Gmail__send",
    );
  });

  test("a list of tools: only those pass the fence; only listed ones are allowed", async () => {
    const { brain, agentLog } = setup(
      { init: { tools: ["WebSearch", "Bash", "mcp__openshrimp__list"] } },
      { brain: { tools: ["WebSearch"], harnessAllowed: ["WebSearch", "Read"] } },
    );
    const events = await collect(brain.send("hello"));
    expect(end(events).message).toContain("tools that are not the hub's or configured: Bash");
    const options = agentLog().find((l) => l.method === "session/new")!.params._meta.claudeCode
      .options;
    expect(options.tools).toEqual(["WebSearch"]);
    expect(options.allowedTools).toEqual(["mcp__openshrimp__list", "WebSearch"]);
  });

  test("the cheap role: no MCP server, no tools, a fresh session per turn, none kept", async () => {
    const { brain, agentLog } = setup(
      { init: { tools: [], mcp_servers: [] } },
      {
        brain: {
          role: "cheap",
          mcp: null,
          tools: "none",
          keepSession: false,
          sessionPerTurn: true,
        },
      },
    );
    const one = await collect(brain.send("shorten this"));
    expect(one).toContainEqual({ type: "text", text: "you said: shorten this" });
    expect(end(one).reason).toBe("end_turn");
    expect(end(await collect(brain.send("and this"))).reason).toBe("end_turn");
    // Each turn's session is closed after its end reaches the caller (not awaited by it), so
    // the second close may still be on its way: wait for it rather than race it.
    const closes = () => agentLog().filter((l) => l.method === "session/close");
    await until(() => closes().length === 2);
    await Bun.sleep(50);
    expect(closes()).toHaveLength(2); // and no more
    const log = agentLog();
    const news = log.filter((l) => l.method === "session/new");
    expect(news).toHaveLength(2);
    const closed = closes().map((l) => l.params.sessionId as string);
    expect(new Set(closed).size).toBe(2); // each turn's own session
    expect(news[0]!.params.mcpServers).toEqual([]);
    expect(news[0]!.params._meta.claudeCode.options.tools).toEqual([]);
    expect(news[0]!.params._meta.claudeCode.options.allowedTools).toEqual([]);
    expect(news[0]!.params._meta.claudeCode.options.persistSession).toBe(false);
    expect(log.filter((l) => l.started)).toHaveLength(1); // one warm process
    expect(brain.storedSession()).toBeUndefined();
  });

  test("the cheap role's fence: the hub's tools or server would fail it", async () => {
    const { brain } = setup({}, { brain: { role: "cheap", mcp: null, tools: "none" } });
    const events = await collect(brain.send("hello"));
    expect(end(events).message).toContain("tools that are not allowed: mcp__openshrimp__list");
    expect(end(events).message).toContain("MCP servers that are not the hub's: openshrimp");
  });

  test("rotate: the session is closed and forgotten; the next turn opens a new one", async () => {
    const { brain, agentLog } = setup();
    await collect(brain.send("hello"));
    const old = brain.session()!;
    expect(old.id).toStartWith("fake-");
    expect(Math.abs(old.created - Date.now())).toBeLessThan(10_000);
    await brain.rotate();
    expect(brain.session()).toBeNull();
    expect(agentLog().filter((l) => l.method === "session/close")).toHaveLength(1);
    expect(end(await collect(brain.send("hello"))).reason).toBe("end_turn");
    const now = brain.session()!;
    expect(now.id).not.toBe(old.id);
    expect(brain.storedSession()).toBe(now.id);
    expect(agentLog().filter((l) => l.method === "session/new")).toHaveLength(2);
    expect(agentLog().filter((l) => l.started)).toHaveLength(1);
  });

  test("a turn Claude Code starts by itself: a stream of its own, its approval answered", async () => {
    const { brain, agentLog } = setup();
    const turns: BrainEvent[][] = [];
    let done!: () => void;
    const finished = new Promise<void>((r) => (done = r));
    brain.onUnprompted((t) => {
      void collect(t, (e) => {
        if (e.type === "approval") brain.answerApproval(e.id, true);
      }).then((events) => {
        turns.push(events);
        done();
      });
    });
    const first = await collect(brain.send("wake"));
    expect(first).toContainEqual({ type: "text", text: "I'll be back" });
    await finished;
    const own = turns[0]!;
    expect(own).toContainEqual({
      type: "approval",
      id: expect.any(String),
      tool: "Bash",
      title: "Bash",
      input: { command: "echo tea" },
    });
    expect(own).toContainEqual({ type: "text", text: "tea is ready" });
    expect(end(own).reason).toBe("end_turn");
    expect(agentLog().find((l) => l.wakePermission)!.wakePermission).toBe("allow");
  });

  test("without a handler, a turn Claude Code starts by itself has its approvals refused", async () => {
    const { brain, agentLog, lines } = setup({}, { timeout: 5000 });
    await collect(brain.send("wake"));
    const until = Date.now() + 3000;
    while (!agentLog().some((l) => l.wakePermission) && Date.now() < until) await Bun.sleep(10);
    expect(agentLog().find((l) => l.wakePermission)!.wakePermission).toBe("reject");
    expect(lines.some((l) => l.includes("nothing takes unprompted turns"))).toBe(true);
  });

  test("a command that does not start fails the turn with the reason", async () => {
    const dir = mkdtempSync(join(tmpdir(), "osh-acp-"));
    dirs.push(dir);
    const brain = new AcpBrain({
      dir,
      role: "assistant",
      instructions: "x",
      mcp: () => ({ url: "http://127.0.0.1:1/mcp", token: TOKEN }),
      command: [process.execPath, "-e", "console.error('no login here'); process.exit(1)"],
      startTimeoutMs: 10_000,
    });
    brains.push(brain);
    const events = await collect(brain.send("hello"));
    expect(end(events).reason).toBe("error");
    expect(brain.status().state).toBe("failed");
  });
});
