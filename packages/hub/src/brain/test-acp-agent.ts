// A fake ACP agent for tests: speaks ACP on stdio like Claude Code's adapter, with no model.
// `bun test-acp-agent.ts`; the scenario comes from FAKE_ACP (JSON, `Scenario` below), and
// every request it gets is appended as one JSON line to FAKE_ACP_LOG.
//
// A prompt's text picks the turn: "hello" (text and a read-only tool call), "approve" (asks
// for a tool and says what it was told), "slow" (streams until cancelled), "silent" (no init
// message), "crash" (exits), "stuck" (never ends, ignores a cancel: a wedged agent), "busy" (a
// tool call every 20 ms until cancelled: a turn that never ends by itself), "readfile" (asks to
// read a file outside its folder the way Claude Code does for its own tools: the request has a
// title and no tool name), "wake" (ends at once, then starts a turn by itself 100 ms later:
// running, a tool call, a Bash approval, a word, idle; as Claude Code after a background task).
import { appendFileSync } from "node:fs";
import * as acp from "@agentclientprotocol/sdk";

interface Scenario {
  /** session/resume fails ("no conversation found"). */
  resumeFails?: boolean;
  /** The mode after session/set_config_option (default: what was asked). */
  modeAfterSet?: string;
  /** The init message's fields (default: fenced, as the hub wants). */
  init?: Record<string, unknown>;
  /** Start a child process (a long sleep), to test that the hub stops it too. */
  child?: boolean;
}

