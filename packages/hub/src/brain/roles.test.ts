import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeProvider, loadRoles, parseRoles } from "./roles.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});
const dir = () => {
  const d = mkdtempSync(join(tmpdir(), "osh-roles-"));
  dirs.push(d);
  return d;
};

describe("the roles config", () => {
  test("no file: no roles, no error", () => {
    const d = dir();
    expect(loadRoles(d)).toEqual({
      ok: true,
      file: join(d, "brain.json"),
      exists: false,
      roles: {},
    });
  });

  test("both roles", () => {
    const d = dir();
    writeFileSync(
      join(d, "brain.json"),
      JSON.stringify({
        assistant: { acp: { agent: "claude-code", model: "sonnet" } },
        cheap: { api: { baseUrl: "http://127.0.0.1:11434/v1", model: "qwen3:4b" } },
      }),
    );
    const r = loadRoles(d);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.roles.assistant).toEqual({ acp: { agent: "claude-code", model: "sonnet" } });
    expect(describeProvider(r.roles.assistant!)).toBe("claude-code (sonnet)");
    expect(describeProvider(r.roles.cheap!)).toBe("api qwen3:4b at http://127.0.0.1:11434/v1");
  });

  test("keys never go in it", () => {
    for (const raw of [
      { assistant: { acp: { agent: "claude-code", apiKey: "sk-x" } } },
      { cheap: { api: { baseUrl: "https://example.com/v1", model: "m", api_key: "x" } } },
      { assistant: { acp: { agent: "claude-code", env: { ANTHROPIC_API_KEY: "x" } } } },
      { token: "x" },
    ]) {
      const r = parseRoles(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain("keys never go in this file");
    }
  });

  test("unknown agents, fields and roles, a bad address, not JSON: refused with the reason", () => {
    const bad = (raw: unknown, part: string) => {
      const r = parseRoles(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain(part);
    };
    bad({ assistant: { acp: { agent: "gemini" } } }, "assistant.acp.agent");
    bad({ assistant: { acp: { agent: "claude-code", command: ["x"] } } }, "assistant.acp");
    bad({ helper: { acp: { agent: "claude-code" } } }, "helper");
    bad({ cheap: { api: { baseUrl: "file:///etc/passwd", model: "m" } } }, "cheap.api.baseUrl");
    bad(
      { assistant: { acp: { agent: "claude-code" }, api: { baseUrl: "http://x", model: "m" } } },
      "assistant",
    );
    const d = dir();
    writeFileSync(join(d, "brain.json"), "{ nope");
    const r = loadRoles(d);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("not JSON");
  });
});
