import { describe, expect, test } from "bun:test";
import { SIGN_IN_FAIL_DELAY_MS } from "./device-auth.ts";
import { Hub } from "./hub.ts";
import { RefusalLog, REFUSAL_LOG_LIMIT } from "./refusal-log.ts";
import { deviceKey, FakeDevice, ManualClock, signedHello } from "./test-kit.ts";

const MINUTE = 60_000;

describe("the refusal log", () => {
  function setup(limit = 3) {
    const clock = new ManualClock();
    const lines: string[] = [];
    const log = new RefusalLog((l) => lines.push(l), clock, limit);
    return { clock, lines, log };
  }

  test("a few refusals are logged as they come", () => {
    const { clock, lines, log } = setup();
    log.line("a");
    log.line("b");
    log.line("c");
    expect(lines).toEqual(["a", "b", "c"]);
    clock.advance(10 * MINUTE);
    expect(lines).toEqual(["a", "b", "c"]); // nothing more, even after the window
  });

  test("after the limit: one notice, then a summary a minute, then back to normal", () => {
    const { clock, lines, log } = setup();
    for (let i = 1; i <= 100; i++) log.line(`refused ${i}`);
    expect(lines).toHaveLength(3 + 1);
    expect(lines.slice(0, 3)).toEqual(["refused 1", "refused 2", "refused 3"]);
    expect(lines[3]).toContain("more than 3 in a minute");
    clock.advance(MINUTE);
    expect(lines.at(-1)).toBe("refusals: 100 in the last minute");
    // Still flooding in the next minute: another summary, no single lines.
    for (let i = 0; i < 40; i++) log.line("again");
    clock.advance(MINUTE);
    expect(lines.at(-1)).toBe("refusals: 40 in the last minute");
    expect(lines).toHaveLength(3 + 1 + 1 + 1);
    // It calms down: fewer than the limit in a minute ends the counting.
    log.line("quiet");
    clock.advance(MINUTE);
    expect(lines.at(-1)).toBe("refusals: 1 in the last minute; back to one line each");
    const n = lines.length;
    log.line("normal again");
    expect(lines).toHaveLength(n + 1);
    expect(lines.at(-1)).toBe("normal again");
    clock.advance(10 * MINUTE);
    expect(lines).toHaveLength(n + 1); // and silent when idle
  });

  test("close stops the timer", () => {
    const { clock, lines, log } = setup();
    for (let i = 0; i < 10; i++) log.line("x");
    log.close();
    clock.advance(5 * MINUTE);
    expect(lines).toHaveLength(3 + 1);
  });
});

describe("a flood of refused connections in the hub", () => {
  test("one line per refusal until the limit, then a notice and a summary a minute", () => {
    const clock = new ManualClock();
    const lines: string[] = [];
    const hub = new Hub({ dev: true, clock, log: (l) => lines.push(l) });
    const stranger = deviceKey();
    const refuse = () => {
      const d = new FakeDevice(hub, { lan: true, remote: "192.0.2.7" });
      d.send(signedHello(stranger, d.challenge!));
      clock.advance(SIGN_IN_FAIL_DELAY_MS);
      expect(d.received.at(-1)).toMatchObject({ t: "error", code: "not-paired" });
    };
    for (let i = 0; i < REFUSAL_LOG_LIMIT; i++) refuse();
    expect(lines.filter((l) => l.startsWith("sign-in refused"))).toHaveLength(REFUSAL_LOG_LIMIT);
    for (let i = 0; i < 30; i++) refuse();
    expect(lines.filter((l) => l.startsWith("sign-in refused"))).toHaveLength(REFUSAL_LOG_LIMIT);
    expect(lines.filter((l) => l.includes("counting further ones"))).toHaveLength(1);
    clock.advance(MINUTE);
    expect(lines.at(-1)).toBe(`refusals: ${REFUSAL_LOG_LIMIT + 30} in the last minute`);
    // Strangers that never say hello are throttled the same way.
    for (let i = 0; i < 25; i++) new FakeDevice(hub, { lan: true, remote: "192.0.2.8" });
    clock.advance(MINUTE);
    expect(lines.filter((l) => l.includes("no hello within"))).toHaveLength(0);
    expect(lines).toContain("refusals: 25 in the last minute");
    hub.close();
  });
});
