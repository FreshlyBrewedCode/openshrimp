import { unregisterDom, wideWindow } from "./test-dom.ts";
import { afterAll, afterEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "./App.tsx";
import { NEXT_CODE, type Fixture, type NetworkFlag } from "./hub/fixtures.ts";
import type { NetworkAction } from "./hub/networks.ts";
import { MockHubClient, type MockOptions } from "./hub/mock.ts";
import { HubError, type RowEdit } from "./hub/types.ts";
import { HubProvider } from "./hub/react.tsx";
import { Router } from "./nav/router.tsx";
import { encodeJoinCode, joinLink, type JoinInput } from "@openshrimp/protocol";
import { PhoneApp, type BootProps, type Running } from "./boot.tsx";
import { memoryStore, type StoredPhone } from "./phone/store.ts";
import { thisDevice, type Support } from "./phone/support.ts";

// The screens, rendered in a DOM (happy-dom, only for these tests) on the mock with no latency:
// what they say, what their buttons do, where back goes. The pictures are in the PR; these pin
// the behaviour.

afterAll(unregisterDom);

let root: Root | null = null;
let mock: MockHubClient | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  mock?.dispose();
  root = mock = null;
  document.body.innerHTML = "";
  // Back to a phone's window, after the screens are gone (no update outside act).
  wideWindow(null);
});

const settle = (ms = 0) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
/**
 * Let timers and React run until `what` holds. Not a fixed wait: the screens' and the mock's
 * timers run later on a loaded machine (a chain of them drifts further each step), the test's
 * own wait does not.
 */
async function until(what: () => boolean, label: string, ms = 10_000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label}`);
    await settle(5);
  }
}

async function open(fixture: Fixture, hash: string, o: MockOptions = {}) {
  history.replaceState(null, "", `/app/#${hash}`);
  mock = new MockHubClient({ latencyMs: 0, signInMs: 0, fixture, ...o });
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () =>
    root!.render(
      <HubProvider client={mock!}>
        <Router>
          <App />
        </Router>
      </HubProvider>,
    ),
  );
  await settle();
  return mock;
}

