import { describe, expect, test } from "bun:test";
import reminders from "../apps/builtin/reminders.json" with { type: "json" };
import { REPLY_TOOL } from "../mcp.ts";
import { ASSISTANT_INSTRUCTIONS, assistantInstructions } from "./index.ts";

/**
 * What the spoken playtest asked of the brain's words (instructions.md, the reply tool, the
 * reminders' action): the time from the hub's line, relative times as such, no echo.
 */
describe("the brain's instructions after the spoken playtest", () => {
  test("the time comes with every sentence: never a command to read the clock", () => {
    expect(ASSISTANT_INSTRUCTIONS).toContain("the user's local date, time, zone and offset now");
    expect(ASSISTANT_INSTRUCTIONS).toContain("never run a command to read the clock");
    expect(ASSISTANT_INSTRUCTIONS).toContain('("in 15 minutes": at "+15m")');
    expect(assistantInstructions("none")).not.toContain("{{tools}}");
  });

  test("no echo of the request", () => {
    expect(ASSISTANT_INSTRUCTIONS).toContain("Never repeat what the user asked");
    expect(REPLY_TOOL.description).toContain("never repeat what the user asked");
  });

  test('a reply before the work is "On it.", never "Done."; a failure after it goes out with say', () => {
    // The reply comes first and the work after, so "Done." there could come before a tool fails.
    expect(ASSISTANT_INSTRUCTIONS).toContain('A reply before the work says "On it."');
    expect(ASSISTANT_INSTRUCTIONS).toContain(
      'never "Done.": "Done." only once the tools have succeeded',
    );
    expect(ASSISTANT_INSTRUCTIONS).toContain(
      "If the work fails after that reply, say so with say.",
    );
    expect(REPLY_TOOL.description).toContain(
      'Before the work "On it." is enough; "Done." only after the tools succeeded.',
    );
    expect(REPLY_TOOL.description).toContain("If the work then fails, tell the user with say.");
    // No line tells it that "Done." may stand in for the work before it ran.
    expect(ASSISTANT_INSTRUCTIONS).not.toContain('"Done." / "On it."');
    expect(REPLY_TOOL.description).not.toContain('"Done." is enough');
  });

  test('the reminders\' action already takes a relative time ("+30m"): the instructions point to it', () => {
    expect(reminders.actions.add.params.at.description).toContain('"+30m"');
    expect(ASSISTANT_INSTRUCTIONS).toContain("A relative time goes to reminders_add as it is");
  });
});
