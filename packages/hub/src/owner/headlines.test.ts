import { expect, test } from "bun:test";
import { parseRoles } from "../brain/roles.ts";
import { headlinesState } from "./headlines.ts";

// What the phone says each source sends, and where (#213; docs/agents/claude-code.md, Privacy).
const words = (raw: unknown) => {
  const st = headlinesState(parseRoles(raw));
  return Object.fromEntries(st.sources.map((x) => [x.id, x.words])) as Record<string, string>;
};

test("the words name where the text goes: Claude Code over its login, or the API's host", () => {
  const acp = words({ cheap: { acp: { agent: "claude-code" } } });
  expect(acp.prompt).toContain("whole prompt, up to 8,000 characters");
  expect(acp.prompt).toContain("Claude Code on your hub's computer");
  expect(acp.prompt).toContain("keeps it nowhere");
  expect(acp["first-line"]).toContain("at most 40 characters");
  expect(acp.off).toContain("not even its first line");
  const api = words({
    cheap: { api: { baseUrl: "http://models.example:8080/v1/x?k=1", model: "m" } },
  });
  expect(api.prompt).toContain("API at models.example:8080");
  expect(api.prompt).not.toContain("/v1");
});

test("the default source follows the cheap model; a note when no model writes headlines", () => {
  expect(headlinesState(parseRoles({ cheap: { acp: { agent: "claude-code" } } }))).toMatchObject({
    source: "prompt",
    isDefault: true,
  });
  const api = headlinesState(
    parseRoles({ cheap: { api: { baseUrl: "http://h/v1", model: "m" } } }),
  );
  expect(api).toMatchObject({ source: "first-line", isDefault: true });
  expect(api.note).toBeUndefined();
  const off = headlinesState(
    parseRoles({ cheap: { acp: { agent: "claude-code" } }, agentHeadlines: false }),
  );
  expect(off.note).toContain("off in brain.json");
  expect(
    words({ cheap: { acp: { agent: "claude-code" } }, agentHeadlines: false }).prompt,
  ).not.toContain("Claude Code");
  const broken = headlinesState(parseRoles({ cheap: 1 }));
  expect(broken.problem).toContain("applies when your hub starts again");
});
