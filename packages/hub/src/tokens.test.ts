import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { roleOf, TokenStore } from "./tokens.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const store = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-tokens-"));
  dirs.push(d);
  return new TokenStore(d);
};

test("grants are stored with the token; none means watched", () => {
  const tokens = store();
  const a = tokens.create("assistant", { grants: ["compose"] });
  const w = tokens.create("watched");
  expect(tokens.verify(a.token)?.grants).toEqual(["compose"]);
  expect(tokens.verify(w.token)?.grants).toEqual([]);
  expect(roleOf(tokens.verify(a.token)!.grants)).toBe("assistant");
  expect(roleOf(tokens.verify(w.token)!.grants)).toBe("watched");
  expect(readFileSync(tokens.file, "utf8")).toContain('"grants": [\n        "compose"\n      ]');
});

test("a token from before grants (or with an unknown grant) is watched", () => {
  const tokens = store();
  const { token, record } = tokens.create("old", { grants: ["compose"] });
  const legacy = { id: record.id, name: "old", hash: record.hash, created: record.created };
  writeFileSync(tokens.file, JSON.stringify({ version: 1, tokens: [legacy] }));
  expect(tokens.verify(token)).toMatchObject({ name: "old", grants: [] });
  writeFileSync(
    tokens.file,
    JSON.stringify({ version: 1, tokens: [{ ...legacy, grants: ["root", "compose"] }] }),
  );
  expect(tokens.verify(token)?.grants).toEqual(["compose"]);
});