const scenario: Scenario = JSON.parse(process.env.FAKE_ACP ?? "{}");
const log = (entry: unknown) => {
  if (process.env.FAKE_ACP_LOG)
    appendFileSync(process.env.FAKE_ACP_LOG, JSON.stringify(entry) + "\n");
};
log({
  started: process.pid,
  cwd: process.cwd(),
  env: {
    CLAUDECODE: process.env.CLAUDECODE ?? null,
    CLAUDE_CODE_ENTRYPOINT: process.env.CLAUDE_CODE_ENTRYPOINT ?? null,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ? "set" : null,
  },
});
if (scenario.child) {
  const child = Bun.spawn(["sleep", "300"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  log({ child: child.pid });
}

let mode = "auto"; // the adapter's own default
let nextId = 1;
const cancelled = new Set<string>();
const init = () => ({
  type: "system",
  subtype: "init",
  tools: ["mcp__openshrimp__list", "mcp__openshrimp__show"],
  mcp_servers: [{ name: "openshrimp", status: "connected" }],
  plugins: [],
  permissionMode: mode,
  model: "fake-model",
  ...scenario.init,
});
const configOptions = () => [
  {
    id: "mode",
    name: "Mode",
    type: "select" as const,
    currentValue: mode,
    options: [
      { value: "default", name: "Default" },
      { value: "auto", name: "Auto" },
    ],
  },
];

const app = acp
  .agent({ name: "fake-acp-agent" })
  .onRequest("initialize", ({ params }) => {
    log({ method: "initialize", params });
    return { protocolVersion: acp.PROTOCOL_VERSION, agentCapabilities: {}, authMethods: [] };
  })
  .onRequest("session/new", ({ params }) => {
    log({ method: "session/new", params });
    return { sessionId: `fake-${process.pid}-${nextId++}`, configOptions: configOptions() };
  })
  .onRequest("session/resume", ({ params }) => {
    log({ method: "session/resume", params });
    if (scenario.resumeFails) throw acp.RequestError.resourceNotFound(params.sessionId);
    return { configOptions: configOptions() };
  })
  .onRequest("session/set_config_option", ({ params }) => {
    log({ method: "session/set_config_option", params });
    if (params.configId === "mode" && "value" in params && typeof params.value === "string")
      mode = scenario.modeAfterSet ?? params.value;
    return { configOptions: configOptions() };
  })
  .onRequest("session/close", ({ params }) => {
    log({ method: "session/close", params });
    return {};
  })
  .onNotification("session/cancel", ({ params }) => {
    log({ method: "session/cancel", params });
    cancelled.add(params.sessionId);
  })
  .onRequest("session/prompt", async ({ params, client }) => {
    const text = params.prompt.map((p) => (p.type === "text" ? p.text : "")).join("");
    log({ method: "session/prompt", text });
    const sessionId = params.sessionId;
    cancelled.delete(sessionId);
    const update = (u: acp.SessionUpdate) =>
      client.notify("session/update", { sessionId, update: u });
    const say = (t: string) =>
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: t } });
    if (text === "crash") process.exit(3);
    if (text !== "silent")
      await client.notify("_claude/sdkMessage", { sessionId, message: init() });
    await update({ sessionUpdate: "usage_update", used: 2000, size: 1_000_000 });
    if (text === "hello" || text === "silent") {
      await say("Hi there");
      await update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "list",
        status: "pending",
        rawInput: {},
        _meta: { claudeCode: { toolName: "mcp__openshrimp__list" } },
      });
      await update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" });
      return { stopReason: "end_turn" };
    }
    if (text === "approve") {
      const toolCall = {
        toolCallId: "t2",
        title: "reminders_add",
        status: "pending" as const,
        rawInput: { text: "Dentist", at: "15:00" },
        _meta: { claudeCode: { toolName: "mcp__openshrimp__reminders_add" } },
      };
      await update({ sessionUpdate: "tool_call", ...toolCall });
      const res: acp.RequestPermissionResponse = await client.request(
        "session/request_permission",
        {
          sessionId,
          toolCall,
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "always", name: "Always allow", kind: "allow_always" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      );
      const chosen = res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled";
      log({ permission: chosen });
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "t2",
        status: chosen === "allow" ? "completed" : "failed",
      });
      await say(`answer: ${chosen}`);
      return { stopReason: cancelled.has(sessionId) ? "cancelled" : "end_turn" };
    }
    /** A turn Claude Code starts by itself: no prompt open, its state goes running, then idle. */
    const wake = async () => {
      const state = (s: string) =>
        client.notify("_claude/sdkMessage", {
          sessionId,
          message: { type: "system", subtype: "session_state_changed", state: s },
        });
      await state("running");
      const toolCall = {
        toolCallId: "w1",
        title: "Bash",
        status: "pending" as const,
        rawInput: { command: "echo tea" },
        _meta: { claudeCode: { toolName: "Bash" } },
      };
      await update({ sessionUpdate: "tool_call", ...toolCall });
      const res: acp.RequestPermissionResponse = await client.request(
        "session/request_permission",
        {
          sessionId,
          toolCall,
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      );
      const chosen = res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled";
      log({ wakePermission: chosen });
      await update({
        sessionUpdate: "tool_call_update",
        toolCallId: "w1",
        status: chosen === "allow" ? "completed" : "failed",
      });
      await update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "tea is ready" },
      });
      await state("idle");
    };
    if (text === "wake") {
      setTimeout(() => void wake(), 100);
      await say("I'll be back");
      return { stopReason: "end_turn" };
    }
    if (text === "readfile" || text === "readfile-untold") {
      // As Claude Code for its own tools: the call's update names the tool, the request only
      // has a title ("readfile-untold": no update before the request).
      const title = "Read /home/someone/.ssh/id_ed25519";
      const rawInput = { file_path: "/home/someone/.ssh/id_ed25519" };
      if (text === "readfile")
        await update({
          sessionUpdate: "tool_call",
          toolCallId: "r1",
          title,
          status: "pending",
          rawInput,
          _meta: { claudeCode: { toolName: "Read" } },
        });
      const res: acp.RequestPermissionResponse = await client.request(
        "session/request_permission",
        {
          sessionId,
          toolCall: { toolCallId: "r1", title, status: "pending", rawInput },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      );
      log({ permission: res.outcome.outcome === "selected" ? res.outcome.optionId : "cancelled" });
      return { stopReason: "end_turn" };
    }
    if (text === "stuck") {
      await say("thinking");
      await new Promise(() => {});
    }
    if (text === "busy") {
      for (let i = 0; !cancelled.has(sessionId); i++) {
        await update({
          sessionUpdate: "tool_call",
          toolCallId: `b${i}`,
          title: "Grep",
          status: "pending",
          rawInput: { pattern: "x" },
          _meta: { claudeCode: { toolName: "Grep" } },
        });
        await Bun.sleep(20);
      }
      return { stopReason: "cancelled" };
    }
    if (text === "slow") {
      for (let i = 0; i < 400 && !cancelled.has(sessionId); i++) {
        await say(`${i} `);
        await Bun.sleep(25);
      }
      return { stopReason: cancelled.has(sessionId) ? "cancelled" : "end_turn" };
    }
    await say(`you said: ${text}`);
    return { stopReason: "end_turn" };
  });

const input = Bun.stdin.stream() as ReadableStream<Uint8Array>;
const output = new WritableStream<Uint8Array>({
  write(chunk) {
    process.stdout.write(chunk);
  },
});
const conn = app.connect(acp.ndJsonStream(output, input));
await conn.closed;
process.exit(0);
