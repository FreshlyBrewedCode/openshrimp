import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutWords, FALLBACK_HEADLINE } from "./agents.ts";
import { serve, type Serving } from "./server.ts";
import { FakeBrain } from "./brain/fake.ts";
import { FakeDevice, hello } from "./test-kit.ts";
import { TokenStore } from "./tokens.ts";

// The Claude Code plugin's hook script against a real hub: Claude Code's documented hook input
// JSON goes in, the agent widget the hub shows comes out. Temp config dir, free port, scratch
// git repos; never the user's config or projects.

const ROOT = join(import.meta.dir, "../../../integrations/claude-code");
const SCRIPT = join(ROOT, "hooks/report.sh");

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const temp = (what: string) => {
  const d = mkdtempSync(join(tmpdir(), `openshrimp-${what}-`));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
};
const sh = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
    },
  });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
  return p.stdout.toString().trim();
};

function start() {
  const configDir = temp("config");
  const tokens = new TokenStore(configDir);
  const serving: Serving = serve({
    dev: true,
    port: 0,
    tokens,
    log: () => {},
    version: "test",
  });
  cleanups.push(() => serving.stop());
  const { token } = tokens.create("claude-code");
  return { serving, tokens, token, configDir, url: serving.url };
}

type Seen = {
  state: string;
  project: string;
  headline?: string;
  detail?: string;
  status: string;
};
function seen(s: Serving, session: string): Seen | null {
  const w = s.hub.get(`agent-${session}`);
  if (!w) return null;
  const el = w.spec.elements as Record<string, { props: Record<string, unknown> }>;
  const root = el.widget!.props;
  const status = String(root.status);
  const headline = String(el.headline!.props.text);
  const fallback = (Object.values(FALLBACK_HEADLINE) as string[]).includes(headline);
  return {
    state:
      root.mark === "cross"
        ? "Failed"
        : (
            {
              working: "Working",
              "needs-you": "Needs you",
              notice: "Done",
            } as const
          )[status as "working"],
    project: String(el.name!.props.text),
    headline: fallback ? undefined : headline,
    detail: el.detail ? String(el.detail.props.text) : undefined,
    status,
  };
}
async function until<T>(
  fn: () => T | null | undefined | false,
  what: string,
  ms = 3000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(5);
  }
}

const SID = "11111111-2222-3333-4444-555555555555";
type Event = Record<string, unknown>;
const event = (name: string, extra: Event = {}, cwd = "/nowhere"): Event => ({
  session_id: SID,
  transcript_path: "/x/transcript.jsonl",
  cwd,
  permission_mode: "default",
  hook_event_name: name,
  ...extra,
});

/** Run the hook script the way Claude Code does: JSON on stdin, env from the process. */
async function hook(
  input: string | Event,
  env: Record<string, string>,
): Promise<{ code: number; out: string; err: string; ms: number }> {
  const t = performance.now();
  const p = Bun.spawn(["sh", SCRIPT], {
    stdin: new Blob([typeof input === "string" ? input : JSON.stringify(input)]),
    stdout: "pipe",
    stderr: "pipe",
    env: { PATH: process.env.PATH!, HOME: temp("home"), ...env },
  });
  const [out, err, code] = await Promise.all([
    new Response(p.stdout).text(),
    new Response(p.stderr).text(),
    p.exited,
  ]);
  return { code, out, err, ms: performance.now() - t };
}

/** A project: a git repo on a branch (default `main`) in a directory called `name`. */
function project(name = "openshrimp", branch = "main") {
  const dir = join(temp("project"), name);
  mkdirSync(dir);
  sh(dir, "git", "init", "-q", "-b", branch);
  writeFileSync(join(dir, "a.txt"), "hello");
  sh(dir, "git", "add", ".");
  sh(dir, "git", "commit", "-q", "-m", "first");
  return dir;
}

