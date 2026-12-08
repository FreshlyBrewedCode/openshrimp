import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { CORE_FIXTURES_DIR, coreFixtures } from "./core-fixtures.ts";

const dir = new URL(`../../../${CORE_FIXTURES_DIR}/`, import.meta.url);

describe("the Rust core's fixtures", () => {
  test("are fresh (run `bun run core:fixtures` after changing scenarios, tokens or layout)", () => {
    const files = coreFixtures();
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort(),
    ).toEqual(Object.keys(files).sort());
    for (const [name, content] of Object.entries(files))
      expect(readFileSync(new URL(name, dir), "utf8")).toBe(content);
  });
});
