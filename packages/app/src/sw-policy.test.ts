import { describe, expect, test } from "bun:test";
import { cacheKey, hashFor, keep, showPush, shownFor } from "./sw-policy.ts";

const scope = new URL("https://hub.example/app/");
const k = (path: string, method = "GET") => keep(new URL(path, scope), scope, method);

describe("the service worker keeps the shell only", () => {
  test("the page, the hashed files, the manifest and the icons", () => {
    expect(k("/app/")).toBe("shell");
    expect(k("/app/index.html")).toBe("shell");
    expect(k("/app/?fixture=two")).toBe("shell");
    expect(k("/app/manifest.webmanifest")).toBe("shell");
    expect(k("/app/icons/icon-192.png")).toBe("shell");
    expect(k("/app/assets/index-AbC123.js")).toBe("asset");
    expect(k("/app/assets/space-grotesk-latin-700-normal-x1.woff2")).toBe("asset");
  });

  test("never the hub's API, the device link, MCP, health, or the lab", () => {
    for (const p of [
      "/api/agents/x",
      "/api/say",
      "/api/pair/events",
      "/api/connections/mail",
      "/device",
      "/device?v=3",
      "/link-key",
      "/mcp",
      "/health",
      "/oauth/callback?code=x",
      "/",
      "/index.html",
      "/assets/index-AbC123.js",
      "/lab/",
      "/application",
    ])
      expect({ p, k: k(p) }).toEqual({ p, k: null });
  });

  test("nothing but GET, nothing from another origin, nothing else under the scope", () => {
    expect(k("/app/", "POST")).toBeNull();
    expect(keep(new URL("https://other.example/app/"), scope, "GET")).toBeNull();
    expect(k("/app/sw.js")).toBeNull();
    expect(k("/app/data.json")).toBeNull();
    expect(k("/app/assets/../secrets")).toBeNull();
  });

  test("the page is one entry whatever its query", () => {
    expect(cacheKey(new URL("/app/?fixture=two&theme=dark", scope), scope)).toBe(scope.href);
    expect(cacheKey(new URL("/app/assets/a-1.js", scope), scope)).toBe(
      "https://hub.example/app/assets/a-1.js",
    );
  });
});

describe("what a push shows (#292)", () => {
  test("a question: its text, its tag, the open ones; a tap opens it", () => {
    expect(
      shownFor({
        v: 1,
        kind: "ask",
        ask: "talk:7",
        title: "An agent asks you something",
        body: "Open OpenShrimp to answer.",
        open: ["talk:7", "widget:a"],
      }),
    ).toEqual({
      title: "An agent asks you something",
      body: "Open OpenShrimp to answer.",
      tag: "ask:talk:7",
      ask: "talk:7",
      open: ["talk:7", "widget:a"],
    });
    expect(hashFor("widget:w-1")).toBe("#/asks/widget%3Aw-1");
    expect(hashFor(undefined)).toBe("#/");
  });

  test("a page keeps only its delivery ID and can't close or open a question", async () => {
    const pageId = crypto.randomUUID();
    const shown = shownFor({
      v: 1,
      kind: "page",
      pageId,
      ask: "other",
      open: [],
      title: "OpenShrimp",
      body: "A page was sent to you.",
    });
    expect(shown).toEqual({
      title: "OpenShrimp",
      body: "A page was sent to you.",
      pageId,
      tag: `page:${pageId}`,
    });
    let data: unknown;
    await showPush(
      {
        getNotifications: async () => [],
        showNotification: async (_, options) => {
          data = options.data;
        },
      },
      shown,
      "icon",
    );
    expect(data).toEqual({ pageId });
    expect(hashFor(undefined, pageId)).toBe(`#/sent/${pageId}`);
    expect(hashFor(undefined, "../asks/x")).toBe("#/");
    expect(shownFor({ kind: "page", pageId: "bad", ask: "other" })).toEqual(shownFor(null));
  });

  test("anything else still shows a plain notification (iOS wants one per push), as text", () => {
    expect(shownFor(null)).toEqual({
      title: "OpenShrimp",
      body: "Something is waiting for you.",
      tag: "openshrimp",
    });
    expect(shownFor({ kind: "test", title: "OpenShrimp", body: "Works." }).tag).toBe("test");
    const long = shownFor({ title: "x".repeat(500), body: "a\n\n b", ask: 5 });
    expect(long.title.length).toBe(80);
    expect(long.body).toBe("a b");
    expect(long.ask).toBeUndefined();
  });
});

describe("a push always shows", () => {
  const reg = (list: () => Promise<{ data: unknown; close(): void }[]>) => {
    const shown: string[] = [];
    return {
      shown,
      reg: {
        getNotifications: list,
        showNotification: async (title: string) => {
          shown.push(title);
        },
      },
    };
  };

  test("the answered questions' notifications close, this one shows", async () => {
    const closed: string[] = [];
    const n = (ask: string) => ({ data: { ask }, close: () => closed.push(ask) });
    const r = reg(async () => [n("a"), n("b"), n("c")]);
    await showPush(r.reg, shownFor({ title: "Q", ask: "c", open: ["a"] }), "icon");
    expect(closed).toEqual(["b"]);
    expect(r.shown).toEqual(["Q"]);
  });

  test("even when the list of notifications can't be had", async () => {
    const r = reg(() => Promise.reject(new Error("no list")));
    await showPush(r.reg, shownFor({ title: "Q", ask: "c", open: ["a"] }), "icon");
    expect(r.shown).toEqual(["Q"]);
  });
});
