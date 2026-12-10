import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "../server.ts";
import { TokenStore } from "../tokens.ts";
import type { AcpBrain } from "./acp.ts";
import type { BrainEvent } from "./brain.ts";

// The smoke test of the real brain: the pinned adapter, the Claude Code it bundles, a real
// model. Opt-in, never in the gate: OPENSHRIMP_BRAIN_SMOKE=1 (docs/agents/hub.md, "The brain").
// It sends ONE sentence in a temp config and data dir, on whatever Claude Code on this computer
// is signed in with (the login belongs to the harness); the test never reads, copies or changes
// it, nor any Claude Code setting. Claude Code writes the session's transcript under
// ~/.claude/projects/<the temp cwd>/; the test removes that folder.

const SMOKE = process.env.OPENSHRIMP_BRAIN_SMOKE === "1";

describe.skipIf(!SMOKE)("the real brain (smoke test, opt-in)", () => {
  test("one sentence through Claude Code over ACP: fenced, the hub's tools only, an answer", async () => {
    const config = mkdtempSync(join(tmpdir(), "osh-smoke-config-"));
    const data = mkdtempSync(join(tmpdir(), "osh-smoke-data-"));
    writeFileSync(
      join(config, "brain.json"),
      JSON.stringify({ assistant: { acp: { agent: "claude-code" } } }),
    );
    const lines: string[] = [];
    const serving = serve({
      dev: true,
      port: 0,
      tokens: new TokenStore(config),
      dataDir: data,
      log: (l) => lines.push(l),
    });
    const cwd = join(data, "brain", "assistant");
    try {
      await serving.ready;
      const brain = serving.brains.get("assistant") as AcpBrain;
      const t0 = performance.now();
      let first: number | null = null;
      let pids: number[] = [];
      const events: BrainEvent[] = [];
      for await (const e of brain.send(
        "What is on the screen right now? Answer in at most five words.",
      )) {
        first ??= performance.now() - t0;
        if (!pids.length) pids = brain.pids();
        events.push(e);
      }
      if (!pids.length) pids = brain.pids();
      const total = performance.now() - t0;
      // The brain's token never shows on a command line (`ps` would show it to every user).
      const token = (serving.brains as unknown as { token: string }).token;
      const onCommandLine = pids.filter((pid) => {
        try {
          return readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(token);
        } catch {
          return false;
        }
      });
      const report = {
        end: events.at(-1),
        msToFirstEvent: Math.round(first ?? -1),
        msTurn: Math.round(total),
        tools: brain.lastInit?.tools,
        model: brain.lastInit?.model,
        apiKeySource: brain.lastInit?.apiKeySource,
        toolCalls: events.flatMap((e) => (e.type === "tool" ? [`${e.name} ${e.status}`] : [])),
        text: events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join(""),
        processes: pids.length,
        tokenOnCommandLine: onCommandLine.length > 0,
        log: lines.filter((l) => l.startsWith("brain:")),
      };
      console.log(JSON.stringify(report, null, 2));
      expect(events.at(-1)).toMatchObject({ type: "end", reason: "end_turn" });
      expect(brain.lastInit?.tools.length).toBeGreaterThan(0);
      // The harness's own tools are on by default (ADR 0012); no MCP tool but the hub's.
      const mcpTools = brain.lastInit?.tools.filter((t) => t.startsWith("mcp__")) ?? [];
      expect(mcpTools.length).toBeGreaterThan(0);
      expect(mcpTools.every((t) => t.startsWith("mcp__openshrimp__"))).toBe(true);
      expect(onCommandLine).toEqual([]);
    } finally {
      await serving.stop();
      const projects = join(
        process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
        "projects",
      );
      const slug = existsSync(cwd) ? realpathSync(cwd).replace(/[^A-Za-z0-9]/g, "-") : null;
      if (slug?.includes("osh-smoke-data-") && existsSync(join(projects, slug)))
        rmSync(join(projects, slug), { recursive: true, force: true });
      rmSync(config, { recursive: true, force: true });
      rmSync(data, { recursive: true, force: true });
    }
  }, 180_000);
});