describe("hook script → hub", () => {
  async function setup() {
    const h = start();
    const dir = project();
    const env = {
      OPENSHRIMP_URL: h.url,
      OPENSHRIMP_TOKEN: h.token,
      CLAUDE_PROJECT_DIR: dir,
    };
    const send = async (name: string, extra: Event = {}) => {
      const r = await hook(event(name, extra, dir), env);
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
    };
    return { ...h, dir, env, send };
  }

  test("a session's life: prompt, tools, a question, done, gone", async () => {
    const { serving, send } = await setup();
    // SessionStart reports nothing: the screen stays calm until the first prompt.
    await send("SessionStart", { source: "startup" });
    await Bun.sleep(50);
    expect(seen(serving, SID)).toBeNull();

    await send("UserPromptSubmit", { prompt: "please read my secret diary" });
    expect(await until(() => seen(serving, SID), "agent")).toEqual({
      state: "Working",
      project: "openshrimp",
      headline: "please read my secret diary",
      detail: "Thinking",
      status: "working",
    });

    await send("PreToolUse", {
      tool_name: "Bash",
      tool_input: { command: "bun test --coverage", description: "Run tests" },
      tool_use_id: "toolu_1",
    });
    await until(() => seen(serving, SID)?.detail === "Bash · bun test", "Bash detail");
    await send("PostToolUse", {
      tool_name: "Bash",
      tool_input: { command: "bun test" },
      tool_response: { stdout: "all green" },
    });
    await until(() => seen(serving, SID)?.detail === "Thinking", "thinking again");

    await send("PreToolUse", {
      tool_name: "Edit",
      tool_input: {
        file_path: "/work/src/server.ts",
        old_string: "a",
        new_string: "b",
      },
    });
    await until(() => seen(serving, SID)?.detail === "Edit · server.ts", "Edit detail");

    // Claude asks for permission: needs you, at once.
    await send("PermissionRequest", {
      tool_name: "Bash",
      tool_input: { command: "rm -rf node_modules" },
    });
    expect(await until(() => seen(serving, SID)?.state === "Needs you", "needs-you")).toBe(true);
    expect(seen(serving, SID)).toMatchObject({
      status: "needs-you",
      detail: "Allow Bash",
    });
    // The notification that follows ~6 s later says no more than that: nothing changes.
    const before = serving.hub.get(`agent-${SID}`)!;
    await send("Notification", {
      notification_type: "permission_prompt",
      message: "Claude needs your permission",
    });
    await Bun.sleep(100);
    expect(serving.hub.get(`agent-${SID}`)).toEqual(before);
    // Approved: the tool runs and finishes, Claude is working again.
    await send("PostToolUse", {
      tool_name: "Bash",
      tool_input: { command: "rm x" },
    });
    await until(() => seen(serving, SID)?.state === "Working", "working again");

    await send("Stop", {
      stop_hook_active: false,
      last_assistant_message: "All done. Bye.",
    });
    await until(() => seen(serving, SID)?.state === "Done", "done");
    // The turn's headline stays through the tools and the end of the turn.
    expect(seen(serving, SID)).toMatchObject({
      status: "notice",
      headline: "please read my secret diary",
      detail: undefined,
    });

    // 60 s of waiting after a finished turn: still done, not orange.
    await send("Notification", {
      notification_type: "idle_prompt",
      message: "Claude is waiting",
    });
    await Bun.sleep(100);
    expect(seen(serving, SID)?.state).toBe("Done");

    await send("SessionEnd", { reason: "other" });
    // SessionEnd waits for the hub: the agent is gone when the script returns.
    expect(seen(serving, SID)).toBeNull();
  });

  describe("what the detail says (and never says)", () => {
    const detailOf = async (tool_name: string, tool_input: Event, ev = "PreToolUse") => {
      const { serving, send } = await setup();
      await send(ev, { tool_name, tool_input });
      const got = await until(() => seen(serving, SID), "agent");
      return got.detail;
    };

    test("Bash: the program and a known tool's subcommand, nothing else", async () => {
      expect(await detailOf("Bash", { command: "bun test" })).toBe("Bash · bun test");
      expect(await detailOf("Bash", { command: "git push origin main --force" })).toBe(
        "Bash · git push",
      );
      expect(await detailOf("Bash", { command: "bun run check" })).toBe("Bash · bun run check");
      expect(await detailOf("Bash", { command: "cd /home/me/p && cargo test -p x" })).toBe(
        "Bash · cargo test",
      );
      expect(await detailOf("Bash", { command: "FOO=1 /usr/bin/env ls -la" })).toBe("Bash · ls");
      expect(await detailOf("Bash", { command: "ls" })).toBe("Bash · ls");
    });

    test("Bash: secrets in the command never leave the session", async () => {
      for (const command of [
        "curl -H 'Authorization: Bearer sk-ant-SECRET' https://x.example",
        "API_KEY=hunter2 ./deploy.sh --token abc",
        "export TOKEN=sk-ant-SECRET && echo hi",
        "cat ~/.ssh/id_rsa",
        "echo 'sk-ant-SECRET' | base64",
        'psql "postgres://user:pw@host/db"',
      ]) {
        const d = await detailOf("Bash", { command });
        expect(d).toMatch(/^Bash( · [A-Za-z0-9._+-]+)?$/);
        expect(d).not.toMatch(/SECRET|hunter2|pw|id_rsa|Bearer|postgres/);
      }
      // A subcommand-looking second word of an unknown tool is not shown either.
      expect(await detailOf("Bash", { command: "mytool passwords" })).toBe("Bash · mytool");
    });

    test("files: the file name, unless it looks secret", async () => {
      expect(
        await detailOf("Write", {
          file_path: "/p/docs/notes.md",
          content: "SECRET",
        }),
      ).toBe("Write · notes.md");
      expect(await detailOf("Read", { file_path: "/home/me/.env" })).toBe("Read");
      expect(await detailOf("Read", { file_path: "/home/me/.ssh/id_rsa" })).toBe("Read");
      expect(await detailOf("Edit", { file_path: "/p/config/secrets.yaml" })).toBe("Edit");
      expect(await detailOf("NotebookEdit", { notebook_path: "/p/a.ipynb" })).toBe(
        "NotebookEdit · a.ipynb",
      );
      expect(await detailOf("Edit", { file_path: "/p/Name With Spaces.ts" })).toBe(
        "Edit · Name With Spaces.ts",
      );
    });

    test("web, search, agents and MCP tools", async () => {
      expect(
        await detailOf("WebFetch", {
          url: "https://user:pw@docs.example.com:8443/a?token=x#y",
        }),
      ).toBe("WebFetch · docs.example.com");
      expect(await detailOf("WebSearch", { query: "my secret project name" })).toBe("WebSearch");
      expect(await detailOf("Grep", { pattern: "password", path: "/p" })).toBe("Grep");
      expect(
        await detailOf("Agent", {
          subagent_type: "Explore",
          prompt: "find SECRET",
        }),
      ).toBe("Agent · Explore");
      expect(await detailOf("mcp__openshrimp__show", { widget: {} })).toBe("openshrimp · show");
      expect(await detailOf("mcp__plugin_openshrimp_openshrimp__ask", {})).toBe("openshrimp · ask");
    });

    test("escaped and odd input does not break the call", async () => {
      expect(await detailOf("Bash", { command: 'echo "a\\"b" \n && ls' })).toBe("Bash · echo");
      expect(await detailOf("Bash", { command: "" })).toBe("Bash");
      expect(await detailOf("Bash", { command: "🦐 hi" })).toBe("Bash");
    });
  });

  test("questions and plans need you; failures and interrupts are handled", async () => {
    const { serving, send } = await setup();
    await send("PreToolUse", {
      tool_name: "AskUserQuestion",
      tool_input: { questions: [] },
    });
    await until(() => seen(serving, SID)?.detail === "Question", "question");
    expect(seen(serving, SID)?.status).toBe("needs-you");
    await send("PostToolUse", { tool_name: "AskUserQuestion", tool_input: {} });
    await until(() => seen(serving, SID)?.state === "Working", "answered");
    await send("PreToolUse", {
      tool_name: "ExitPlanMode",
      tool_input: { plan: "# SECRET" },
    });
    await until(() => seen(serving, SID)?.detail === "Review plan", "plan");
    await send("PostToolUseFailure", {
      tool_name: "Bash",
      tool_input: { command: "x" },
      error: "Exit code 1",
      is_interrupt: false,
    });
    await until(() => seen(serving, SID)?.state === "Working", "working after a failure");
    // The user pressed Esc: no Stop is coming, so the interrupt itself ends the turn.
    await send("PostToolUseFailure", {
      tool_name: "Bash",
      tool_input: {},
      error: "interrupted",
      is_interrupt: true,
    });
    await until(() => seen(serving, SID)?.state === "Done", "interrupted");
    expect(seen(serving, SID)?.detail).toBe("Interrupted");
    // An API error ends a turn too.
    await send("UserPromptSubmit", { prompt: "go" });
    await until(() => seen(serving, SID)?.state === "Working", "working");
    await send("StopFailure", { error: "rate_limit", error_details: "429" });
    await until(() => seen(serving, SID)?.state === "Failed", "stop failure");
    expect(seen(serving, SID)).toMatchObject({
      status: "notice",
      detail: "Error · rate limit",
    });
  });

  test("notifications: questions need you, other types are ignored", async () => {
    const { serving, send } = await setup();
    await send("Notification", {
      notification_type: "elicitation_dialog",
      message: "Pick one",
    });
    await until(() => seen(serving, SID)?.detail === "Question", "elicitation");
    expect(seen(serving, SID)?.status).toBe("needs-you");
    await send("Stop");
    await until(() => seen(serving, SID)?.state === "Done", "done");
    for (const t of ["auth_success", "elicitation_complete", "plugin_notification"]) {
      await send("Notification", { notification_type: t, message: "hi" });
    }
    await Bun.sleep(100);
    expect(seen(serving, SID)?.state).toBe("Done");
    // A permission notification (it never names the tool) from a session that was not asking
    // yet (a sandboxed command's network request): needs you, with nothing more to say.
    await send("Notification", {
      notification_type: "permission_prompt",
      message: "Claude needs your permission",
    });
    await until(() => seen(serving, SID)?.state === "Needs you", "permission");
    expect(seen(serving, SID)).toMatchObject({
      status: "needs-you",
      detail: undefined,
    });
    // Events we don't report change nothing.
    await send("SubagentStop", { agent_id: "a1", agent_type: "Explore" });
    await send("PreCompact", { trigger: "auto" });
    await Bun.sleep(100);
    expect(seen(serving, SID)?.state).toBe("Needs you");
  });

  test("subagent tool calls carry the session id and show on the same agent", async () => {
    const { serving, send } = await setup();
    await send("PreToolUse", {
      agent_id: "agent-abc",
      agent_type: "Explore",
      tool_name: "Grep",
      tool_input: { pattern: "x" },
    });
    expect(await until(() => seen(serving, SID), "agent")).toMatchObject({
      detail: "Grep",
    });
  });

  test("subagents (#306): start, their tool calls and stop; the session counts those at work", async () => {
    const { serving, send, token, url } = await setup();
    const status = async (id: string) => {
      const r = await fetch(`${url}/api/agents/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return r.status === 200 ? ((await r.json()) as Record<string, unknown>) : null;
    };
    await send("UserPromptSubmit", { prompt: "Look around the code" });
    await until(() => seen(serving, SID), "session");
    await send("SubagentStart", { agent_id: "a1", agent_type: "Explore" });
    await until(() => seen(serving, SID)?.project === "openshrimp +1", "count 1");
    expect(await status("a1")).toMatchObject({
      parent: SID,
      source: "claude-code",
      state: "working",
      widget: `agent-${SID}`,
    });
    expect(await status(SID)).toMatchObject({ source: "claude-code" });
    // A plugin's agent (scoped type) and an internal one (no type: never reported).
    await send("SubagentStart", { agent_id: "a2", agent_type: "my-plugin:reviewer" });
    await send("SubagentStart", { agent_id: "a3", agent_type: "" });
    await until(() => seen(serving, SID)?.project === "openshrimp +2", "count 2");
    // A subagent's tool call: the session's detail as before, and the subagent is heard from.
    await send("PreToolUse", {
      agent_id: "a1",
      agent_type: "Explore",
      tool_name: "Read",
      tool_input: { file_path: "/x/notes.md" },
    });
    await until(() => seen(serving, SID)?.detail === "Read · notes.md", "detail");
    // The main thread's tool with an argument named agent_id: not a subagent.
    await send("PreToolUse", {
      tool_name: "mcp__tasks__stop",
      tool_input: { agent_id: "zzz", agent_type: "Explore" },
    });
    await Bun.sleep(100);
    expect(await status("zzz")).toBeNull();
    expect(await status("a3")).toBeNull();
    // A stop, also one that never had a start.
    await send("SubagentStop", { agent_id: "a1", agent_type: "Explore" });
    await send("SubagentStop", { agent_id: "nope", agent_type: "Explore" });
    await until(() => seen(serving, SID)?.project === "openshrimp +1", "count 1 again");
    expect(await status("a1")).toBeNull();
    // The session's end takes the rest.
    await send("SessionEnd", { reason: "exit" });
    await until(() => !seen(serving, SID), "gone");
    expect(await status("a2")).toBeNull();
  });

  test("subagents as Claude Code 2.1.346 sent them (captured, names and paths replaced)", async () => {
    // Its own fields first, then tool_input: the script reads agent_id and agent_type only there.
    const { serving, dir, env } = await setup();
    const lines = readFileSync(
      join(import.meta.dir, "fixtures/claude-code-2.1.346-subagent.jsonl"),
      "utf8",
    )
      .trim()
      .split("\n")
      .map((l) => l.replaceAll('"cwd":"/home/user/src/example"', `"cwd":${JSON.stringify(dir)}`));
    const sid = (JSON.parse(lines[0]!) as Event).session_id as string;
    for (const l of lines) {
      expect(l).toContain('"agent_id"');
      if (l.includes('"tool_input"'))
        expect(l.indexOf('"agent_id"')).toBeLessThan(l.indexOf('"tool_input"'));
    }
    const run = async (input: string | Event) =>
      expect(await hook(input, env)).toMatchObject({ code: 0, out: "", err: "" });
    await run({ ...event("UserPromptSubmit", { prompt: "Read a.txt" }, dir), session_id: sid });
    await until(() => seen(serving, sid), "session");
    const [start, tool, stop] = lines;
    await run(start!);
    await until(() => seen(serving, sid)?.project === "openshrimp +1", "count");
    await run(tool!);
    await until(() => seen(serving, sid)?.detail === "Read · a.txt", "detail");
    expect(seen(serving, sid)?.project).toBe("openshrimp +1");
    await run(stop!);
    await until(() => seen(serving, sid)?.project === "openshrimp", "count gone");
  });

  test("subagent reports carry no project, so a hub before #306 refuses them", async () => {
    const got: { method: string; path: string; body: string }[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (req) => {
        got.push({
          method: req.method,
          path: new URL(req.url).pathname,
          body: await req.text(),
        });
        return new Response("{}");
      },
    });
    cleanups.push(() => server.stop(true));
    const env = { OPENSHRIMP_URL: `http://127.0.0.1:${server.port}`, OPENSHRIMP_TOKEN: "t0k" };
    for (const [name, extra] of [
      ["SubagentStart", { agent_id: "a1", agent_type: "Explore" }],
      [
        "PreToolUse",
        { agent_id: "a1", agent_type: "Explore", tool_name: "Grep", tool_input: { pattern: "x" } },
      ],
      ["SubagentStop", { agent_id: "a1", agent_type: "Explore" }],
    ] as const) {
      const r = await hook(event(name, extra), env);
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
    }
    await until(() => got.length >= 4, "four calls");
    const child = got.filter((g) => g.path === "/api/agents/a1");
    expect(child.map((g) => g.method).sort()).toEqual(["DELETE", "PUT", "PUT"]);
    const bodies = child.filter((g) => g.method === "PUT").map((g) => JSON.parse(g.body));
    expect(bodies).toContainEqual({
      parent: SID,
      state: "working",
      source: "claude-code",
      headline: "Explore",
      headlineFrom: "type",
    });
    expect(bodies).toContainEqual({
      parent: SID,
      state: "working",
      source: "claude-code",
      detail: "Grep",
    });
    for (const b of bodies) expect(b).not.toHaveProperty("project");
    // The subagent's tool call still reports to the session, as before.
    const session = got.find((g) => g.path === `/api/agents/${SID}`)!;
    expect(JSON.parse(session.body)).toMatchObject({ state: "working", detail: "Grep" });
  });

  test("project: the directory's name, the main repo's name in a worktree, no branch", async () => {
    const { serving, token } = start();
    const run = async (dir: string, session: string, cwd = dir) => {
      const env = {
        OPENSHRIMP_URL: serving.url,
        OPENSHRIMP_TOKEN: token,
        CLAUDE_PROJECT_DIR: dir,
      };
      await hook(
        {
          ...event("UserPromptSubmit", { prompt: "x" }, cwd),
          session_id: session,
        },
        env,
      );
      return (await until(() => seen(serving, session), "agent")).project;
    };
    const main = project("shrimp-app", "main");
    expect(await run(main, "s-main")).toBe("shrimp-app");
    // A subdirectory is still the project.
    mkdirSync(join(main, "src/deep"), { recursive: true });
    expect(await run(join(main, "src/deep"), "s-sub")).toBe("shrimp-app");
    // The directory Claude Code started in wins over where it has cd'd to since.
    expect(await run(main, "s-cd", join(main, "src/deep"))).toBe("shrimp-app");
    // A worktree: the main repository's name.
    const wt = join(temp("worktree"), "wt-checkout");
    sh(main, "git", "worktree", "add", "-q", "-b", "feature/x", wt);
    expect(await run(wt, "s-wt")).toBe("shrimp-app");
    const plain = join(temp("plain"), "notes");
    mkdirSync(plain);
    expect(await run(plain, "s-plain")).toBe("notes");
    const long = project("a-very-long-project-name-indeed", "feature/branch-name");
    expect(await run(long, "s-long")).toBe("a-very-long-project-name");
  });

  describe("the headline: the session's title, else the prompt's first line, in plain words", () => {
    /** One prompt; what the screen's headline says. */
    const headlineOf = async (
      prompt: string,
      opts: { env?: Record<string, string>; transcript?: string[] } = {},
    ) => {
      const { serving, token } = start();
      const dir = project();
      let transcript_path = "/nowhere/transcript.jsonl";
      if (opts.transcript) {
        transcript_path = join(temp("transcript"), "session.jsonl");
        writeFileSync(transcript_path, opts.transcript.join("\n") + "\n");
      }
      const env = {
        OPENSHRIMP_URL: serving.url,
        OPENSHRIMP_TOKEN: token,
        CLAUDE_PROJECT_DIR: dir,
        ...opts.env,
      };
      const r = await hook({ ...event("UserPromptSubmit", { prompt }, dir), transcript_path }, env);
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
      return (await until(() => seen(serving, SID), "agent")).headline;
    };

    test("the first line that says something, markdown gone, cut at a word boundary", async () => {
      expect(await headlineOf("Fix the login redirect")).toBe("Fix the login redirect");
      expect(
        await headlineOf("Fix the login redirect\n\nIt loops forever when the cookie is stale."),
      ).toBe("Fix the login redirect");
      expect(await headlineOf("\n\n  ## **Refactor** the `auth` _middleware_\n- one\n- two")).toBe(
        "Refactor the auth middleware",
      );
      expect(
        await headlineOf("> - [Read the docs](https://example.com/docs?token=abc) first"),
      ).toBe("Read the docs first");
      expect(await headlineOf("1. [ ] ~~Old~~ new plan for snake_case_names")).toBe(
        "Old new plan for snake_case_names",
      );
      expect(
        await headlineOf("```sh\nnpm ERR! SECRET in the log\n```\nwhy does this fail?\n"),
      ).toBe("why does this fail?");
      const long = "Refactor the authentication middleware so that sessions survive a restart";
      expect(await headlineOf(long)).toBe("Refactor the authentication middleware…");
      expect(await headlineOf(long)).toBe(cutWords(long, 40)); // the hub's rule, the same
    });

    test("odd text: quotes, backslashes, URLs with secrets, Unicode, nothing to say", async () => {
      expect(await headlineOf('Rename "foo" to \\bar\tnow')).toBe("Rename 'foo' to bar now");
      expect(await headlineOf("check https://user:pw@ci.example.com/run/1?key=SECRET please")).toBe(
        "check ci.example.com please",
      );
      const de = "Überprüfe die Größenänderung der Überschriften für schmale Spalten";
      expect(await headlineOf(de)).toBe(cutWords(de, 40));
      expect(await headlineOf("🦐 shrimp time")).toBe("🦐 shrimp time");
      expect(await headlineOf("a".repeat(60))).toBe(`${"a".repeat(39)}…`);
      expect(await headlineOf("```\nonly code\n```")).toBeUndefined(); // the stand-in
      expect(await headlineOf("")).toBeUndefined();
    });

    test("the session's title wins when the transcript has one: the user's, else Claude Code's", async () => {
      const line = (o: object) => JSON.stringify(o);
      const turn = line({
        type: "user",
        message: { role: "user", content: "older prompt" },
      });
      const ai = line({
        type: "ai-title",
        aiTitle: "Fix the login loop",
        sessionId: SID,
      });
      const custom = line({
        type: "custom-title",
        customTitle: "Login: **v2**",
        sessionId: SID,
      });
      expect(await headlineOf("do it", { transcript: [turn, ai, turn] })).toBe(
        "Fix the login loop",
      );
      expect(await headlineOf("do it", { transcript: [custom, turn, ai] })).toBe("Login: v2");
      expect(await headlineOf("do it", { transcript: [turn] })).toBe("do it");
      // Only the transcript's tail is read: a title buried under megabytes is not found.
      expect(
        await headlineOf("do it", {
          transcript: [ai, line({ big: "x".repeat(400_000) })],
        }),
      ).toBe("do it");
    });

    // gawk in a UTF-8 locale once rejected a byte range in the script's first awk program, and
    // the hook sent nothing at all (#91). The tests run the hook with a bare environment (the C
    // locale), so each locale is set here. C.UTF-8 is built into glibc (no locale archive).
    const LOCALES = (
      [
        {},
        { LANG: "C" },
        { LC_ALL: "C" },
        { LANG: "C.UTF-8" },
        { LC_ALL: "C.UTF-8" },
        { LANG: "en_US.UTF-8" },
        { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", LC_CTYPE: "en_US.UTF-8" },
      ] as Record<string, string>[]
    ).map((l) =>
      process.env.LOCALE_ARCHIVE ? { ...l, LOCALE_ARCHIVE: process.env.LOCALE_ARCHIVE } : l,
    );

    test.each(LOCALES)("any locale, the same headline from non-ASCII text: %o", async (locale) => {
      const prompt = "Überprüfe die Größenänderung der Überschriften für schmale Spalten";
      expect(await headlineOf(prompt, { env: locale })).toBe(cutWords(prompt, 40));
      expect(await headlineOf("Grüße 🦐 aus Köln", { env: locale })).toBe("Grüße 🦐 aus Köln");
      const title = JSON.stringify({
        type: "custom-title",
        customTitle: "Überschriften: **größer** für 🦐",
        sessionId: SID,
      });
      const turn = JSON.stringify({
        type: "user",
        message: { role: "user", content: "Ärger" },
      });
      expect(
        await headlineOf("Mach weiter, bitte", {
          env: locale,
          transcript: [turn, title],
        }),
      ).toBe("Überschriften: größer für 🦐");
    });

    test.each(LOCALES)("any locale, a non-ASCII project name and question: %o", async (locale) => {
      const { serving, token } = start();
      const dir = project("Größenänderungs-Überschriften-Projekt");
      const env = {
        OPENSHRIMP_URL: serving.url,
        OPENSHRIMP_TOKEN: token,
        CLAUDE_PROJECT_DIR: dir,
        ...locale,
      };
      const r = await hook(
        event(
          "PreToolUse",
          {
            tool_name: "AskUserQuestion",
            tool_input: {
              questions: [{ question: "Soll ich die Größe ändern?", options: [] }],
            },
          },
          dir,
        ),
        env,
      );
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
      // At most 24 characters, never half of one.
      expect(await until(() => seen(serving, SID), "agent")).toMatchObject({
        project: "Größenänderungs-Überschr",
        headline: "Soll ich die Größe ändern?",
        state: "Needs you",
      });
    });

    test("headline=off: no headline and no question leave the session", async () => {
      expect(
        await headlineOf("my secret plan", {
          env: { OPENSHRIMP_HEADLINE: "off" },
        }),
      ).toBe(undefined);
      const cfg = temp("cfg");
      const { serving, token } = start();
      writeFileSync(
        join(cfg, "claude-code.env"),
        `url=${serving.url}\ntoken=${token}\nheadline=off\n`,
      );
      const env = { OPENSHRIMP_CONFIG_DIR: cfg };
      await hook(event("UserPromptSubmit", { prompt: "my secret plan" }), env);
      expect((await until(() => seen(serving, SID), "agent")).headline).toBeUndefined();
      await hook(
        event("PreToolUse", {
          tool_name: "AskUserQuestion",
          tool_input: {
            questions: [{ question: "Ship the secret?", options: [] }],
          },
        }),
        env,
      );
      await until(() => seen(serving, SID)?.state === "Needs you", "needs you");
      expect(seen(serving, SID)?.headline).toBeUndefined();
    });

    test("the headline command (where a small model plugs in) gets the hook input", async () => {
      expect(
        await headlineOf("fix it", {
          env: {
            OPENSHRIMP_HEADLINE_CMD: "grep -q 'fix it' && printf '## Summary: *login*\\n'",
          },
        }),
      ).toBe("Summary: login");
      // Nothing printed (or a failure): the rule without it.
      expect(
        await headlineOf("fix it", {
          env: { OPENSHRIMP_HEADLINE_CMD: "exit 3" },
        }),
      ).toBe("fix it");
    });

    test("once per turn: tools do not change it, Claude's question shows while it asks", async () => {
      const { serving, send } = await setup();
      await send("UserPromptSubmit", { prompt: "Fix the login redirect" });
      await until(() => seen(serving, SID)?.headline === "Fix the login redirect", "headline");
      await send("PreToolUse", {
        tool_name: "Bash",
        tool_input: { command: "bun test" },
      });
      await until(() => seen(serving, SID)?.detail === "Bash · bun test", "tool");
      expect(seen(serving, SID)?.headline).toBe("Fix the login redirect");
      await send("PreToolUse", {
        tool_name: "AskUserQuestion",
        tool_input: {
          questions: [
            {
              question: "Which **database** should\nthe app use?",
              header: "DB",
              options: [{ label: "SQLite" }, { label: "Postgres" }],
              multiSelect: false,
            },
          ],
        },
      });
      await until(() => seen(serving, SID)?.state === "Needs you", "question");
      expect(seen(serving, SID)).toMatchObject({
        headline: "Which database should",
        detail: "Question",
      });
      await send("PostToolUse", {
        tool_name: "AskUserQuestion",
        tool_input: {},
      });
      await until(() => seen(serving, SID)?.state === "Working", "answered");
      expect(seen(serving, SID)?.headline).toBe("Fix the login redirect");
      await send("Stop");
      await send("UserPromptSubmit", { prompt: "Now the logout" });
      await until(() => seen(serving, SID)?.headline === "Now the logout", "next turn");
    });
  });

  test("never breaks a session: silent and quick when nothing is set up or the hub is away", async () => {
    const { token, configDir } = start();
    const quiet = async (input: string | Event, env: Record<string, string>) => {
      const r = await hook(input, env);
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
      return r;
    };
    const dir = project();
    // Nothing configured at all.
    await quiet(event("UserPromptSubmit"), {
      OPENSHRIMP_CONFIG_DIR: temp("empty"),
    });
    // A hub that is not running (a port nothing listens on).
    const closed = serve({
      dev: true,
      port: 0,
      tokens: new TokenStore(temp("c")),
      log: () => {},
    });
    const gone = closed.url;
    await closed.stop();
    const down = await quiet(event("UserPromptSubmit"), {
      OPENSHRIMP_URL: gone,
      OPENSHRIMP_TOKEN: token,
      CLAUDE_PROJECT_DIR: dir,
    });
    expect(down.ms).toBeLessThan(1500);
    const downEnd = await quiet(event("SessionEnd"), {
      OPENSHRIMP_URL: gone,
      OPENSHRIMP_TOKEN: token,
    });
    expect(downEnd.ms).toBeLessThan(1500);
    // Garbage, empty and truncated input.
    const ok = { OPENSHRIMP_URL: gone, OPENSHRIMP_TOKEN: token };
    await quiet("", ok);
    await quiet("not json at all {{{", ok);
    await quiet('{"session_id":"abc","hook_event_name":"PreToolUse","tool_input":{"comm', ok);
    await quiet(JSON.stringify({ ...event("Stop"), session_id: "../../etc/passwd" }), ok);
    // A client file in the config dir is used, and the env can override it.
    writeFileSync(
      join(configDir, "claude-code.env"),
      `# written by openshrimp connect claude-code\nurl=${gone}\ntoken=${token}\n`,
    );
    await quiet(event("Stop"), { OPENSHRIMP_CONFIG_DIR: configDir });
  });

  test("the token only ever goes to a loopback hub", async () => {
    const { token } = start();
    const spy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (req) => {
        seenRequests.push(req.headers.get("authorization") ?? "");
        return new Response(null, { status: 204 });
      },
    });
    const seenRequests: string[] = [];
    cleanups.push(() => spy.stop(true));
    const port = spy.port;
    for (const url of [
      `http://127.0.0.1.evil.example:${port}`,
      `http://localhost.evil.example:${port}`,
      `https://127.0.0.1:${port}`,
      `http://user@127.0.0.1:${port}`,
      `http://192.0.2.7:${port}`,
    ]) {
      const r = await hook(event("UserPromptSubmit"), {
        OPENSHRIMP_URL: url,
        OPENSHRIMP_TOKEN: token,
      });
      expect(r).toMatchObject({ code: 0, out: "", err: "" });
    }
    await Bun.sleep(200);
    expect(seenRequests).toEqual([]);
    // Control: a loopback URL does reach it.
    await hook(event("UserPromptSubmit"), {
      OPENSHRIMP_URL: `http://127.0.0.1:${port}`,
      OPENSHRIMP_TOKEN: token,
    });
    await until(() => seenRequests.length === 1, "the loopback call");
    expect(seenRequests[0]).toBe(`Bearer ${token}`);
  });

  test("huge hook input (a big tool result) is drained and still reported", async () => {
    const { serving, env } = await setup();
    const big = "x".repeat(5_000_000);
    const r = await hook(
      event("PostToolUse", {
        tool_name: "Read",
        tool_input: { file_path: "/p/a.ts" },
        tool_response: { content: big },
      }),
      env,
    );
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    expect(r.ms).toBeLessThan(2000);
    expect((await until(() => seen(serving, SID), "agent")).detail).toBe("Thinking");
  });

  test("the token never appears in the process list while curl runs", () => {
    const text = readFileSync(SCRIPT, "utf8");
    // The config goes to curl on stdin (-K -); no -H or --header argument carries the token.
    expect(text).toContain("curl -q -K -");
    // No here-document anywhere (#210's review): bash writes those to a temp file, and the
    // config holds the token and the body (the prompt). printf, a shell builtin, pipes it in.
    expect(text).not.toMatch(/<<-?\s*['"]?[A-Z]/);
    expect(text.match(/printf '%s\\n' [^\n]*\n?[^|]*\| curl -q -K -/g)?.length).toBe(2);
    expect(text).not.toMatch(/curl[^\n]*(-H|--header)\b/);
  });
});

describe("the prompt for the headline (#209): only what the hub asks for", () => {
  type Sent = {
    method: string;
    path: string;
    body: Record<string, unknown> | null;
  };
  /** A hub stand-in: answers GET /api/agents as told, keeps every request. */
  function spyHub(answer: (() => Response) | Record<string, unknown> | null) {
    const sent: Sent[] = [];
    const spy = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        const text = await req.text();
        sent.push({
          method: req.method,
          path,
          body: text ? JSON.parse(text) : null,
        });
        if (req.method === "GET" && path === "/api/agents") {
          if (typeof answer === "function") return answer();
          if (answer) return Response.json({ headline: answer });
          return Response.json({ error: "not found" }, { status: 404 });
        }
        return Response.json({ widget: "agent-x" });
      },
    });
    cleanups.push(() => spy.stop(true));
    return { url: `http://127.0.0.1:${spy.port}`, sent };
  }
  /** One prompt through the script; the PUT's body (and every request made). */
  async function put(
    answer: Parameters<typeof spyHub>[0],
    prompt: string,
    opts: { env?: Record<string, string>; transcript?: string[] } = {},
  ) {
    const { url, sent } = spyHub(answer);
    const dir = project();
    let transcript_path = "/nowhere/transcript.jsonl";
    if (opts.transcript) {
      transcript_path = join(temp("transcript"), "session.jsonl");
      writeFileSync(transcript_path, opts.transcript.join("\n") + "\n");
    }
    const r = await hook(
      { ...event("UserPromptSubmit", { prompt }, dir), transcript_path },
      {
        OPENSHRIMP_URL: url,
        OPENSHRIMP_TOKEN: "osh_test",
        CLAUDE_PROJECT_DIR: dir,
        ...opts.env,
      },
    );
    expect(r).toMatchObject({ code: 0, out: "", err: "" });
    const p = await until(() => sent.find((s) => s.method === "PUT"), "the report");
    return { body: p.body!, sent };
  }
  const ALL = { source: "prompt", promptMax: 8000 };
  const PROMPT =
    'Please find out why the "OTA" update stalls at 80 %.\n\nSteps:\n- flash\n- reboot\n\n```\nlog: C:\\temp\\x\n```\nThanks 🦐 Größe';
  const ELLIPSIS = "…";

  test('"prompt": the whole prompt as one line of plain text, next to the headline and where it came from', async () => {
    const { body, sent } = await put(ALL, PROMPT);
    expect(sent.map((s) => `${s.method} ${s.path}`)).toEqual([
      "GET /api/agents",
      `PUT /api/agents/${SID}`,
    ]);
    expect(body).toMatchObject({
      project: "openshrimp",
      state: "working",
      headline: "Please find out why the 'OTA' update…",
      headlineFrom: "prompt",
      prompt:
        "Please find out why the 'OTA' update stalls at 80 %. Steps: - flash - reboot ``` log: C: temp x ``` Thanks 🦐 Größe",
    });
    // A title is still the headline; the prompt goes with it.
    const title = JSON.stringify({
      type: "ai-title",
      aiTitle: "Fix the OTA stall",
    });
    const t = await put(ALL, PROMPT, { transcript: [title] });
    expect(t.body).toMatchObject({
      headline: "Fix the OTA stall",
      headlineFrom: "title",
    });
    expect(t.body.prompt).toStartWith("Please find out");
    // Odd escapes: an escaped backslash before an n, a control character, a lone quote.
    const odd = await put(ALL, 'a literal \\n here,\u0007 a bell and a " quote in a long prompt');
    expect(odd.body.prompt).toBe("a literal n here, a bell and a ' quote in a long prompt");
  });

  test("the cap: 8,000 characters (or fewer when the hub says so), the start kept, '…' where it was cut", async () => {
    const start = "Bitte prüfe, warum die Größenänderung hängt, zebrafinch. ";
    const long = `${start}${"Überall Ärger mit Öl. ".repeat(500)}kingfisher`;
    const locales: Record<string, string>[] = [
      { LC_ALL: "C" },
      { LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" },
    ];
    for (const env of locales) {
      const { body } = await put(ALL, long, { env });
      const p = String(body.prompt);
      expect([...p].length).toBeLessThanOrEqual(8000);
      expect([...p].length).toBeGreaterThan(7990);
      expect(p).toStartWith(start.trim());
      expect(p).toEndWith(ELLIPSIS);
      expect(p).not.toContain("kingfisher");
      expect(p).not.toContain("\uFFFD"); // never half a character
    }
    const fewer = await put({ source: "prompt", promptMax: 100 }, long);
    expect([...String(fewer.body.prompt)].length).toBeLessThanOrEqual(100);
    expect([...String(fewer.body.prompt)].length).toBeGreaterThan(95);
    // A hub asking for more than the script ever sends gets 8,000.
    const more = await put({ source: "prompt", promptMax: 50000 }, long);
    expect([...String(more.body.prompt)].length).toBeLessThanOrEqual(8000);
    expect([...String(more.body.prompt)].length).toBeGreaterThan(7990);
    // Longer than the script reads of the event (32 KB): cut where the read ended.
    const huge = await put(ALL, `${"ж".repeat(20000)} kingfisher`);
    expect(String(huge.body.prompt)).toEndWith(ELLIPSIS);
    expect([...String(huge.body.prompt)].length).toBeLessThanOrEqual(8000);
    // review/210: escapes (2 bytes each) that collapse into one space make fewer than 8,000
    // characters out of the 32 KB read, so the read can end inside a 4-byte character: its
    // first bytes must not be sent (invalid UTF-8, a U+FFFD at the hub, or a refused body).
    for (const pad of ["", "x", "xx", "xxxxxx", "xxxxxxx", "xxxxxxxx", "xxxxxxxxx"]) {
      const torn = await put(ALL, `Start here.${pad} ${"😀\n\n\n".repeat(6000)}`);
      expect(String(torn.body.prompt)).toEndWith(ELLIPSIS);
      expect(String(torn.body.prompt)).not.toContain("�");
    }
    // A prompt that fits is sent whole, without the mark.
    expect((await put(ALL, "Fix the login redirect")).body.prompt).toBe("Fix the login redirect");
  });

  test('"first-line", an older hub, no answer: the first line only, as before', async () => {
    for (const answer of [
      { source: "first-line", promptMax: 8000 },
      null, // 404: a hub from before #209
      () => new Response("<!doctype html><title>lab</title>"),
      () => new Response(null, { status: 500 }),
    ]) {
      const { body } = await put(answer, PROMPT);
      expect(body).toMatchObject({
        headline: "Please find out why the 'OTA' update…",
        headlineFrom: "prompt",
      });
      expect(body.prompt).toBeUndefined();
    }
  });

  test('"off": nothing of the prompt, not even its first line; a title still goes', async () => {
    const off = { source: "off", promptMax: 8000 };
    const { body } = await put(off, PROMPT);
    expect(body.headline).toBeUndefined();
    expect(body.headlineFrom).toBeUndefined();
    expect(body.prompt).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("OTA");
    const title = JSON.stringify({
      type: "custom-title",
      customTitle: "OTA work",
    });
    const t = await put(off, PROMPT, { transcript: [title] });
    expect(t.body).toMatchObject({
      headline: "OTA work",
      headlineFrom: "title",
    });
    expect(t.body.prompt).toBeUndefined();
  });

  test("headline=off asks nothing and sends nothing; a headline command is the headline, no prompt goes", async () => {
    const quiet = await put(ALL, PROMPT, {
      env: { OPENSHRIMP_HEADLINE: "off" },
    });
    expect(quiet.sent.map((s) => s.method)).toEqual(["PUT"]);
    expect(JSON.stringify(quiet.body)).not.toContain("OTA");
    const cmd = await put(ALL, PROMPT, {
      env: { OPENSHRIMP_HEADLINE_CMD: "printf 'OTA stall\\n'" },
    });
    expect(cmd.body).toMatchObject({
      headline: "OTA stall",
      headlineFrom: "command",
    });
    expect(cmd.body.prompt).toBeUndefined();
    // Tool calls never ask and never carry a prompt.
    const { url, sent } = spyHub(ALL);
    await hook(event("PreToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }), {
      OPENSHRIMP_URL: url,
      OPENSHRIMP_TOKEN: "osh_test",
    });
    await until(() => sent.length === 1, "the report");
    expect(sent[0]).toMatchObject({ method: "PUT" });
    expect(sent[0]!.body!.prompt).toBeUndefined();
  });

  test("through a real hub with a cheap model: the headline is written from the prompt", async () => {
    const configDir = temp("config");
    writeFileSync(
      join(configDir, "brain.json"),
      JSON.stringify({ cheap: { acp: { agent: "claude-code" } } }),
    );
    const tokens = new TokenStore(configDir);
    const brain = new FakeBrain(() => [{ text: "Language: English\nopenshrimp: OTA stall" }]);
    const serving = serve({
      dev: true,
      port: 0,
      tokens,
      log: () => {},
      version: "test",
      dataDir: temp("data"),
      builtins: false,
      makeBrain: () => brain,
    });
    cleanups.push(() => serving.stop());
    new FakeDevice(serving.hub).send(hello());
    const { token } = tokens.create("claude-code");
    const dir = project();
    await hook(event("UserPromptSubmit", { prompt: `${PROMPT} zebrafinch` }, dir), {
      OPENSHRIMP_URL: serving.url,
      OPENSHRIMP_TOKEN: token,
      CLAUDE_PROJECT_DIR: dir,
    });
    expect(
      (
        await until(
          () => seen(serving, SID)?.headline === "OTA stall" && seen(serving, SID),
          "the headline",
        )
      ).project,
    ).toBe("openshrimp");
    expect(brain.sent[0]).toContain("zebrafinch");
    expect(brain.sent[0]).toContain('project is called "openshrimp"');
  });
});

describe("the plugin's files", () => {
  const json = (p: string) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

  test("hooks.json runs the script for exactly the events the docs promise", () => {
    const { hooks } = json("hooks/hooks.json");
    expect(Object.keys(hooks).sort()).toEqual(
      [
        "Notification",
        "PermissionRequest",
        "PostToolUse",
        "PostToolUseFailure",
        "PreToolUse",
        "SessionEnd",
        "Stop",
        "StopFailure",
        "SubagentStart",
        "SubagentStop",
        "UserPromptSubmit",
      ].sort(),
    );
    for (const groups of Object.values(hooks) as {
      hooks: Record<string, unknown>[];
    }[][])
      for (const g of groups)
        for (const h of g.hooks) {
          expect(h).toMatchObject({ type: "command", command: "sh" });
          expect(h.args).toEqual(["${CLAUDE_PLUGIN_ROOT}/hooks/report.sh"]);
          expect(h.timeout).toBeLessThanOrEqual(5);
        }
  });

  test("the marketplace lists the plugin from this folder, names agree", () => {
    const plugin = json(".claude-plugin/plugin.json");
    const market = JSON.parse(
      readFileSync(join(ROOT, "../../.claude-plugin/marketplace.json"), "utf8"),
    );
    expect(market.plugins).toHaveLength(1);
    expect(market.plugins[0]).toMatchObject({
      name: plugin.name,
      source: "./integrations/claude-code",
    });
  });
});
