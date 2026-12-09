// Spike #93: Claude Code over ACP from Bun. Usage: bun run.ts <experiment> [args]
//   hello              cold start, stream "Say hello in five words", the init message (auth source, tools)
//   reply              the shrimp brain: instructions, no built-in tools, the reply tool, a permission ask
//   resume <sessionId> a new adapter process resumes the session (a hub restart)
//   cancel             cancel a running turn
//   warm [n]           n warm one-sentence turns with one tool call each, memory, context growth
//   idle <seconds>     memory and CPU while a session sits idle
//   model              set the model per session (the cheap role)
//   tools              built-in tools restricted to a list; a shell request is refused or asked
//   wakeup             "report back later": the agent schedules its own follow-up turn
import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Agent, WORK, shrimpSession } from "./acp";

mkdirSync(WORK, { recursive: true });
const CWD = join(WORK, "brain"); // the brain's working directory: empty, throwaway
mkdirSync(CWD, { recursive: true });
const REPLY_LOG = join(WORK, "reply.jsonl");
const results = join(WORK, "results.jsonl");

const INSTRUCTIONS = `You are the shrimp assistant: a small square screen on the user's desk.
The user speaks a sentence; it reaches you as text. Answer ONLY by calling the reply tool once,
with one short sentence (at most 12 words). Set done=true unless you need an answer from the user.
Never write anything outside the reply tool. If a request needs a reminder, use the remind tool.`;

