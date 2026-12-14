import { describe, expect, test } from "bun:test";
import {
  BOARD_C6,
  CHIP_C6,
  encodeManifest,
  LAYOUT_OTA_7M,
  toBase64url,
  type UpdateOffer,
} from "@openshrimp/protocol";
import {
  answer,
  type Around,
  calm,
  cancel,
  choiceAt,
  close,
  GOT_IT_MS,
  GUARD_MS,
  LATER_MS,
  mayOpen,
  NO_ASK,
  offered,
  onScreen,
  open,
  QUIET_MS,
  quiet,
  tick,
} from "./update.ts";

// "Update?" in the simulator: the core's rules (`shrimp_core::update::ask`, its tests), and the
// simulator's own answer to Update (it takes no firmware: `slot`).

function offer(id: number, origin = "auto", seed = 1): UpdateOffer {
  const manifest = encodeManifest({
    name: "openshrimp",
    version: "0.3.0",
    order: 31,
    minOrder: 0,
    floor: 0,
    protocol: 3,
    chip: CHIP_C6,
    board: BOARD_C6,
    layout: LAYOUT_OTA_7M,
    size: 4096,
    sha256: new Uint8Array(32).fill(seed),
    keyId: new Uint8Array(8),
    signature: new Uint8Array(64),
  });
  return { t: "update", id, manifest: toBase64url(manifest), origin };
}

describe('"Update?" in the simulator', () => {
  test("only the hub's own offer asks; the owner's is ignored as before", () => {
    expect(offered(NO_ASK, offer(7, "owner"), 0)).toBeNull();
    const r = offered(NO_ASK, offer(7), 0)!;
    expect(r.reply).toBeNull();
    expect(r.next.asked).toMatchObject({ id: 7, version: "0.3.0", shown: null });
  });

  test("it waits for a calm, quiet minute, and a guard after it showed", () => {
    let s = offered(NO_ASK, offer(7), 0)!.next;
    expect(mayOpen(s, QUIET_MS - 1, true, 0)).toBe(false);
    expect(mayOpen(s, QUIET_MS, false, 0)).toBe(false);
    expect(mayOpen(s, QUIET_MS, true, 0)).toBe(true);
    s = open(s, 60_000);
    expect(onScreen(s, 60_000)).toBe(true);
    expect(answer(s, "update", 59_000, "hold", 61_000)).toBeNull();
    expect(answer(s, "update", 60_000 + GUARD_MS - 1, "tap", 61_000)).toBeNull();
    expect(answer(s, "update", 60_000 + GUARD_MS, "tap", 61_000)).not.toBeNull();
    // Closed unanswered: the quiet minute counts again from there.
    const back = close(s, 70_000);
    expect(onScreen(back, 70_000)).toBe(false);
    expect(mayOpen(back, 70_000 + QUIET_MS - 1, true, 0)).toBe(false);
    expect(mayOpen(back, 70_000 + QUIET_MS, true, 0)).toBe(true);
  });

  test("Later: `approval` after the check, and the same image is not asked again that day", () => {
    let s = open(offered(NO_ASK, offer(7), 0)!.next, 60_000);
    s = answer(s, "later", 61_000, "hold", 61_800)!;
    expect(tick(s, 61_800 + GOT_IT_MS - 1).reply).toBeNull();
    const r = tick(s, 61_800 + GOT_IT_MS);
    expect(r.reply).toEqual({ t: "update-state", id: 7, state: "refused", reason: "approval" });
    expect(offered(r.next, offer(8), 100_000)!.reply).toMatchObject({ id: 8, reason: "approval" });
    expect(offered(r.next, offer(8), 61_800 + LATER_MS)!.reply).toBeNull();
    expect(offered(r.next, offer(9, "auto", 2), 100_000)!.reply).toBeNull();
  });

  test("Update: the simulator has no firmware slot, so it says `slot`", () => {
    let s = open(offered(NO_ASK, offer(7), 0)!.next, 60_000);
    s = answer(s, "update", 61_000, "tap", 61_100)!;
    expect(tick(s, 61_100 + GOT_IT_MS).reply).toMatchObject({ state: "refused", reason: "slot" });
  });

  test("a cancel drops it; a tap answers from its half of the top band", () => {
    const s = offered(NO_ASK, offer(7), 0)!.next;
    expect(cancel(s, 8)).toBe(s);
    expect(cancel(s, 7).asked).toBeNull();
    expect(choiceAt(40, 20)).toBe("later");
    expect(choiceAt(200, 45)).toBe("update");
    expect(choiceAt(200, 46)).toBeNull();
  });

  test("the open shelf is not calm; a hold of left or the edge swipe under way is not quiet", () => {
    const still: Around = { scene: true, ask: false, shelf: false, held: false, touched: false };
    expect(calm(still) && quiet(still)).toBe(true);
    const shelf = { ...still, shelf: true };
    expect(calm(shelf) || quiet(shelf)).toBe(false);
    for (const a of [
      { ...still, held: true },
      { ...still, touched: true },
    ]) {
      expect(calm(a)).toBe(true);
      expect(quiet(a)).toBe(false);
    }
    // The release of the hold is an input: the minute counts from it.
    const s = offered(NO_ASK, offer(7), 0)!.next;
    expect(mayOpen(s, 2 * QUIET_MS, quiet(shelf), 0)).toBe(false);
    expect(mayOpen(s, 2 * QUIET_MS + 1_599, quiet(still), QUIET_MS + 1_600)).toBe(false);
    expect(mayOpen(s, 2 * QUIET_MS + 1_600, quiet(still), QUIET_MS + 1_600)).toBe(true);
  });
});
