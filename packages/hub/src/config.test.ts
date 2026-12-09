import { describe, expect, test } from "bun:test";
import { agentsDoneAfter, mcpFullSchema } from "./config.ts";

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