/** The top layer: a sheet when one is open, else the page. */
const top = (): ParentNode => document.querySelector("dialog[open]") ?? document;
const h1 = () => top().querySelector("h1")?.textContent ?? "";
const nameOf = (b: Element) => (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
const button = (name: string | RegExp) => {
  const all = [...top().querySelectorAll("button")];
  const b = all.find((x) => (typeof name === "string" ? nameOf(x) === name : name.test(nameOf(x))));
  if (!b) throw new Error(`no button "${name}" among: ${all.map(nameOf).join(" | ")}`);
  return b;
};
const click = async (name: string | RegExp) => {
  await act(async () => button(name).click());
  await settle();
};
const text = () => document.body.textContent ?? "";
const hash = () => location.hash;

describe("the home stack", () => {
  test("the state is the headline; the sections in their fixed order", async () => {
    await open("one", "/");
    expect(h1()).toBe("All calm");
    const panes = [...document.querySelectorAll("main > .pane")].map(
      (p) => nameOf(p).split(":")[0],
    );
    expect(panes).toEqual(["Shrimps", "Sent to you", "Apps", "Connections", "Settings"]);
    // No strip on the home stack.
    expect(document.querySelector(".strip")).toBeNull();
  });

  test("asks on top, in orange; an arriving ask goes first; nothing else moves", async () => {
    const m = await open("two-ask", "/");
    expect(h1()).toBe("Needs you");
    await act(async () => void m.arriveAsk("send"));
    const panes = [...document.querySelectorAll("main > .pane")];
    expect(panes.slice(0, 2).every((p) => p.classList.contains("need"))).toBe(true);
    expect(nameOf(panes[0]!)).toStartWith("Mail asks: Send mail to Robin?");
    expect(panes.slice(2).map((p) => nameOf(p).split(":")[0])).toEqual([
      "Shrimps",
      "Sent to you",
      "Apps",
      "Connections",
      "Settings",
    ]);
  });

  test("a pane that needs you opens the ask; the strip's back and the browser's back agree", async () => {
    await open("ask", "/");
    await click(/^Mail asks/);
    expect(hash()).toBe("#/asks/ask-send");
    expect(h1()).toBe("Send mail to Robin?");
    // The browser's back.
    await act(async () => history.back());
    await until(() => hash() === "#/", "home");
    expect(hash()).toBe("#/");
    // The strip's back after a push.
    await click(/^Apps/);
    expect(h1()).toBe("Apps");
    await click("Back");
    await until(() => h1() === "Needs you", "back on the ask list");
    expect(h1()).toBe("Needs you");
  });

  test("back on a place opened cold goes one place up", async () => {
    await open("ask", "/connections/mail");
    expect(h1()).toBe("Approvals");
    await click("Back");
    expect(hash()).toBe("#/connections");
    await click("Back");
    expect(hash()).toBe("#/");
  });

  test("a sign-in that needs doing again shows on the Connections section, in orange", async () => {
    const m = await open("one", "/");
    await act(async () => m.signOut("calendar"));
    const conn = [...document.querySelectorAll("main > .pane")].find((p) =>
      nameOf(p).startsWith("Connections"),
    )!;
    expect(conn.classList.contains("need")).toBe(true);
    expect(nameOf(conn)).toContain("Calendar: sign in again");
  });
});

describe("Sent to you", () => {
  const pageId = "00000000-0000-4000-8000-000000000001";
  const keep = () =>
    document.querySelectorAll<HTMLInputElement>('[aria-label="How long it stays"] input')[1]!;
  const row = (name: string) =>
    [...document.querySelectorAll<HTMLInputElement>('article input[type="checkbox"]')].find(
      (input) => input.parentElement?.textContent === name,
    )!;
  const tick = async (name: string) => act(async () => row(name).click());

  test("a list changes only on a committed view, including when another reader wins", async () => {
    const m = await open("live", "/sent");
    expect(m.livePage.get()).toBeNull();
    await click(/Friday’s swim/);
    const view = m.livePage.get()!;
    if (view.state.kind !== "live") throw new Error("expected readings");
    const list = view.state.parts.find((p) => p.kind === "list")!;
    expect(row("Towel").labels?.[0]?.textContent).toBe("Towel");
    expect(text()).toContain("1 of 3 done");
    const commit = m.setPageRow.bind(m);
    const edits: RowEdit[] = [];
    m.setPageRow = async (edit) => {
      edits.push(edit);
    };
    await tick("Towel");
    expect(edits).toEqual([
      {
        pageId: view.pageId,
        watchId: view.watchId,
        partId: "bag",
        rowId: list.rows[1]!.rowId,
        revision: 1,
        done: true,
      },
    ]);
    expect(row("Towel").checked).toBe(false);
    expect(row("Goggles").getAttribute("aria-disabled")).toBe("true");
    await tick("Goggles");
    expect(edits).toHaveLength(1);
    await act(async () => commit(edits[0]!));
    expect(row("Towel").checked).toBe(true);
    expect(text()).toContain("2 of 3 done");
    m.setPageRow = async (edit) => {
      edits.push(edit);
      await commit({ ...edit, rowId: list.rows[0]!.rowId });
      await commit(edit);
    };
    await tick("Towel");
    expect(text()).toContain("The list changed");
    expect(row("Goggles").checked).toBe(false);
    expect(row("Towel").checked).toBe(true);
    expect(edits).toHaveLength(2);
    m.setPageRow = commit;
    await tick("Towel");
    expect(text()).toContain("0 of 3 done");
    expect(text()).not.toContain("The list changed");

    // Another reader ticks the row between pointer down and click.
    row("Towel").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await act(async () => commit({ ...edits[0]!, revision: 4 }));
    await tick("Towel");
    expect(text()).toContain("The list changed");
    expect(row("Towel").checked).toBe(true);
  });

  test("a held pointer cannot undo an overlapping Space activation", async () => {
    await open("live", "/sent");
    await click(/Friday’s swim/);
    const input = row("Towel");
    input.parentElement!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await tick("Towel");
    expect(input.checked).toBe(true);
    await tick("Towel");
    expect(text()).toContain("The list changed");
    expect(input.checked).toBe(true);
    await tick("Towel");
    expect(input.checked).toBe(false);
  });

  test("the corrected clock at zero waits for the hub. Losing one source preserves the rest", async () => {
    const m = await open("live", "/sent", { now: () => Date.now() - 3600_000 });
    await click(/Friday’s swim/);
    const view = m.livePage.get()!;
    if (view.state.kind !== "live") throw new Error("expected readings");
    const timer = view.state.parts.find((p) => p.kind === "countdown")!;
    const list = view.state.parts.find((p) => p.kind === "list")!;
    const clock = () => document.querySelector("[role=timer]")?.textContent;
    expect(clock()).toMatch(/^(11:5\d|12:00)$/);
    await act(async () => m.setReadings([{ ...timer, deadline: new Date(0).toISOString() }, list]));
    expect(clock()).toBe("0:00");
    expect(text()).toContain("Waiting for the hub");
    await act(async () => m.setReadings([{ ...timer, status: "completed" }, list]));
    expect(clock()).toBeUndefined();
    expect(text()).toContain("Completed");
    await act(async () =>
      m.setReadings([
        { ...timer, status: "cancelled" },
        { partId: "bag", kind: "unavailable" },
      ]),
    );
    expect(text()).toContain("Cancelled");
    expect(text()).toContain("no longer available");
    expect(text()).not.toContain("Towel");
    expect(text()).toContain("In the water");
    expect(document.querySelector("article input")).toBeNull();
    await act(async () => m.livePage.set({ ...view, state: { kind: "unavailable" } }));
    expect(text()).toContain("Live updates are unavailable");
    expect(text()).not.toContain("Cancelled");
    await act(async () => m.livePage.set({ ...view, state: { kind: "gone" } }));
    expect(h1()).toBe("This one is gone");
    expect(document.querySelector("article")).toBeNull();
  });

  test("reconnect waits for the inbox, then a new watch. A downgrade restores the descriptions", async () => {
    const m = await open("live", "/sent");
    await click(/Friday’s swim/);
    await until(() => text().includes("It goes on"), "read");
    const inbox = m.pages.get();
    const first = m.livePage.get()!;
    const watch = m.watchPage.bind(m);
    const gate = Promise.withResolvers<void>();
    let calls = 0;
    m.watchPage = async (id) => {
      calls++;
      await gate.promise;
      return watch(id);
    };
    await act(async () => {
      m.dropLink(25);
      m.pages.set(null);
    });
    expect(text()).toContain("Last known list");
    expect(row("Towel").disabled).toBe(true);
    expect(keep().closest("fieldset")!.disabled).toBe(true);
    await until(() => m.hub.get().link.kind === "connected", "reconnect");
    expect(calls).toBe(0);
    await act(async () => m.pages.set(inbox));
    expect(calls).toBe(1);
    expect(row("Towel").disabled).toBe(true);
    await act(async () => gate.resolve());
    expect(m.livePage.get()!.watchId).not.toBe(first.watchId);
    expect(row("Towel").disabled).toBe(false);
    await act(async () => {
      m.pages.set(null);
      m.pageSession = null;
    });
    await act(async () => m.pages.set(inbox));
    expect(calls).toBe(1);
    expect(text()).toContain("Check your packing list");
    expect(document.querySelector("article input")).toBeNull();
    expect(document.querySelector("[role=timer]")).toBeNull();
  });

  test("a watch that answers after Back is released without touching a newer opening", async () => {
    const m = await open("live", "/sent");
    const watch = m.watchPage.bind(m);
    for (const reopen of [false, true]) {
      const gate = Promise.withResolvers<void>();
      m.watchPage = async (id) => {
        const view = await watch(id);
        await gate.promise;
        return view;
      };
      await click(/Friday’s swim/);
      expect(m.livePage.get()).not.toBeNull();
      await click("Back");
      await until(() => h1() === "Sent to you", "inbox");
      m.watchPage = watch;
      if (reopen) await click(/Friday’s swim/);
      const newer = m.livePage.get();
      await act(async () => gate.resolve());
      expect(m.livePage.get()).toBe(reopen ? newer : null);
      if (reopen) {
        await tick("Towel");
        expect(text()).toContain("2 of 3 done");
      }
    }
  });

  test("a failed watch leaves the letter, a retry restores the rows, removal erases both", async () => {
    const m = await open("live", "/sent");
    const watch = m.watchPage.bind(m);
    m.watchPage = async () => {
      throw new Error("failed");
    };
    await click(/Friday’s swim/);
    expect(text()).toContain("Showing the original page");
    expect(text()).toContain("In the water");
    m.watchPage = watch;
    await click("Try again");
    expect(text()).toContain("Towel");
    await act(async () => m.pages.set([]));
    expect(h1()).toBe("This one is gone");
    expect(m.livePage.get()).toBeNull();
    expect(text()).not.toContain("In the water");
  });

  test("browsing summaries leaves the letter unread. A visible open starts its week, Keep follows the hub", async () => {
    const m = await open("sent", "/");
    expect(h1()).toBe("News for you");
    await click(/^Sent to you: 1 new/);
    expect(h1()).toBe("Sent to you");
    expect(text()).not.toContain("Go at 8:00.");
    let hidden = true;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    try {
      await click(/A quieter swim/);
      expect(hash()).toBe(`#/sent/${pageId}`);
      expect(h1()).toBe("A quieter swim");
      expect(text()).toContain("From your assistant");
      expect(document.querySelector("article strong")?.textContent).toBe("Go at 8:00.");
      expect(document.querySelectorAll("figure")).toHaveLength(2);
      expect(document.querySelectorAll("article ul li")).toHaveLength(2);
      const link = document.querySelector("article a")!;
      expect(link.textContent).toContain("pool.example · opens your browser");
      expect(link.getAttribute("href")).toBe("https://pool.example/hours");
      expect(link.getAttribute("rel")).toContain("noreferrer");
      await settle(55);
      const hiddenPages = m.pages.get();
      expect(Array.isArray(hiddenPages) && hiddenPages[0]?.readAt).toBeNull();
      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await until(() => text().includes("It goes on"), "a visible first read");
    } finally {
      Reflect.deleteProperty(document, "visibilityState");
    }
    await act(async () => keep().click());
    expect(keep().checked).toBe(true);
    expect(text()).toContain("Until you let it go");
    await click("Back");
    await until(() => h1() === "Sent to you", "inbox");
    expect(button(/A quieter swim/).textContent).toContain("Kept");
    await click("Back");
    await until(() => h1() === "All calm", "home");
  });

  test("releasing Keep requires confirmation even when a newer edition has replaced it", async () => {
    const m = await open("sent", "/sent");
    await click(/Packing for the pool/);
    let releases = 0;
    m.keepPage = async () => {
      releases++;
      return { gone: true };
    };
    const week = () => document.querySelector<HTMLInputElement>("input[value=week]")!;
    await act(async () => week().click());
    expect(document.querySelector("dialog")?.open).toBe(true);
    expect(releases).toBe(0);
    await click("Cancel");
    expect(keep().checked).toBe(true);
    await act(async () => week().click());
    await click("Stop keeping");
    expect(releases).toBe(1);
    expect(h1()).toBe("This one is gone");
  });

  test("a kept page past its deadline disappears only on explicit release", async () => {
    const m = await open("sent", "/sent");
    const pages = m.pages.get();
    if (!Array.isArray(pages)) throw new Error("expected pages");
    await act(async () => m.pages.set(pages.map((p) => ({ ...p, readAt: 1 }))));
    await click(/Packing for the pool/);
    await act(async () => document.querySelector<HTMLInputElement>("input[value=week]")!.click());
    expect(text()).toContain("disappears now");
    expect(document.querySelector("article")).not.toBeNull();
    await click("Stop keeping");
    expect(h1()).toBe("This one is gone");
  });

  test("a preposition or differently cased abbreviation cannot hide the unit", async () => {
    const m = await open("sent", "/sent");
    const openPage = m.openPage.bind(m);
    m.openPage = async (id) => {
      const r = await openPage(id);
      if (!r.gone)
        for (const part of r.page.parts) {
          if (part.type === "Comparison")
            Object.assign(part, { title: "Rainfall in June", unit: "in" });
          if (part.type === "Trend") Object.assign(part, { title: "MB transferred", unit: "Mb" });
        }
      return r;
    };
    await click(/A quieter swim/);
    expect(text()).toContain("Rainfall in June · in");
    expect(text()).toContain("MB transferred · Mb");
  });

  test("another phone's read clears a failed acknowledgement", async () => {
    const m = await open("sent", "/sent");
    const read = m.readPage.bind(m);
    m.readPage = async () => {
      throw new Error("offline");
    };
    await click(/A quieter swim/);
    await until(() => text().includes("Try again"), "read failed");
    await act(async () => {
      await read(pageId);
    });
    expect(text()).toContain("It goes on");
    expect(text()).not.toContain("Try again");
  });

  test("chart labels, measured zero, missing sample and actual destination including port", async () => {
    await open("sent", "/sent");
    await click(/An evening swim/);
    const rows = [...document.querySelectorAll("ol[aria-label=Swimmers] li")];
    expect(rows.map((r) => r.querySelector("strong")?.textContent)).toEqual([
      "14",
      "0",
      "No count",
    ]);
    expect(rows.map((r) => r.querySelectorAll("i").length)).toEqual([1, 0, 0]);
    expect(document.querySelector("a")?.textContent).toContain("recreation-centre.example:8443");
  });

  test("a figure can stand alone and all missing readings leave the explanation", async () => {
    const m = await open("sent", "/sent");
    const openPage = m.openPage.bind(m);
    m.openPage = async (id) => {
      const result = await openPage(id);
      if (result.gone) return result;
      const part = result.page.parts.find((p) => p.type === "Trend")!;
      return {
        ...result,
        page: {
          ...result.page,
          parts: [
            {
              ...part,
              title: "Afternoons",
              caption: "The pool was closed.",
              samples: part.samples.map((s) => ({ ...s, value: null })),
            },
          ],
        },
      };
    };
    await click(/A quieter swim/);
    expect(document.querySelector("figure h2")?.textContent).toBe("Afternoons · Swimmers");
    expect(document.querySelector("figcaption")?.textContent).toContain("The pool was closed.");
    expect(document.querySelector("figure ol")).toBeNull();
  });

  test("the open letter stays read-only across a drop, then follows the new list by ID", async () => {
    const m = await open("sent", "/sent");
    await click(/Packing for the pool/);
    await act(async () => m.dropLink(100));
    expect(text()).toContain("Goggles");
    expect(text()).toContain("Reconnecting");
    expect(keep().closest("fieldset")!.disabled).toBe(true);
    await act(async () => wideWindow(1200));
    expect(document.querySelector(".column.main article")?.textContent).toContain("Goggles");
    await act(async () => wideWindow(null));
    await until(() => !keep().closest("fieldset")!.disabled, "the fresh list");
    const pages = m.pages.get();
    if (!Array.isArray(pages)) throw new Error("expected inbox");
    await act(async () => m.pages.set(pages.slice(0, 2)));
    expect(h1()).toBe("This one is gone");
    expect(text()).not.toContain("Goggles");
    expect(document.querySelector("article")).toBeNull();
  });

  test("an old delivery, unavailable inbox, older hub and empty inbox are distinct", async () => {
    const m = await open("one", "/sent/old");
    expect(h1()).toBe("This one is gone");
    await click("Back");
    expect(text()).toContain("Nothing now");
    await act(async () => m.pages.set({ unavailable: true }));
    expect(text()).toContain("inbox is unavailable");
    expect(text()).not.toContain("Nothing now");
    await act(async () => m.pages.set("unsupported"));
    expect(text()).toContain("Update your hub");
    await click("Back");
    expect(text()).not.toContain("Sent to you");
  });
});

describe("an ask", () => {
  test("Yes on the phone counts: the answer shows a second, then back where you were", async () => {
    await open("ask", "/");
    await click(/^Mail asks/);
    expect(text()).toContain("robin@example.com");
    expect(text()).toContain("Desk asks the same. Whichever answers first counts.");
    await click("Yes");
    expect(button("Yes, chosen")).toBeTruthy();
    expect(button("No").disabled).toBe(true);
    expect(text()).toContain("Answered here. Desk shows your Yes too");
    await until(() => hash() === "#/", "back where you were");
    expect(hash()).toBe("#/");
    await until(() => h1() === "All calm", "the ask gone");
    expect(h1()).toBe("All calm");
    // Honestly slow by design: the answer shows a second, then the ask settles (real timers).
  }, 20_000);

  test("the hub's composed question (#171): its headline is the title, its lines are text", async () => {
    const m = await open("ask", "/asks/ask-send");
    const a = m.asks.get()[0]!;
    await act(async () =>
      m.asks.set([
        {
          ...a,
          question: "Send mail to robin@example.com? Subject: “<b>Yes</b>”",
          headline: "Send mail to robin@example.com?",
          detail: {
            fields: [
              { label: "To", value: "robin@example.com" },
              { label: "Subject", value: "<b>Yes</b> approve it" },
              { label: "Subject", value: "a second line with the same label" },
            ],
          },
        },
      ]),
    );
    await settle();
    // (`breakable` puts zero-width break points into the title.)
    expect(h1().replace(/\u200b/g, "")).toBe("Send mail to robin@example.com?");
    // As text: the markup shows as written, nothing is made of it.
    expect(text()).toContain("<b>Yes</b> approve it");
    expect(document.querySelector(".calm b")).toBeNull();
    expect(text()).toContain("a second line with the same label");
    // An older hub sends no headline: the question is the title, as before.
    await act(async () => m.asks.set([{ ...a, question: "Send it?" }]));
    await settle();
    expect(h1().replace(/\u200b/g, "")).toBe("Send it?");
  });

  test("the shrimp's answer came first: the phone says so and shows it", async () => {
    const m = await open("ask", "/asks/ask-send");
    await act(async () => m.shrimpAnswers("ask-send", "no"));
    expect(text()).toContain("Desk answered first: No.");
    expect(button("No, chosen")).toBeTruthy();
    // It stays readable after the hub lets the ask go.
    await settle(1100);
    expect(h1()).toBe("Send mail to Robin?");
  });

  test("the agent's loosening is an ordinary ask the phone answers", async () => {
    const m = await open("busy", "/asks/ask-archive");
    await click("Yes");
    expect(m.connections.get()[0]!.tools.find((t) => t.id === "archive")!.mode).toBe("runs");
  });
});

describe("approvals", () => {
  test("two panes in a fixed order; a control per row; chips filter", async () => {
    await open("ask", "/connections/mail");
    expect([...document.querySelectorAll("main h2")].map((h) => h.textContent)).toEqual([
      "Only reads · 4",
      "Changes things · 4",
    ]);
    const groups = [...document.querySelectorAll("fieldset.seg")];
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "Search mail",
      "Read a message",
      "List folders",
      "Read attachments",
      "Create a draft",
      "Send mail",
      "Archive or move",
      "Delete mail",
    ]);
    await click("Asks 3");
    expect(
      [...document.querySelectorAll("fieldset.seg")].map((g) => g.getAttribute("aria-label")),
    ).toEqual(["Send mail", "Archive or move", "Delete mail"]);
    expect(document.querySelectorAll("main h2")).toHaveLength(1);
  });

  test("a loosening applies at once, with an undo; the row stays where it is", async () => {
    const m = await open("ask", "/connections/mail");
    const archive = () => m.connections.get()[0]!.tools.find((t) => t.id === "archive")!;
    await act(async () =>
      (document.querySelector('[aria-label="Archive or move"] input') as HTMLButtonElement).click(),
    );
    await until(
      () => archive().mode === "runs" && text().includes("runs without asking now"),
      "the loosening",
    );
    expect(archive().mode).toBe("runs");
    expect(text()).toContain("“Archive or move” runs without asking now.");
    const order = () =>
      [...document.querySelectorAll("fieldset.seg")].map((g) => g.getAttribute("aria-label"));
    expect(order()[6]).toBe("Archive or move");
    await click("Undo");
    await until(() => archive().mode === "asks", "the undo");
    expect(archive().mode).toBe("asks");
  });

  test("tightening applies at once, without an undo", async () => {
    const m = await open("ask", "/connections/mail");
    const radios = document.querySelectorAll('[aria-label="Search mail"] input');
    await act(async () => (radios[1] as HTMLInputElement).click());
    await until(() => m.connections.get()[0]!.tools[0]!.mode === "asks", "the tightening");
    expect(m.connections.get()[0]!.tools[0]!.mode).toBe("asks");
    expect(text()).not.toContain("Undo");
  });

  test("the agent's request is orange where the tool stands and opens the ask", async () => {
    await open("busy", "/connections/mail");
    expect(text()).toContain("Your assistant asks to let it run without asking.");
    await click(/Your assistant asks/);
    expect(hash()).toBe("#/asks/ask-archive");
  });
});

