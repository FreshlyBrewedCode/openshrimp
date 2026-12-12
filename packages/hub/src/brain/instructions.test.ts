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

  test("no echo of the request; a word when the screen says it all", () => {
    expect(ASSISTANT_INSTRUCTIONS).toContain("Never repeat what the user asked");
    expect(REPLY_TOOL.description).toContain("never repeat what the user asked");
    expect(REPLY_TOOL.description).toContain('"Done." is enough when the screen says it all');
  });

  test('the reminders\' action already takes a relative time ("+30m"): the instructions point to it', () => {
    expect(reminders.actions.add.params.at.description).toContain('"+30m"');
    expect(ASSISTANT_INSTRUCTIONS).toContain("A relative time goes to reminders_add as it is");
  });
});
