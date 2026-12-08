import { describe, expect, test } from "bun:test";
import { mcpFullSchema } from "./config.ts";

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
