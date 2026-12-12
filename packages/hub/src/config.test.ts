import { describe, expect, test } from "bun:test";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { agentsDoneAfter, configDir, dataDir, mcpFullSchema } from "./config.ts";

describe("the test run's dirs (scripts/test-preload.ts)", () => {
  test("no test resolves the real config or data dir, also with the variables cleared", () => {
    const cleared = { ...process.env, OPENSHRIMP_CONFIG_DIR: "", OPENSHRIMP_DATA_DIR: "" };
    for (const dir of [
      configDir(),
      dataDir(),
      configDir(undefined, cleared),
      dataDir(undefined, cleared),
    ]) {
      expect(dir.startsWith(tmpdir())).toBe(true);
      expect(dir.startsWith(join(homedir(), ".config"))).toBe(false);
      expect(dir.startsWith(join(homedir(), ".local"))).toBe(false);
    }
  });
});

describe("mcpFullSchema", () => {
  test("off by default; on with the flag or OPENSHRIMP_MCP_FULL_SCHEMA", () => {
    expect(mcpFullSchema(false, {})).toBe(false);
    expect(mcpFullSchema(true, {})).toBe(true);
    expect(mcpFullSchema(false, { OPENSHRIMP_MCP_FULL_SCHEMA: "1" })).toBe(true);
    expect(mcpFullSchema(false, { OPENSHRIMP_MCP_FULL_SCHEMA: "TRUE" })).toBe(true);
    expect(mcpFullSchema(false, { OPENSHRIMP_MCP_FULL_SCHEMA: "0" })).toBe(false);
    expect(mcpFullSchema(false, { OPENSHRIMP_MCP_FULL_SCHEMA: "" })).toBe(false);
  });
});

describe("agentsDoneAfter", () => {
  test("minutes from the flag or OPENSHRIMP_AGENTS_DONE_AFTER; 0 keeps; nonsense refused", () => {
    expect(agentsDoneAfter(undefined, {})).toBeUndefined();
    expect(agentsDoneAfter("0", {})).toBe(0);
    expect(agentsDoneAfter("2.5", {})).toBe(150_000);
    expect(agentsDoneAfter(undefined, { OPENSHRIMP_AGENTS_DONE_AFTER: "30" })).toBe(1_800_000);
    expect(() => agentsDoneAfter("-1", {})).toThrow("not a number of minutes");
    expect(() => agentsDoneAfter("ten", {})).toThrow("not a number of minutes");
  });
});
