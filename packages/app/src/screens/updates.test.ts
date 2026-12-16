import { describe, expect, test } from "bun:test";
import type { HubInfo } from "../hub/types.ts";
import { reloadForVersion, whenOf } from "./updates.tsx";

describe("a hub that refuses the page's vocabulary: one reload, never a loop (#270)", () => {
  const refused: HubInfo["link"] = { kind: "refused", fix: "Update the app.", reason: "version" };
  const memory = () => {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  };

  test("refused for its version: reloads once; refused again after that reload: stays", () => {
    const store = memory();
    let reloads = 0;
    reloadForVersion(refused, store, () => reloads++);
    expect(reloads).toBe(1);
    // The reloaded page (the same session) is refused again: no second reload.
    reloadForVersion(refused, store, () => reloads++);
    reloadForVersion(refused, store, () => reloads++);
    expect(reloads).toBe(1);
    // A link up in between: a later refusal (the hub updated again) gets its one reload.
    reloadForVersion({ kind: "connected" }, store, () => reloads++);
    reloadForVersion(refused, store, () => reloads++);
    expect(reloads).toBe(2);
  });

  test("other refusals, other states, or no session storage: no reload", () => {
    let reloads = 0;
    const removed: HubInfo["link"] = { kind: "refused", fix: "…", reason: "removed" };
    reloadForVersion(removed, memory(), () => reloads++);
    reloadForVersion({ kind: "lost", retryInMs: 0 }, memory(), () => reloads++);
    reloadForVersion(refused, null, () => reloads++);
    const refusing = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {},
      removeItem: () => {},
    };
    reloadForVersion(refused, refusing, () => reloads++);
    expect(reloads).toBe(0);
  });
});

describe("when, in the hub's zone", () => {
  test("today, yesterday, tomorrow, else the date", () => {
    const now = Date.UTC(2026, 11, 16, 12, 0);
    expect(whenOf(Date.UTC(2026, 11, 16, 3, 0), now, "UTC")).toBe("today 03:00");
    expect(whenOf(Date.UTC(2026, 11, 15, 3, 0), now, "UTC")).toBe("yesterday 03:00");
    expect(whenOf(Date.UTC(2026, 11, 17, 3, 0), now, "UTC")).toBe("tomorrow 03:00");
    expect(whenOf(Date.UTC(2026, 11, 14, 3, 0), now, "UTC")).toBe("14 Dec 03:00");
    // The hub's zone decides the day: 23:30 UTC is already tomorrow two hours east.
    expect(whenOf(Date.UTC(2026, 11, 16, 23, 30), now, "Etc/GMT-2")).toBe("tomorrow 01:30");
  });
});