const record = (name: string, data: unknown) => {
  const line = JSON.stringify({ at: new Date().toISOString(), name, ...(data as object) });
  writeFileSync(results, line + "\n", { flag: "a" });
  console.log(JSON.stringify({ name, ...(data as object) }, null, 2));
};
const replies = () =>
  existsSync(REPLY_LOG)
    ? readFileSync(REPLY_LOG, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const sdkInit = (a: Agent) => {
  const init = a.events.find(
    (e) => e.kind === "sdk" && e.msg?.type === "system" && e.msg?.subtype === "init",
  );
  if (!init || init.kind !== "sdk") return null;
  const m = init.msg;
  return {
    apiKeySource: m.apiKeySource,
    model: m.model,
    claude_code_version: m.claude_code_version,
    tools: m.tools,
    mcp_servers: m.mcp_servers,
    plugins: m.plugins,
    permissionMode: m.permissionMode,
    slash_commands: m.slash_commands?.length,
    agents: m.agents,
    skills: m.skills?.length,
  };
};
const sdkResults = (a: Agent) =>
  a.events.flatMap((e) =>
    e.kind === "sdk" && e.msg?.type === "result"
      ? [
          {
            duration_ms: e.msg.duration_ms,
            duration_api_ms: e.msg.duration_api_ms,
            num_turns: e.msg.num_turns,
            total_cost_usd: e.msg.total_cost_usd,
            usage: e.msg.usage && {
              input: e.msg.usage.input_tokens,
              cache_creation: e.msg.usage.cache_creation_input_tokens,
              cache_read: e.msg.usage.cache_read_input_tokens,
              output: e.msg.usage.output_tokens,
            },
            modelUsage: e.msg.modelUsage && Object.keys(e.msg.modelUsage),
          },
        ]
      : [],
  );

async function hello() {
  const a = new Agent();
  const init = await a.start("hello");
  const tInit = Math.round(performance.now() - a.spawnedAt);
  const s = await a.agent.request("session/new", {
    cwd: CWD,
    mcpServers: [],
    _meta: {
      claudeCode: {
        options: { settingSources: [], tools: [] },
        emitRawSDKMessages: [{ type: "system", subtype: "init" }, { type: "result" }],
      },
    },
  } as any);
  const tSession = Math.round(performance.now() - a.spawnedAt);
  const turn = await a.prompt(s.sessionId, "Say hello in five words");
  const firstTokenFromSpawn = turn.firstTextMs! + tSession;
  record("hello", {
    agentInfo: init.agentInfo,
    protocolVersion: init.protocolVersion,
    authMethods: init.authMethods?.map((m: any) => m.id),
    agentCapabilities: init.agentCapabilities,
    sessionId: s.sessionId,
    configOptions: (s as any).configOptions?.map((o: any) => ({
      id: o.id,
      current: o.currentValue,
      values: o.options?.map((v: any) => v.value ?? v.id).slice(0, 12),
    })),
    msInitialize: tInit,
    msSessionNew: tSession,
    msFirstTokenFromSpawn: firstTokenFromSpawn,
    turn: { ...turn, raw: undefined },
    init: sdkInit(a),
    result: sdkResults(a),
    rss: await a.rssMB(),
  });
  await a.stop();
}

/** Start an adapter and a shrimp session in permission mode "default" (the adapter's own default is "auto"). */
async function brain(
  label: string,
  opts: { model?: string; tools?: string[]; lean?: boolean; instructions?: string } = {},
) {
  const a = new Agent();
  await a.start(label);
  const s = await a.agent.request(
    "session/new",
    shrimpSession({ cwd: CWD, instructions: INSTRUCTIONS, replyLog: REPLY_LOG, ...opts }) as any,
  );
  const before = (s as any).configOptions?.find((o: any) => o.id === "mode")?.currentValue;
  await a.agent.request("session/set_config_option", {
    sessionId: s.sessionId,
    configId: "mode",
    value: "default",
  } as any);
  return {
    a,
    sessionId: s.sessionId,
    modeBefore: before,
    msReady: Math.round(performance.now() - a.spawnedAt),
  };
}

async function reply() {
  const { a, sessionId, modeBefore, msReady } = await brain("reply", {
    lean: process.argv[3] !== "fat",
  });
  const n0 = replies().length;
  const asks: string[] = [];
  a.permission = (req) => {
    asks.push(
      JSON.stringify({
        title: req.toolCall.title,
        rawInput: req.toolCall.rawInput,
        options: req.options.map((o) => `${o.optionId}:${o.kind}`),
      }),
    );
    return req.options.find((o) => o.kind === "allow_once")!.optionId; // the device's "Yes"
  };
  const t1 = await a.prompt(sessionId, "remind me to call the dentist at three");
  const t2 = await a.prompt(sessionId, "how are you today?");
  a.permission = (req) => req.options.find((o) => o.kind === "reject_once")!.optionId; // the device's "No"
  const t3 = await a.prompt(sessionId, "also remind me to water the plants at six");
  record("reply", {
    sessionId,
    modeBefore,
    msReady,
    init: sdkInit(a),
    turns: [t1, t2, t3].map((t) => ({ ...t, raw: undefined })),
    permissionRequests: asks,
    replyToolCalls: replies().slice(n0),
    result: sdkResults(a),
    rss: await a.rssMB(),
  });
  writeFileSync(join(WORK, "last-session"), sessionId);
  await a.stop();
}

const turnSummary = (t: Awaited<ReturnType<Agent["prompt"]>>) => ({
  ms: t.ms,
  bubbleMs: t.firstToolMs,
  stopReason: t.stopReason,
  tools: t.tools.filter((x) => !x.startsWith(" ")),
  permissions: t.permissions,
  contextTokens: t.usage && t.usage.kind === "usage" ? t.usage.used : null,
  text: t.text.slice(0, 160),
});

/** A new adapter process resumes the session the last `reply` run left (a hub restart). */
async function resume() {
  const sessionId = process.argv[3] ?? readFileSync(join(WORK, "last-session"), "utf8").trim();
  const a = new Agent();
  await a.start("resume");
  const opts = shrimpSession({ cwd: CWD, instructions: INSTRUCTIONS, replyLog: REPLY_LOG });
  const r = await a.agent.request("session/resume", { sessionId, ...opts } as any);
  const modeAfterResume = (r as any).configOptions?.find((o: any) => o.id === "mode")?.currentValue;
  await a.agent.request("session/set_config_option", {
    sessionId,
    configId: "mode",
    value: "default",
  } as any);
  const msReady = Math.round(performance.now() - a.spawnedAt);
  const n0 = replies().length;
  const t = await a.prompt(sessionId, "what did I ask you to remind me about earlier?");
  const list = await a.agent.request("session/list", { cwd: CWD } as any);
  record("resume", {
    sessionId,
    modeAfterResume,
    msReady,
    msFirstBubbleFromSpawn: msReady + (t.firstToolMs ?? 0),
    turn: turnSummary(t),
    replyToolCalls: replies().slice(n0),
    sessionsInCwd: (list as any).sessions?.length,
    rss: await a.rssMB(),
  });
  await a.stop();
}

/** Cancel a long turn after its first streamed text. */
async function cancel() {
  const { a, sessionId } = await brain("cancel", {
    instructions: "You are a helpful assistant. Answer in plain text.",
  });
  let cancelAt = 0;
  a.onEvent = (e) => {
    if (e.kind === "text" && !cancelAt) {
      cancelAt = performance.now();
      a.agent.notify("session/cancel", { sessionId });
    }
  };
  const t = await a.prompt(
    sessionId,
    "Write the numbers from one to three hundred as English words, one per line.",
  );
  const msCancelToStop = Math.round(performance.now() - cancelAt);
  a.onEvent = undefined;
  const after = await a.prompt(sessionId, "Say OK.");
  record("cancel", {
    stopReason: t.stopReason,
    msCancelToStop,
    charsBeforeStop: t.text.length,
    nextTurn: turnSummary(after),
  });
  await a.stop();
}

/** n warm one-sentence turns, each with one reply call; memory; context growth per turn. */
async function warm() {
  const n = Number(process.argv[3] ?? 5);
  const model = process.argv[4];
  const { a, sessionId, msReady } = await brain("warm", { model });
  const asks = [
    "what's two plus two?",
    "tell me a fun fact about shrimp",
    "is it a good idea to take a break now?",
    "what day comes after Tuesday?",
    "say something encouraging",
    "how many minutes are in three hours?",
    "name a color",
    "what's the opposite of up?",
  ];
  const turns = [];
  for (let i = 0; i < n; i++)
    turns.push(turnSummary(await a.prompt(sessionId, asks[i % asks.length]!)));
  const bubbles = turns
    .map((t) => t.bubbleMs!)
    .filter(Boolean)
    .sort((x, y) => x - y);
  record("warm", {
    model: model ?? "default",
    msReady,
    turns,
    bubbleMsMedian: bubbles[Math.floor(bubbles.length / 2)],
    contextGrowthPerTurn:
      turns.length > 1
        ? Math.round(
            ((turns.at(-1)!.contextTokens ?? 0) - (turns[0]!.contextTokens ?? 0)) /
              (turns.length - 1),
          )
        : null,
    result: sdkResults(a).map((r) => ({ ms: r.duration_ms, usage: r.usage, models: r.modelUsage })),
    rss: await a.rssMB(),
  });
  await a.stop();
}

/** CPU and memory while a session sits idle for N seconds after one turn. */
async function idle() {
  const secs = Number(process.argv[3] ?? 60);
  const { a, sessionId } = await brain("idle");
  await a.prompt(sessionId, "say hi");
  const ticks = async () => {
    let sum = 0;
    const rss = await a.rssMB();
    for (const key of Object.keys(rss.per)) {
      const pid = key.split("#")[1];
      const stat = await Bun.file(`/proc/${pid}/stat`)
        .text()
        .catch(() => "");
      const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      sum += Number(f[11] ?? 0) + Number(f[12] ?? 0); // utime + stime
    }
    return { sum, rss };
  };
  const before = await ticks();
  const n0 = a.events.length;
  await Bun.sleep(secs * 1000);
  const after = await ticks();
  record("idle", {
    seconds: secs,
    cpuSecondsWhileIdle: (after.sum - before.sum) / 100, // USER_HZ = 100
    rssBefore: before.rss,
    rssAfter: after.rss,
    eventsWhileIdle: a.events.slice(n0).map((e) => e.kind),
  });
  await a.stop();
}

/** The cheap role: the model set per session, by _meta at creation and by config option later. */
async function model() {
  const { a, sessionId } = await brain("model", { model: "haiku" });
  const t1 = await a.prompt(sessionId, "name a fruit");
  const r1 = sdkResults(a).at(-1);
  await a.agent.request("session/set_config_option", {
    sessionId,
    configId: "model",
    value: "sonnet",
  } as any);
  const t2 = await a.prompt(sessionId, "name a vegetable");
  const r2 = sdkResults(a).at(-1);
  record("model", {
    byMeta: { turn: turnSummary(t1), models: r1?.modelUsage, ms: r1?.duration_ms },
    byConfigOption: { turn: turnSummary(t2), models: r2?.modelUsage, ms: r2?.duration_ms },
    initModel: sdkInit(a)?.model,
  });
  await a.stop();
}

/** Built-in tools: none, then only Bash (and every Bash call asks the client, which says No). */
async function tools() {
  const ask = "run `uname -a` in the shell and tell me the kernel version";
  const none = await brain("tools-none", { tools: [] });
  const t1 = await none.a.prompt(none.sessionId, ask);
  const toolsNone = sdkInit(none.a)?.tools;
  await none.a.stop();
  const bash = await brain("tools-bash", { tools: ["Bash"] });
  const seen: string[] = [];
  bash.a.permission = (req) => {
    seen.push(`${req.toolCall.title} | ${JSON.stringify(req.toolCall.rawInput)}`);
    return req.options.find((o) => o.kind === "reject_once")!.optionId;
  };
  const t2 = await bash.a.prompt(bash.sessionId, ask);
  // uname is read-only: Claude Code runs read-only commands without asking. A write must ask.
  const t3 = await bash.a.prompt(
    bash.sessionId,
    "use the shell to create a file note.txt containing hi",
  );
  record("tools", {
    bashWrite: turnSummary(t3),
    none: { tools: toolsNone, turn: turnSummary(t1) },
    bashOnly: { tools: sdkInit(bash.a)?.tools, turn: turnSummary(t2), permissionAsks: seen },
  });
  await bash.a.stop();
}

/** "I'm on it, will report back": (a) the agent asks the hub for a wake-up through a tool, the hub
 *  prompts again later; (b) a background shell task inside Claude Code finishes and the harness
 *  starts a turn by itself, with no prompt from us. */
async function wakeup() {
  const extra = `\nIf something takes a while, say you're on it (reply with done=true) and call
schedule_wakeup; when the wake-up arrives, report the result with reply.`;
  const { a, sessionId } = await brain("wakeup", { instructions: INSTRUCTIONS + extra });
  const n0 = replies().length;
  const t1 = await a.prompt(
    sessionId,
    "check back in five seconds whether the kettle is done and tell me",
  );
  const wake = replies()
    .slice(n0)
    .find((r) => r.tool === "schedule_wakeup");
  let t2 = null;
  if (wake) {
    await Bun.sleep(wake.args.in_seconds * 1000);
    t2 = await a.prompt(
      sessionId,
      `[wake-up from the hub] ${wake.args.note}. (The kettle is done.)`,
    );
  }
  await a.stop();

  // (b) background work inside the harness: needs Bash, allowed here for the test only.
  const b = await brain("wakeup-bg", {
    tools: ["Bash"],
    instructions:
      INSTRUCTIONS +
      `\nFor anything that takes time, start it in the background (Bash with run_in_background),
reply "on it" with done=true, and end your turn. When it finishes, report the result with reply.`,
  });
  b.a.permission = (req) => req.options.find((o) => o.kind === "allow_once")!.optionId;
  const n1 = replies().length;
  const tb = await b.a.prompt(
    b.sessionId,
    "run `sleep 8 && echo kettle-done` and tell me what it prints when it's done",
  );
  const endOfTurn = performance.now();
  const m0 = b.a.events.length;
  await Bun.sleep(25_000);
  const later = b.a.events.slice(m0);
  record("wakeup", {
    hubScheduled: {
      first: turnSummary(t1),
      wake,
      second: t2 && turnSummary(t2),
      replies: replies().slice(n0),
    },
    harnessBackground: {
      first: turnSummary(tb),
      eventsAfterTurnEnded: later.map(
        (e) =>
          `${Math.round(e.t - endOfTurn)}ms ${e.kind}${e.kind === "tool" ? ` ${e.title} ${e.status ?? ""}` : ""}${e.kind === "text" ? ` ${e.text.slice(0, 40)}` : ""}`,
      ),
      replies: replies().slice(n1),
    },
  });
  await b.a.stop();
}

/** The reply tool over streamable HTTP with a bearer token, the way the hub serves /mcp. */
async function http() {
  const port = 7974; // a free port in OpenShrimp's range on this machine, not the user's hub
  const token = crypto.randomUUID();
  const server = Bun.spawn(
    [process.execPath, join(import.meta.dir, "reply-mcp.ts"), "--http", String(port), token],
    {
      env: { ...process.env, REPLY_LOG },
      stderr: "inherit",
    },
  );
  await Bun.sleep(800);
  const a = new Agent();
  await a.start("http");
  const opts = shrimpSession({ cwd: CWD, instructions: INSTRUCTIONS, replyLog: REPLY_LOG });
  opts.mcpServers = [
    {
      type: "http",
      name: "shrimp",
      url: `http://127.0.0.1:${port}/mcp`,
      headers: [{ name: "Authorization", value: `Bearer ${token}` }],
    },
  ] as any;
  const s = await a.agent.request("session/new", opts as any);
  await a.agent.request("session/set_config_option", {
    sessionId: s.sessionId,
    configId: "mode",
    value: "default",
  } as any);
  const n0 = replies().length;
  const t = await a.prompt(s.sessionId, "what's the capital of France?");
  record("http", {
    init: { tools: sdkInit(a)?.tools, mcp: sdkInit(a)?.mcp_servers },
    turn: turnSummary(t),
    replies: replies().slice(n0),
  });
  await a.stop();
  server.kill();
}

const cmd = process.argv[2];
const table: Record<string, () => Promise<void>> = {
  hello,
  reply,
  resume,
  cancel,
  warm,
  idle,
  model,
  tools,
  wakeup,
  http,
};

if (!table[cmd!]) {
  console.error(`unknown experiment ${cmd}; one of ${Object.keys(table).join(", ")}`);
  process.exit(2);
}
await table[cmd!]!();
process.exit(0);
