import { describe, expect, test } from "bun:test";
import { updatesFixture } from "./fixtures.ts";
import { notBack, RESTART_GIVE_UP_MS, restarting } from "./restart.ts";
import type { HubInfo } from "./types.ts";

describe("the hub restarting into its update (#270)", () => {
  const now = 1_800_000_000_000;
  const u = updatesFixture("restarting", now);
  const info = (link: HubInfo["link"]): HubInfo => ({ name: "Home hub", version: "0.2.0", link });

  test("away for a restart: 'Restarting', for as long as the launcher's trial and a minute", () => {
    const away = (ms: number) => info({ kind: "lost", retryInMs: 500, since: now - ms });
    expect(restarting(u, away(20_000), now)).toBe(true);
    expect(notBack(u, away(20_000), now)).toBe(false);
    expect(restarting(u, away(RESTART_GIVE_UP_MS - 1), now)).toBe(true);
    // Six minutes on: the ordinary words, and that it has not come back.
    expect(restarting(u, away(RESTART_GIVE_UP_MS), now)).toBe(false);
    expect(notBack(u, away(RESTART_GIVE_UP_MS), now)).toBe(true);
  });

  test("never for a link that is up or refused, or a run past the hub's step", () => {
    expect(restarting(u, info({ kind: "connected" }), now)).toBe(false);
    const refused = info({ kind: "refused", fix: "…", reason: "version" });
    expect(restarting(u, refused, now)).toBe(false);
    expect(notBack(u, refused, now)).toBe(false);
    const later = updatesFixture("updating", now);
    const lost = info({ kind: "lost", retryInMs: 0, since: now - 10 * 60_000 });
    expect(restarting(later, lost, now)).toBe(false);
    expect(notBack(later, lost, now)).toBe(false);
    // A client that does not say since when: a restart, never given up on by a guess.
    expect(restarting(u, info({ kind: "lost", retryInMs: 0 }), now)).toBe(true);
  });
});