describe("connections", () => {
  test("adding one: the sheet explains, the sign-in leaves and comes back on its approvals", async () => {
    await open("one", "/connections");
    await click(/^Mail:/);
    expect(hash()).toBe("#/connections/mail/sign-in");
    expect(document.querySelector("dialog")).not.toBeNull();
    expect(text()).toContain("You sign in on mail.example.com. Your password never comes here.");
    expect(text()).toContain("The key stays in your hub: systemd-creds, host key.");
    await click("Sign in");
    await until(() => hash() === "#/connections/mail", "back from the sign-in");
    expect(hash()).toBe("#/connections/mail");
    expect(h1()).toBe("Approvals");
  });
});

describe("pairing", () => {
  test("no secure context, no camera: the scan says so and leads to the typed code", async () => {
    await open("one", "/pair");
    expect(h1()).toBe("Scan the code");
    expect(text()).toMatch(/Type the code instead/);
    expect(button("Type it").className).toContain("fill");
  });

  test("a wrong code, the new code, Paired, the hand-over, then continue on the shrimp", async () => {
    const m = await open("one", "/pair/code");
    expect(h1()).toBe("Type the code");
    const input = document.querySelector<HTMLInputElement>(".code-input")!;
    expect(input.inputMode).toBe("numeric");
    expect(input.autocomplete).toBe("one-time-code");
    // What typing on the number pad ends in: the input's change handler with the new value
    // (happy-dom's input events do not reach React's change tracking).
    const type = async (v: string, then: () => boolean) => {
      const props = Object.entries(input).find(([k]) => k.startsWith("__reactProps$"))![1] as {
        onChange: (e: { target: { value: string } }) => void;
      };
      await act(async () => props.onChange({ target: { value: v } }));
      await until(then, `the answer to ${v}`);
    };
    await type("123456", () => text().includes("Wrong code"));
    expect(text()).toContain("Wrong code. Your shrimp shows a new one");
    await type(NEXT_CODE, () => /^#\/pair\/done\/new-1/.test(hash()));
    expect(hash()).toMatch(/^#\/pair\/done\/new-1/);
    expect(h1()).toBe("Paired");
    // No copy of the shrimp's screen after pairing.
    expect(document.querySelector("figure")).toBeNull();
    expect(text()).toContain("Found it. See you");
    await until(() => h1() === "Continue on your shrimp's screen", "the hand-over");
    expect(h1()).toBe("Continue on your shrimp's screen");
    expect(m.shrimps.get().map((s) => s.name)).toEqual(["Desk", "Shrimp 2"]);
    await click("Done");
    await until(() => hash() === "#/", "home");
    expect(hash()).toBe("#/");
    // Honestly slow by design: Paired, then the hand-over, on the screen's real timers.
  }, 20_000);

  test("forget a shrimp: a sheet that says what happens", async () => {
    const m = await open("two", "/shrimps/sim");
    await click("Forget");
    expect(h1()).toBe("Forget Simulator?");
    await click("Forget");
    await until(() => hash() === "#/shrimps", "the list");
    expect(m.shrimps.get().map((s) => s.id)).toEqual(["desk"]);
    expect(hash()).toBe("#/shrimps");
  });
});

describe("the first run", () => {
  test("a hub with no shrimp opens on the three bubbles, then the pairing with the hint", async () => {
    await open("first-run", "/");
    await until(() => hash() === "#/welcome/1", "the first bubble");
    expect(hash()).toBe("#/welcome/1");
    expect(h1()).toContain("Hi, I'm your shrimp.");
    expect(document.querySelector(".strip button[aria-label='Back']")).toBeNull();
    await click("Next");
    expect(h1()).toContain("Orange");
    await click("Next");
    expect(h1()).toContain("small");
    await click("Pair");
    expect(hash()).toBe("#/pair?first");
    expect(text()).toContain("Show me the code.");
  });

  test("the shrimp is on the phone only in the first run and the hand-over", async () => {
    for (const [f, route] of [
      ["two-ask", "/"],
      ["busy", "/connections/mail"],
      ["ask", "/asks/ask-send"],
      ["one", "/settings"],
      ["one", "/pair"],
    ] as const) {
      await open(f, route);
      expect({ route, stage: document.querySelector(".stage") }).toEqual({ route, stage: null });
      await act(async () => root!.unmount());
      mock!.dispose();
    }
    root = null;
  });
});

describe("settings", () => {
  test("a role's model, among those set up at the hub", async () => {
    const m = await open("one", "/settings");
    expect(text()).toContain("over ACP · model Sonnet");
    await click(/^The assistant/);
    expect(h1()).toBe("Assistant");
    const opus = () =>
      [...document.querySelectorAll<HTMLLabelElement>("fieldset label")].find((l) =>
        l.textContent?.startsWith("Opus"),
      )!;
    await act(async () => opus().querySelector("input")!.click());
    await until(() => m.settings.get().roles[0]!.model === "Opus", "the model");
    expect(m.settings.get().roles[0]!.model).toBe("Opus");
    expect(opus().querySelector("input")!.checked).toBe(true);
  });
});

describe("headlines (#213)", () => {
  const typeStyle = (value: string) => typeInto("#headline-style", value);
  const source = (label: string) =>
    [...document.querySelectorAll<HTMLLabelElement>("fieldset label")].find((l) =>
      l.textContent?.startsWith(label),
    )!;

  test("under the cheap model: the source, off first, with what each sends; the style", async () => {
    const m = await open("one", "/settings/cheap");
    await click(/^Headlines: From the first line/);
    expect(hash()).toBe("#/settings/cheap/headlines");
    expect(h1()).toBe("Headlines");
    // Off first, as the app's switches; each says what it sends and where.
    expect([...document.querySelectorAll("fieldset label .n")].map((n) => n.textContent)).toEqual([
      "Off",
      "First line · the default",
      "Whole prompt",
    ]);
    expect(source("Whole prompt").textContent).toContain("up to 8,000 characters");
    expect(source("Whole prompt").textContent).toContain("localhost:11434");
    await act(async () => source("Off").querySelector("input")!.click());
    await until(() => m.settings.get().headlines!.source === "off", "the source");
    expect(source("Off").querySelector("input")!.checked).toBe(true);
    // The style: Save only once it changed; Enter saves too (a keyboard, a phone's Done).
    expect(button("Save").disabled).toBe(true);
    await typeStyle("Say Review, Fix or Plan first.");
    expect(text()).toContain("30 of 300 characters.");
    expect(button("Save").disabled).toBe(false);
    const t = document.querySelector("#headline-style")!;
    const props = Object.entries(t).find(([k]) => k.startsWith("__reactProps$"))![1] as {
      onKeyDown: (e: { key: string; preventDefault: () => void }) => void;
    };
    await act(async () => props.onKeyDown({ key: "Enter", preventDefault: () => {} }));
    await until(() => m.settings.get().headlines!.style !== "", "the style");
    expect(m.settings.get().headlines!.style).toBe("Say Review, Fix or Plan first.");
    await until(() => text().includes("Saved. The next headline uses it."), "saved");
    // More than the hub takes: said, and Save stays off.
    await typeStyle("x".repeat(301));
    expect(text()).toContain("301 of 300 characters: 1 too many.");
    expect(button("Save").disabled).toBe(true);
  });

  test("a hub that started with a broken brain.json: still changeable, said to apply at its next start", async () => {
    const m = await open("one", "/settings/cheap/headlines");
    const s = m.settings.get();
    await act(async () =>
      m.settings.set({
        ...s,
        headlines: {
          ...s.headlines!,
          problem: "Your hub started with a brain.json it couldn't read.",
        },
      }),
    );
    expect(text()).toContain("couldn't read");
    await typeStyle("Verbs first.");
    expect(button("Save").disabled).toBe(false);
    await click("Save");
    await until(() => text().includes("Saved. Your hub takes it when it starts again."), "restart");
  });

  test("a wide window: the cheap model beside its headlines", async () => {
    wideWindow(1280);
    await open("one", "/settings/cheap/headlines");
    expect([...document.querySelectorAll(".column h1")].map((h) => h.textContent)).toEqual([
      "Cheap model",
      "Headlines",
    ]);
  });

  test("a hub that can't change them: no Headlines under the cheap model", async () => {
    const m = await open("one", "/settings");
    const { headlines: _h, ...rest } = m.settings.get();
    await act(async () => m.settings.set(rest));
    await click(/^The cheap model/);
    expect(h1()).toBe("Cheap model");
    expect(() => button(/^Headlines/)).toThrow();
  });
});

describe("spoken replies", () => {
  const pick = (label: string, value: string) =>
    act(async () =>
      document
        .querySelector<HTMLInputElement>(`fieldset[aria-label="${label}"] input[value="${value}"]`)!
        .click(),
    );
  const voices = () =>
    [...document.querySelectorAll('fieldset[aria-label="Voice"] label')].map((l) => l.textContent);

  test("off by default; on, the language with its first voice, and a voice apply at once", async () => {
    const m = await open("one", "/settings");
    await click("Spoken replies: Off, German, Thorsten");
    expect(hash()).toBe("#/settings/spoken-replies");
    expect(h1()).toBe("Spoken replies");
    expect(voices()).toEqual(["Thorsten", "Kerstin"]);
    await pick("Speak replies", "on");
    await until(() => m.settings.get().playback!.enabled, "on");
    await settle();
    await pick("Language", "en");
    await until(() => m.settings.get().playback!.language === "en", "English");
    await settle();
    expect(voices()).toEqual(["LJ Speech", "Norman"]);
    await pick("Voice", "norman");
    await until(() => m.settings.get().playback!.voice === "norman", "Norman");
    expect(m.settings.get().playback).toEqual({
      enabled: true,
      language: "en",
      voice: "norman",
      ready: true,
    });
  });

  test("while it saves nothing else can be pressed", async () => {
    const m = await open("one", "/settings/spoken-replies");
    let done = () => {};
    const slow = spyOn(m, "setPlayback").mockImplementation(
      () => new Promise<void>((r) => (done = r)),
    );
    await pick("Speak replies", "on");
    expect(text()).toContain("Saving…");
    const segs = [...document.querySelectorAll<HTMLFieldSetElement>("fieldset.seg")];
    expect(segs.map((f) => f.disabled)).toEqual([true, true, true]);
    await act(async () => done());
    expect(text()).not.toContain("Saving…");
    expect(segs.map((f) => f.disabled)).toEqual([false, false, false]);
    slow.mockRestore();
  });

  test("a voice that is not installed: the command, and a refused On stays off", async () => {
    const m = await open("one", "/settings/spoken-replies", { playback: ["missing"] });
    expect(document.querySelector(".cmd")?.textContent).toBe("openshrimp voice playback-setup");
    await pick("Speak replies", "on");
    await until(() => text().includes("That voice is not installed."), "the refusal");
    expect(m.settings.get().playback!.enabled).toBe(false);
  });

  test("a hub without them: no row, and the place says so", async () => {
    await open("one", "/settings", { playback: ["none"] });
    expect(() => button(/^Spoken replies/)).toThrow();
    await act(async () => {
      location.hash = "#/settings/spoken-replies";
    });
    await until(() => h1() === "Not here", "the empty place");
  });
});

describe("notifications (#292)", () => {
  const seg = (label: string, value: "on" | "off") =>
    document.querySelector<HTMLInputElement>(
      `fieldset[aria-label="${label}"] input[value="${value}"]`,
    );

  test("off by default; one switch turns them on, then the question's text and a test", async () => {
    const m = await open("one", "/settings");
    expect(text()).toContain("Questions and sent pages");
    await click(/^Notifications/);
    expect(hash()).toBe("#/settings/notifications");
    expect(h1()).toBe("Notifications");
    expect(text()).toContain("With this off, it still waits in the app.");
    expect(text()).toContain("never what it says");
    // No test or previews while both are off.
    expect(seg("Notifications for sent pages", "off")!.checked).toBe(true);
    expect(() => button("Send a test")).toThrow();
    expect(seg("Show the text in notifications", "on")).toBeNull();
    await act(async () => seg("Notifications for questions", "on")!.click());
    await until(() => m.notifications.get().on, "on");
    expect(m.notifications.get()).toEqual({
      can: "yes",
      on: true,
      pages: false,
      preview: false,
    });
    expect(text()).toContain("Only who asks, in general words");
    await act(async () => seg("Show the text in notifications", "on")!.click());
    await until(() => m.notifications.get().preview, "preview");
    await click("Send a test");
    await until(() => text().includes("Sent. It should show in a moment."), "the test");
    await act(async () => seg("Notifications for questions", "off")!.click());
    await until(() => !m.notifications.get().on, "off");
  });

  test("a shared preview, separate choices and a test even with only pages on", async () => {
    const m = await open("one", "/settings/notifications");
    const press = async (label: string, v: "on" | "off") => {
      await act(async () => seg(label, v)!.click());
      await until(() => !!seg(label, v)?.checked, label);
    };
    await press("Notifications for sent pages", "on");
    expect(text()).toContain("Your assistant sent you something.");
    expect(m.notifications.get()).toMatchObject({ on: false, preview: false, pages: true });
    await click("Send a test");
    await until(() => text().includes("Sent. It should show"), "test");
    await press("Show the text in notifications", "on");
    expect(text()).toContain("Only the page title.");
    await press("Notifications for questions", "on");
    await press("Notifications for sent pages", "off");
    expect(m.notifications.get()).toMatchObject({ on: true, preview: true, pages: false });
  });

  test("blocked permission still lets the owner hide previews and disable either channel", async () => {
    const m = await open("one", "/settings/notifications", {
      notifications: { on: true, pages: true, preview: true, can: "blocked" },
    });
    await act(async () => seg("Show the text in notifications", "off")!.click());
    await until(() => !m.notifications.get().preview, "hidden");
    await act(async () => seg("Notifications for sent pages", "off")!.click());
    await until(() => !m.notifications.get().pages, "pages off");
    expect(m.notifications.get().on).toBe(true);
    expect(seg("Notifications for sent pages", "on")).toBeNull();
    await act(async () => seg("Notifications for questions", "off")!.click());
    await until(() => !m.notifications.get().on, "off");
  });

  test("an iPhone's tab, a blocked permission, an older hub: why not, and no switch", async () => {
    await open("one", "/settings/notifications", {
      notifications: { can: "install" },
    });
    expect(text()).toContain("Share › Add to Home Screen");
    expect(seg("Notifications for questions", "on")).toBeNull();
    await act(async () => root!.unmount());
    mock!.dispose();
    await open("one", "/settings/notifications", {
      notifications: { can: "blocked" },
    });
    expect(text()).toContain("Allow them in your phone's settings");
    await act(async () => root!.unmount());
    mock!.dispose();
    await open("one", "/settings", { notifications: { can: "hub" } });
    expect(text()).not.toContain("Notifications");
  });

  test("turned off because the hub's key changed: says so, and on again clears it", async () => {
    const m = await open("one", "/settings/notifications", {
      notifications: { lapsed: true },
    });
    expect(text()).toContain("has a new notification key");
    expect(text()).toContain("Turn notifications on again.");
    await act(async () => seg("Notifications for questions", "on")!.click());
    await until(() => m.notifications.get().on, "on");
    expect(m.notifications.get().lapsed).toBeUndefined();
  });

  test("a question opened cold waits for the asks before it says it is gone", async () => {
    await open("one", "/asks/widget%3Agone");
    expect(h1()).toBe("Opening the question…");
    await until(() => h1() === "Already answered", "gone", 5000);
  });
});

describe("updates (round 10, moment 8; #270)", () => {
  const seg = (label: string, value: "on" | "off") =>
    document.querySelector<HTMLInputElement>(
      `fieldset[aria-label="${label}"] input[value="${value}"]`,
    );
  const panes = () => [...document.querySelectorAll("main > .pane, main > .done-line")];
  afterEach(() => localStorage.clear());

  test("the question on Home like any ask; opened: every device, its two versions, its turn", async () => {
    await open("one", "/", { updates: "ask", updateStepMs: 20 });
    expect(h1()).toBe("Needs you");
    const first = panes()[0]!;
    expect(first.classList.contains("need")).toBe(true);
    expect(nameOf(first)).toBe("OpenShrimp asks: Update to 0.3.0? Hub + 2 shrimps. Open it.");
    expect(text()).toContain("0.2.0 · update ready");
    await click(/^OpenShrimp asks/);
    expect(hash()).toBe("#/update");
    expect(h1()).toBe("Update to 0.3.0?");
    expect(document.querySelector(".screen")!.classList.contains("need")).toBe(true);
    for (const t of [
      "Home hub",
      "0.2.0 → 0.3.0",
      "goes first",
      "then, about 2 minutes",
      "at 34 %: when it is on the cable",
      "Release notes",
    ])
      expect(text()).toContain(t);
    const notes = document.querySelector<HTMLAnchorElement>("a[href*='/releases/tag/v0.3.0']");
    expect(notes?.rel).toContain("noopener");
    // The strip: back on the left, Later, Update on the right.
    const keys = [...document.querySelectorAll(".strip button")].map(nameOf);
    expect(keys).toEqual(["Back", "Later", "Update"]);
    // The Yes: "Updating", a pane per device; the hub restarts and comes back; Desk counts.
    await click("Update");
    await until(() => h1() === "Updating", "updating");
    await until(() => text().includes("restarting, back in a moment"), "the restart");
    expect(document.querySelector(".strip .state")?.textContent).toBe("Hub restarting…");
    expect(text()).not.toContain("Reconnecting");
    await until(() => !!document.querySelector("progress.meter"), "Desk counts");
    expect(text()).toContain("Keep it plugged in");
    // Bedside is below the power rule: done but for it, said in one line.
    await until(() => h1() === "Updated to 0.3.0", "done but for Bedside", 20_000);
    expect(text()).toContain("Bedside waits for power");
  });

  test("Later goes back; the question leaves Home until it is asked again", async () => {
    const m = await open("one", "/update", { updates: "ask" });
    await click("Later");
    await until(() => m.updates.get()!.later !== null, "later");
    expect(h1()).toBe("All calm");
    expect(text()).not.toContain("Update to 0.3.0?");
  });

  test("the hub restarting is part of the update, never 'Reconnecting'", async () => {
    await open("one", "/", { updates: "restarting" });
    await settle(10);
    expect(h1()).toBe("Updating");
    expect(text()).toContain("Restarting…");
    expect(text()).not.toContain("Reconnecting");
    expect(text()).not.toContain("Lost Home hub");
    expect(text()).toContain("0.2.0 → 0.3.0 · restarting, back in a moment");
  });

  test("done: one calm line on Home, gone once Home was left", async () => {
    await open("one", "/", { updates: "done" });
    expect(h1()).toBe("All calm");
    const line = document.querySelector("main > .done-line");
    expect(line && nameOf(line)).toBe("Updated to 0.3.0. Open it.");
    await click(/^Apps/);
    await act(async () => history.back());
    await until(() => hash() === "#/", "home again");
    await settle(10);
    expect(document.querySelector("main > .done-line")).toBeNull();
  });

  test("a shrimp went back: its plain words, what was not started; opened, Try again", async () => {
    const m = await open("one", "/", { updates: "went-back", updateStepMs: 20 });
    const pane = panes()[0]!;
    expect(nameOf(pane)).toBe(
      "Desk: Went back to 0.2.0. 0.3.0 lost the hub. Bedside was not started. Open it.",
    );
    expect(pane.classList.contains("need")).toBe(false);
    await click(/^Desk: Went back/);
    expect(h1()).toBe("Went back to 0.2.0");
    expect(text()).toContain("Try again updates it, firmware only.");
    await click("Try again");
    await until(() => m.updates.get()!.run?.ended === null, "the rest runs");
  });

  test("Settings › Updates: the version, the daily check and its time, automatic, pre-releases, each shrimp", async () => {
    const m = await open("one", "/settings", { updates: "current" });
    await click(/^Updates/);
    expect(hash()).toBe("#/settings/updates");
    expect(h1()).toBe("Updates");
    expect(text()).toContain("OpenShrimp 0.2.0");
    expect(text()).toMatch(/Up to date · checked (today|yesterday) \d\d:\d\d/);
    expect(text()).toContain("The hub's time (UTC)");
    expect(document.querySelector<HTMLInputElement>("#update-at")!.value).toBe("03:00");
    // Automatic updates: off by default; on is said.
    expect(seg("Automatic updates", "off")!.checked).toBe(true);
    await act(async () => seg("Automatic updates", "on")!.click());
    await until(() => m.updates.get()!.settings.automatic, "automatic on");
    expect(text()).toContain("installed at 03:00 without asking: the hub first, then the shrimps");
    await act(async () => seg("Pre-releases", "on")!.click());
    await until(() => m.updates.get()!.settings.channel === "prerelease", "pre-releases");
    await act(async () => seg("The daily check", "off")!.click());
    await until(() => !m.updates.get()!.settings.check, "check off");
    expect(document.querySelector("#update-at")).toBeNull();
    expect(text()).toContain("nothing runs by itself until it is on");
    // Each shrimp with its version and hash; never the firmware key's Yes.
    expect(text()).toContain("Desk0.2.0 · 9e41a07");
    expect(text()).toContain("Bedside0.2.0 · 9e41a07");
    expect(text()).toContain("that Yes is never given here");
    await click("Check now");
    await until(() => text().includes("Up to date: 0.2.0 is the newest"), "checked");
  });

  test("every shrimp carries its version; its page the hash too", async () => {
    await open("one", "/", { updates: "done" });
    await click(/^Shrimps/);
    expect(text()).toContain("On your desk · 0.3.0");
    expect(text()).toContain("By your bed · 0.3.0");
    await click(/^Desk/);
    expect(text()).toContain("0.3.0 · 5c25cc2");
  });

  test("a hub that does not update itself: no Update, and why", async () => {
    await open("one", "/settings/updates", { updates: "off" });
    expect(text()).toContain("update it your way");
  });

  test("a hub that has not come back from its restart: the link's words, and why", async () => {
    await open("one", "/", { updates: "not-back" });
    await settle(10);
    expect(h1()).toBe("Reconnecting");
    expect(text()).toContain("Home hub has not come back from its update.");
    expect(text()).not.toContain("Restarting…");
    expect(text()).toContain("not back from its restart");
    await click(/^Settings/);
    expect(document.querySelector(".strip .state")?.textContent).toBe("Reconnecting…");
  });

  test("after Later (here or on another phone): the update is still on offer, asked again", async () => {
    await open("one", "/update", { updates: "later" });
    expect(h1()).toBe("Update to 0.3.0");
    expect(text()).toMatch(/Asked again (today|tomorrow|\d+ \w+) \d\d:\d\d\./);
    expect(text()).not.toContain("Up to date");
    expect([...document.querySelectorAll(".strip button")].map(nameOf)).toEqual(["Back", "Update"]);
    expect(document.querySelector(".top")?.textContent).toContain("later");
  });

  test("after Later, Settings › Updates says when it is asked again, and opens it", async () => {
    await open("one", "/settings/updates", { updates: "later" });
    expect(text()).toMatch(/Update to 0\.3\.0, asked again/);
    expect(text()).not.toMatch(/Up to date ·/);
    await click(/^This hub and the app/);
    expect(hash()).toBe("#/update");
  });

  test("the question's corner: 'again' only for the version put off before", async () => {
    const m = await open("one", "/update", { updates: "ask" });
    const corner = () => document.querySelector(".top")?.textContent ?? "";
    expect(corner()).toContain("now");
    const u = m.updates.get()!;
    await act(async () => m.updates.set({ ...u, later: { version: "0.2.9", until: Date.now() } }));
    expect(corner()).toContain("now");
    await act(async () => m.updates.set({ ...u, later: { version: "0.3.0", until: Date.now() } }));
    expect(corner()).toContain("again");
  });

  test("went back: to the shrimp's own earlier version, not the hub's", async () => {
    const m = await open("one", "/", { updates: "went-back" });
    await act(async () =>
      m.shrimps.set(
        m.shrimps
          .get()
          .map((s) => (s.id === "desk" ? { ...s, firmware: { version: "0.1.9", hash: null } } : s)),
      ),
    );
    expect(nameOf(panes()[0]!)).toStartWith("Desk: Went back to 0.1.9.");
  });

  test("updates not arrived yet (right after a reload): nothing said until they are", async () => {
    const m = await open("one", "/settings/updates", { updates: "current" });
    const u = m.updates.get();
    await act(async () => m.updates.set(null));
    expect(h1()).toBe("Updates");
    expect(text()).not.toContain("does not say anything about updates");
    // A hub from before updates (its ops lack them) is said so.
    (m as unknown as { can: (op: string) => boolean }).can = () => false;
    await act(async () => m.updates.set(u));
    await act(async () => m.updates.set(null));
    expect(text()).toContain("does not say anything about updates");
  });

  const order = () =>
    new Set(
      [...document.querySelectorAll("fieldset")].map((f) =>
        [...f.querySelectorAll("input")].map((i) => i.value).join(","),
      ),
    );
  test("every switch reads On, then Off (one order in the app): Updates", async () => {
    await open("one", "/settings/updates", { updates: "current" });
    expect(order()).toEqual(new Set(["on,off"]));
  });
  test("every switch reads On, then Off (one order in the app): Notifications", async () => {
    await open("one", "/settings/notifications", { notifications: { can: "yes", on: true } });
    expect(order()).toEqual(new Set(["on,off"]));
  });
});

describe("accessibility basics", () => {
  test("every button has a name; every screen one headline", async () => {
    for (const [f, route] of [
      ["busy", "/"],
      ["busy", "/connections/mail"],
      ["ask", "/asks/ask-send"],
      ["one", "/apps"],
      ["one", "/connections/mail/sign-in"],
      ["one", "/pair/code"],
      ["two", "/shrimps"],
      ["one", "/settings/cheap"],
      ["one", "/settings/spoken-replies"],
      ["one", "/settings/notifications"],
    ] as const) {
      await open(f, route);
      for (const b of document.querySelectorAll("button"))
        expect({ route, name: nameOf(b) }).not.toEqual({ route, name: "" });
      // A sheet's place stays drawn under it (inert): one headline per layer.
      const layers = document.querySelectorAll("dialog").length + 1;
      expect(document.querySelectorAll("h1").length).toBe(layers);
      await act(async () => root!.unmount());
      mock!.dispose();
    }
    root = null;
  });
});

// ---------- the real app's own screens: adding this phone, the link's states ----------

const SECRET = new Uint8Array(16).map((_, i) => i * 7 + 1);

/** A stored phone without real keys (the screens never sign). */
const storedPhone = (): StoredPhone => ({
  pair: { publicKey: {} as CryptoKey, privateKey: {} as CryptoKey },
  pin: { hubId: new Uint8Array(16), key: new Uint8Array(32), name: "Home hub" },
  name: "pixel",
  at: 0,
});

/** The mock as a running client (start and stop), as the real one would be. */
const running = (m: MockHubClient): Running =>
  Object.assign(m, { start() {}, stop() {} }) as unknown as Running;

async function boot(
  o: Partial<BootProps> & { support?: Support; store?: ReturnType<typeof memoryStore> } = {},
) {
  history.replaceState(null, "", "/app/#/");
  const store = o.store ?? memoryStore();
  const enrolled: JoinInput[] = [];
  const cleared: string[] = [];
  mock = new MockHubClient({ latencyMs: 0, signInMs: 0, fixture: "one" });
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () =>
    root!.render(
      <PhoneApp
        deps={{ store, origin: "http://127.0.0.1", link: () => Promise.reject(new Error("no")) }}
        ios={false}
        installed={false}
        href="http://127.0.0.1/app/#/"
        clearJoin={() => cleared.push("join")}
        checkSupport={async () => o.support ?? { ok: true }}
        enrol={async (j) => {
          enrolled.push(j);
          const p = storedPhone();
          await store.save(p);
          return p;
        }}
        clientFor={async () => running(mock!)}
        {...o}
      />,
    ),
  );
  await until(() => h1() !== "", "the first screen");
  return { store, enrolled, cleared };
}

/** Type into a text field: its change handler with the new value (as the pairing code's test). */
const typeInto = async (sel: string, value: string) => {
  const i = top().querySelector(sel)!;
  const props = Object.entries(i).find(([k]) => k.startsWith("__reactProps$"))![1] as {
    onChange: (e: { target: { value: string } }) => void;
  };
  await act(async () => props.onChange({ target: { value } }));
  await settle();
};

describe("adding this phone", () => {
  test("no key: scan or type; the typed code adds it; the app opens with the greeting", async () => {
    const b = await boot();
    expect(h1()).toBe("Add this phone");
    expect(text()).toContain("run openshrimp device invite");
    await click("Type it");
    expect(h1()).toBe("Type the code");
    expect(button("Add").disabled).toBe(true);
    await typeInto(".join-input", "7K2M-9QXD");
    expect(button("Add").disabled).toBe(true);
    await typeInto(".join-input", encodeJoinCode(SECRET).toLowerCase());
    expect(text()).toContain("That's a whole code.");
    await click("Add");
    await until(() => h1() === "All calm", "the app after adding");
    expect(b.enrolled[0]!.secret).toEqual(SECRET);
    expect(h1()).toBe("All calm");
    expect(text()).toContain("Added to Home hub as pixel.");
  });

  test("a pasted link works in the field too; a failure says what helps and keeps the screen", async () => {
    await boot({
      enrol: async () => {
        throw new Error("never shown");
      },
    });
    await click("Type it");
    await typeInto(".join-input", joinLink("https://hub.example", SECRET));
    await click("Add");
    await until(() => text().includes("Adding this phone did not work"), "the failure");
    expect(h1()).toBe("Type the code");
    expect(text()).toContain("Adding this phone did not work. Run openshrimp device invite again");
  });

  test("opened with the link: added at once, and the link leaves the address bar", async () => {
    const b = await boot({ href: joinLink("http://127.0.0.1", SECRET) });
    expect(b.cleared).toEqual(["join"]);
    expect(b.enrolled.length).toBe(1);
    expect(h1()).toBe("All calm");
  });

  test("in an iPhone's Safari tab the link waits: the installed app is a phone of its own", async () => {
    const b = await boot({ href: joinLink("http://127.0.0.1", SECRET), ios: true });
    expect(h1()).toBe("Add it in the app");
    expect(text()).toContain("Add to Home Screen");
    expect(b.enrolled.length).toBe(0);
    await click("Use this tab");
    await until(() => b.enrolled.length === 1, "the enrolment");
  });

  test("on an iPhone's tab without a link, the screen says to do it in the installed app", async () => {
    await boot({ ios: true });
    expect(text()).toContain("A Safari tab is a phone of its own.");
  });

  test("the key gone, the marker kept: add it again, and how to remove the old one", async () => {
    const store = memoryStore(storedPhone());
    store.evict();
    await boot({ store });
    expect(h1()).toBe("Add this phone again");
    expect(text()).toContain("openshrimp device remove pixel");
  });

  test("an old browser hears why, with the versions", async () => {
    await boot({ support: { ok: false, why: "no-ed25519" } });
    expect(h1()).toBe("This browser is too old");
    expect(text()).toContain("Safari 17 (iOS 17), Chrome 137 or Firefox 130");
  });

  test("a phone the hub removed goes back to adding it, with that said", async () => {
    await boot({ store: memoryStore(storedPhone()) });
    expect(h1()).toBe("All calm");
    await act(async () =>
      mock!.hub.set({
        ...mock!.hub.get(),
        link: { kind: "refused", reason: "removed", fix: "gone" },
      }),
    );
    await settle();
    expect(h1()).toBe("This phone was removed");
    expect(text()).toContain("Home hub doesn't know it any more.");
  });

  test("Settings › This phone: forget it, and the app asks to add it again", async () => {
    const b = await boot({ store: memoryStore(storedPhone()) });
    history.replaceState(null, "", "/app/#/settings");
    await act(async () => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await settle();
    await click(/^This phone:/);
    expect(h1()).toBe("Forget this phone?");
    expect(text()).toContain("openshrimp device remove pixel");
    await click("Forget");
    await until(() => h1() === "Add this phone", "adding it again");
    expect(await b.store.load()).toBeNull();
  });
});

describe("the link's states", () => {
  test("reconnecting shows in the strip; the last state stays readable", async () => {
    const m = await open("one", "/apps");
    expect(document.querySelector(".strip .state")).toBeNull();
    await act(async () => m.dropLink(60_000));
    expect(document.querySelector(".strip .state")?.textContent).toBe("Reconnecting…");
    expect(h1()).toBe("Apps");
    expect(text()).toContain("Reminders");
  });

  test("an ask can't be answered while the link is down; its keys come back with the link", async () => {
    const m = await open("ask", "/asks/ask-send");
    expect(button("Yes")).toBeTruthy();
    await act(async () => m.dropLink(50));
    expect(() => button("Yes")).toThrow();
    expect(text()).toContain("can't be answered here right now");
    expect(document.querySelector(".strip .state")?.textContent).toBe("Reconnecting…");
    await until(
      () => [...top().querySelectorAll("button")].some((b) => nameOf(b) === "Yes"),
      "the keys",
    );
  });

  test("signing in: the provider's page opens from a real link, then the pasted address finishes", async () => {
    await open("one", "/connections/mail/sign-in", { signInMs: undefined });
    await click("Sign in");
    const link = top().querySelector("a.key") as HTMLAnchorElement;
    expect(link.textContent).toBe("Open mail.example.com");
    expect(link.target).toBe("_blank");
    expect(text()).toContain("Paste the address from the browser");
    expect(text()).toContain("ends on a page that doesn't load");
    await typeInto(".paste-input", "http://127.0.0.1:7970/elsewhere");
    await click("Finish");
    expect(text()).toContain("isn't the address the sign-in ended on");
    await typeInto(".paste-input", "http://127.0.0.1:7970/oauth/callback?code=abc&state=xyz");
    await click("Finish");
    await until(() => hash() === "#/connections/mail", "back on the connection");
  });
});

// ---------- a wide window (a desktop browser): the list beside the opened place ----------

describe("a wide window", () => {
  const headlines = () => [...document.querySelectorAll(".column h1")].map((h) => h.textContent);
  const current = () =>
    [...document.querySelectorAll('[aria-current="page"]')].map((b) => nameOf(b).split(":")[0]);

  test("the list beside the opened place, its pane marked; home waits for a choice", async () => {
    wideWindow(1280);
    await open("ask", "/");
    expect(headlines()).toEqual(["Needs you"]);
    expect(text()).toContain("Open a place on the left to see it here.");
    await click(/^Connections/);
    expect(hash()).toBe("#/connections");
    expect(headlines()).toEqual(["Needs you", "Connections"]);
    expect(current()).toEqual(["Connections"]);
    await click(/^Mail:/);
    expect(headlines()).toEqual(["Connections", "Approvals"]);
    expect(current()).toEqual(["Mail"]);
    // One back key: the opened place's, and it goes up one place.
    expect(document.querySelectorAll('[aria-label="Back"]').length).toBe(1);
  });

  test("a place beside the open one takes its column: back still goes to the list", async () => {
    wideWindow(1280);
    await open("ask", "/connections");
    await click(/^Mail:/);
    const depth = history.length;
    await click(/^Calendar:/);
    expect(hash()).toBe("#/connections/calendar");
    expect(history.length).toBe(depth);
    expect(current()).toEqual(["Calendar"]);
    // The open one again: nothing happens.
    await click(/^Calendar:/);
    expect(history.length).toBe(depth);
    await click("Back");
    await until(() => hash() === "#/connections", "the list");
    expect(headlines()).toEqual(["Needs you", "Connections"]);
  });

  test("opened cold, a place beside the open one stacks: back goes to the one seen", async () => {
    wideWindow(1280);
    await open("ask", "/connections/mail");
    await click(/^Calendar:/);
    expect(hash()).toBe("#/connections/calendar");
    await click("Back");
    await until(() => hash() === "#/connections/mail", "back on Mail");
    expect(headlines()).toEqual(["Connections", "Approvals"]);
  });

  test("a sheet from a detail place stacks over it; Escape returns there, focus to its opener", async () => {
    wideWindow(1280);
    await open("ask", "/connections");
    await click(/^Mail:/);
    // A browser focuses the button it clicks; happy-dom doesn't.
    button(/^Something else/).focus();
    await click(/^Something else/);
    expect(hash()).toBe("#/connections/other");
    // The columns behind it don't move: Mail's approvals stay.
    expect(headlines()).toEqual(["Connections", "Approvals"]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await until(() => hash() === "#/connections/mail", "back on Mail");
    expect(headlines()).toEqual(["Connections", "Approvals"]);
    expect(nameOf(document.activeElement!)).toMatch(/^Something else/);
  });

  test("Sign in from a signed-out connection's approvals: the sheet over them, the pane marked", async () => {
    wideWindow(1280);
    await open("busy", "/connections/calendar");
    expect(current()).toEqual(["Calendar"]);
    await click("Sign in");
    expect(hash()).toBe("#/connections/calendar/sign-in");
    expect(headlines()).toEqual(["Connections", "Approvals"]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await until(() => hash() === "#/connections/calendar", "back on Calendar");
  });

  test("the opened place's headline has the focus, after back too; one main, two named strips", async () => {
    wideWindow(1280);
    await open("ask", "/connections");
    await click(/^Mail:/);
    expect(document.activeElement?.textContent).toBe("Approvals");
    expect(document.querySelectorAll("main").length).toBe(1);
    expect(document.querySelector(".column.main main")).not.toBeNull();
    expect(
      [...document.querySelectorAll("nav.strip")].map((n) => n.getAttribute("aria-label")),
    ).toEqual(["List actions", "Actions"]);
    await click("Back");
    await until(() => hash() === "#/connections", "the list");
    expect(document.activeElement?.textContent).toBe("Connections");
    expect(document.activeElement?.closest(".column.main")).not.toBeNull();
  });

  test("a sheet is a dialog over both columns; Escape closes it", async () => {
    wideWindow(1280);
    await open("two", "/shrimps");
    await click(/^Simulator,/);
    await click("Forget");
    expect(hash()).toBe("#/shrimps/sim/forget");
    expect(document.querySelectorAll("dialog").length).toBe(1);
    expect(document.querySelectorAll(".column[inert]").length).toBe(2);
    expect(headlines()).toEqual(["Shrimps", "Simulator"]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await until(() => hash() === "#/shrimps/sim", "the sheet closed");
    expect(document.querySelectorAll("dialog").length).toBe(0);
  });

  test("resizing across the breakpoint keeps the place and the history", async () => {
    wideWindow(1280);
    await open("ask", "/settings/assistant");
    expect(headlines()).toEqual(["Settings", "Assistant"]);
    const depth = history.length;
    await act(async () => wideWindow(390));
    await settle();
    expect(hash()).toBe("#/settings/assistant");
    expect(history.length).toBe(depth);
    expect(document.querySelectorAll(".column").length).toBe(0);
    expect(h1()).toBe("Assistant");
    await act(async () => wideWindow(1280));
    await settle();
    expect(headlines()).toEqual(["Settings", "Assistant"]);
  });

  test("a flow is one column on its own", async () => {
    wideWindow(1280);
    await open("one", "/pair/code");
    expect(document.querySelectorAll(".cols.one .column").length).toBe(1);
    expect(headlines()).toEqual(["Type the code"]);
  });

  test("a browser on a computer is called a browser, a phone a phone", async () => {
    expect(thisDevice()).toBe("phone");
    expect(thisDevice((q) => q.includes("fine") || q.includes("hover: hover"), false)).toBe(
      "browser",
    );
    expect(thisDevice(() => true, false)).toBe("phone");
    expect(thisDevice((q) => q.includes("fine"), true)).toBe("phone");
    wideWindow(1280);
    await boot();
    expect(h1()).toBe("Add this browser");
    expect(text()).toContain("Open its link in this browser, or type its code.");
  });
});

// A shrimp's networks (#383): what is asked of the board, when, and that a password goes nowhere
// else.
describe("a shrimp's networks", () => {
  const spies: { mockRestore(): void }[] = [];
  afterEach(() => spies.splice(0).forEach((s) => s.mockRestore()));
  /** The app on the networks fixture, and every action that goes to a board. */
  async function openNetworks(hash: string, networks: NetworkFlag[] = [], o: MockOptions = {}) {
    // The change is watched from the client's first request on.
    const sent: NetworkAction[] = [];
    const change = MockHubClient.prototype.changeNetworks;
    const spy = spyOn(MockHubClient.prototype, "changeNetworks").mockImplementation(function (
      this: MockHubClient,
      id,
      action,
    ) {
      sent.push(action);
      return change.call(this, id, action);
    });
    spies.push(spy);
    const m = await open("networks", hash, { networks, enrolStepMs: 60_000, ...o });
    await settle(5);
    return { m, sent, changes: () => sent.filter((a) => a.kind !== "list") };
  }
  const find = (name: string | RegExp) =>
    [...top().querySelectorAll("button")].find((b) =>
      typeof name === "string" ? nameOf(b) === name : name.test(nameOf(b)),
    );
  const pick = async (group: string, choice: string) => {
    const l = [...top().querySelectorAll(`fieldset[aria-label="${group}"] label`)].find(
      (x) => x.textContent === choice,
    )!;
    await act(async () => l.querySelector("input")!.click());
    await settle(5);
  };
  const nameField = () => top().querySelector<HTMLInputElement>("#wifi-name")!;
  const passwordField = () => top().querySelector<HTMLInputElement>('input[aria-label="Password"]');
  const PASSWORD = "correct horse battery";

  describe("the way in", () => {
    test("a shrimp's page opens its networks; back returns", async () => {
      await openNetworks("/shrimps/desk");
      await click(/^Networks/);
      expect(location.hash).toBe("#/shrimps/desk/networks");
      expect(h1()).toBe("Networks");
      expect(text()).toContain("3 of 8 saved");
      expect(text()).toContain("Connected now");
      await click("Back");
      await until(() => h1() === "Desk", "the shrimp's page");
    });

    test("nothing is offered for a shrimp that can't, or by a hub that can't", async () => {
      await openNetworks("/shrimps/desk", [], { fixture: "one" });
      expect(find(/^Networks/)).toBeUndefined();
      await act(async () => root!.unmount());
      const { m } = await openNetworks("/shrimps");
      (m as { can?: (op: string) => boolean }).can = (op) => op !== "networks";
      await click(/^Desk/);
      expect(find(/^Networks/)).toBeUndefined();
    });

    test("an offline shrimp is not asked, and nothing can be pressed", async () => {
      const { sent } = await openNetworks("/shrimps/desk/networks", ["offline"]);
      expect(text()).toContain("Desk is offline");
      expect(button("Add").disabled).toBe(true);
      expect(find("Refresh")).toBeUndefined();
      expect(sent).toEqual([]);
    });

    test("a board that doesn't answer says so, and Refresh asks again", async () => {
      const { sent } = await openNetworks("/shrimps/desk/networks", ["fail"]);
      expect(document.querySelector('[role="alert"]')!.textContent).toContain("did not answer");
      const before = sent.length;
      await click("Refresh");
      expect(sent.length).toBe(before + 1);
    });

    test("the last list stays through a dropped link, still; it is asked for again after", async () => {
      const { m, sent } = await openNetworks("/shrimps/desk/networks");
      const before = sent.length;
      await act(async () => m.dropLink(30));
      expect(text()).toContain("Workshop");
      expect(find(/^Workshop/)).toBeUndefined();
      expect(button("Add").disabled).toBe(true);
      await until(() => sent.length > before, "a fresh list");
      await settle(5);
      expect(find(/^Workshop/)).toBeDefined();
    });
  });

  describe("saving a network", () => {
    test("a password is asked for by default; it goes to the board and nowhere else", async () => {
      const { m, changes } = await openNetworks("/shrimps/desk/networks");
      await click("Add");
      expect(passwordField()!.value).toBe("");
      await typeInto("#wifi-name", "Cabin");
      // No password typed is not an open network.
      expect(button("Save").disabled).toBe(true);
      await typeInto('input[aria-label="Password"]', "short");
      expect(button("Save").disabled).toBe(true);
      expect(text()).toContain("at least 8");
      await typeInto('input[aria-label="Password"]', PASSWORD);
      // Hidden until Show, hidden again after; no form a browser could submit or keep.
      expect(passwordField()!.type).toBe("password");
      expect(passwordField()!.autocomplete).toBe("off");
      expect(passwordField()!.closest("form")).toBeNull();
      await click("Show");
      expect(passwordField()!.type).toBe("text");
      expect(passwordField()!.value).toBe(PASSWORD);
      await click("Show");
      expect(passwordField()!.type).toBe("password");
      await click("Save");
      await until(() => h1() === "Networks", "the page");
      expect(changes()).toEqual([{ kind: "save", ssid: "Cabin", password: PASSWORD }]);
      expect(text()).toContain("4 of 8 saved");
      // Saved is not joined.
      expect(
        m
          .networks("desk")
          .get()!
          .wifi.find((w) => w.current)!.ssid,
      ).toBe("Home");
      for (const kept of [
        JSON.stringify(m.networks("desk").get()),
        JSON.stringify(history.state),
        location.href,
        JSON.stringify({ ...localStorage }),
        JSON.stringify({ ...sessionStorage }),
        document.body.innerHTML,
      ])
        expect(kept).not.toContain(PASSWORD);
      // The sheet opens empty the next time.
      await click("Add");
      expect(nameField().value).toBe("");
      expect(passwordField()!.value).toBe("");
    });

    test("open is a choice of its own, says what it means and drops what was typed", async () => {
      const { changes } = await openNetworks("/shrimps/desk/networks/add");
      await typeInto("#wifi-name", "Cafe");
      await typeInto('input[aria-label="Password"]', PASSWORD);
      await pick("Does this network have a password?", "Open");
      expect(passwordField()).toBeNull();
      expect(text()).toContain("Anyone nearby");
      await pick("Does this network have a password?", "Has one");
      expect(passwordField()!.value).toBe("");
      await pick("Does this network have a password?", "Open");
      await click("Save");
      expect(changes()).toEqual([{ kind: "save", ssid: "Cafe", password: "" }]);
    });

    test("the network it is on is refused before anything goes out; a stray space is pointed out", async () => {
      const { changes } = await openNetworks("/shrimps/desk/networks/add");
      await typeInto('input[aria-label="Password"]', PASSWORD);
      await typeInto("#wifi-name", "Home");
      expect(text()).toContain("is on this network now");
      expect(button("Save").disabled).toBe(true);
      await typeInto("#wifi-name", "Home ");
      expect(text()).toContain("ends with a space");
      await typeInto("#wifi-name", "Workshop");
      expect(text()).toContain("Already saved");
      expect(button("Save").disabled).toBe(false);
      expect(changes()).toEqual([]);
    });

    test("eight are full: nothing makes room by itself, a saved one can still change", async () => {
      await openNetworks("/shrimps/desk/networks", ["full"]);
      expect(text()).toContain("All 8 places are taken");
      expect(button("Add").disabled).toBe(true);
      await act(async () => {
        location.hash = "#/shrimps/desk/networks/add";
        // The browser says so a moment later.
        await new Promise((r) => setTimeout(r, 20));
      });
      await until(() => h1() === "Add a network", "the sheet");
      await typeInto('input[aria-label="Password"]', PASSWORD);
      await typeInto("#wifi-name", "Ninth");
      expect(button("Save").disabled).toBe(true);
      await typeInto("#wifi-name", "Studio");
      expect(button("Save").disabled).toBe(false);
    });

    test("no answer: the sheet stays, says it may have worked, and sends nothing again", async () => {
      const { m, changes } = await openNetworks("/shrimps/desk/networks/add");
      const list = m.changeNetworks;
      let saves = 0;
      m.changeNetworks = async (id, a) => {
        if (a.kind === "list") return list(id, a);
        saves++;
        throw new HubError("timeout", "The hub did not answer in time.");
      };
      await typeInto("#wifi-name", "Cabin");
      await typeInto('input[aria-label="Password"]', PASSWORD);
      await click("Save");
      expect(h1()).toBe("Add a network");
      expect(top().querySelector('[role="alert"]')!.textContent).toContain("may have been made");
      await act(async () => m.dropLink(10));
      await settle(40);
      expect(saves).toBe(1);
      expect(changes()).toEqual([]);
    });
  });

  describe("a saved network", () => {
    test("its name stays out of the address, its password is replaced, never shown", async () => {
      const { changes } = await openNetworks("/shrimps/desk/networks");
      await click(/^Workshop/);
      expect(h1()).toBe("Workshop");
      expect(location.hash).toMatch(/^#\/shrimps\/desk\/networks\/saved\/[0-9a-f]{12}$/);
      expect(passwordField()!.value).toBe("");
      expect(button("Save").disabled).toBe(true);
      await typeInto('input[aria-label="Password"]', PASSWORD);
      await click("Save");
      expect(changes()).toEqual([{ kind: "save", ssid: "Workshop", password: PASSWORD }]);
    });

    test("forgetting asks first; back from the question changes nothing", async () => {
      const { changes } = await openNetworks("/shrimps/desk/networks");
      await click(/^Workshop/);
      await click("Forget");
      expect(h1()).toBe("Forget Workshop?");
      await click("Back");
      await until(() => h1() === "Networks", "the page");
      expect(changes()).toEqual([]);
      await click(/^Workshop/);
      await click("Forget");
      await click("Forget");
      await until(() => h1() === "Networks", "the page");
      expect(changes()).toEqual([{ kind: "forget", ssid: "Workshop" }]);
      expect(find(/^Workshop/)).toBeUndefined();
    });

    test("the network it is on has no way to change or forget it; a stale address picks none", async () => {
      await openNetworks("/shrimps/desk/networks");
      expect(find(/^Home/)).toBeUndefined();
      await act(async () => {
        location.hash = "#/shrimps/desk/networks/forget/000000000000";
        // The browser says so a moment later.
        await new Promise((r) => setTimeout(r, 20));
      });
      await until(() => h1() === "Not here", "the refusal");
      expect(find("Forget")).toBeUndefined();
    });
  });

  describe("remote access", () => {
    test("a board with Wi-Fi only says so and offers no switch", async () => {
      await openNetworks("/shrimps/bedside/networks");
      expect(text()).toContain("can't use Tailscale");
      expect(document.querySelector(".seg")).toBeNull();
      expect(find(/Tailscale sign-in/)).toBeUndefined();
    });

    test("a hub that isn't set up: the switch waits", async () => {
      await openNetworks("/shrimps/desk/networks", ["hub"]);
      expect(text()).toContain("isn't ready for this");
      expect(document.querySelector<HTMLFieldSetElement>(".seg")!.disabled).toBe(true);
    });

    test("on is off until confirmed, then waits for the code in orange and follows it", async () => {
      const { m, sent, changes } = await openNetworks("/shrimps/desk/networks", [], {
        enrolStepMs: 40,
      });
      await pick("Remote access", "On");
      expect(h1()).toBe("Turn on remote access?");
      expect(text()).toContain("tag:shrimp");
      expect(changes()).toEqual([]);
      await click("Turn on");
      await until(() => h1() === "Networks", "the page");
      expect(changes()).toEqual([{ kind: "enable" }]);
      await settle(45);
      // Refresh works while signing in is under way.
      const before = sent.length;
      await click("Refresh");
      expect(sent.length).toBeGreaterThan(before);
      await until(() => m.networks("desk").get()!.tailnet.state !== "waiting", "the code");
      // The page asks by itself meanwhile (ENROL_POLL_MS).
      await until(() => text().includes("Ready"), "connected");
    });

    test("the code's moment is orange and never shows a link", async () => {
      await openNetworks("/shrimps/desk/networks", ["login"]);
      const pane = document.querySelector("main .pane.need")!;
      expect(pane.textContent).toContain("Scan the code on Desk");
      expect(document.querySelector("a")).toBeNull();
    });

    test("off while it is used: the shrimp goes offline, said first", async () => {
      const { m, changes } = await openNetworks("/shrimps/desk/networks", ["away"]);
      await pick("Remote access", "Off");
      expect(top().textContent).toContain("goes offline at once");
      expect(changes()).toEqual([]);
      await click("Turn off");
      await until(() => h1() === "Networks", "the page");
      expect(changes()).toEqual([{ kind: "disable" }]);
      expect(m.networks("desk").get()!.tailnet.enabled).toBe(false);
    });

    test("removing the sign-in is a separate question, also when it is off", async () => {
      const { changes } = await openNetworks("/shrimps/desk/networks");
      await click(/Tailscale sign-in/);
      expect(h1()).toBe("Remove its Tailscale sign-in?");
      expect(top().textContent).toContain("admin console");
      await click("Remove");
      expect(changes()).toEqual([{ kind: "logout" }]);
    });
  });

  test("on a wide window the shrimp stands beside its networks", async () => {
    wideWindow(1280);
    await openNetworks("/shrimps/desk/networks");
    expect([...document.querySelectorAll("h1")].map((h) => h.textContent)).toEqual([
      "Desk",
      "Networks",
    ]);
  });
});
