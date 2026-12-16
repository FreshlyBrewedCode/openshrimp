import { describe, expect, test } from "bun:test";
import { openHow, planOf } from "./layout.ts";
import { format, parse, type Route } from "./routes.ts";

const at = (hash: string) => parse(`#${hash}`);
const f = (r: Route | null) => (r ? format(r) : null);
const plan = (hash: string, wide = true) => {
  const p = planOf(at(hash), wide);
  return { list: f(p.list), main: f(p.main), sheet: f(p.sheet) };
};

describe("which places a window shows", () => {
  test("a phone shows the one place the route names, sheets included", () => {
    for (const h of ["/", "/connections/mail", "/connections/mail/sign-in", "/pair", "/asks/a"])
      expect(plan(h, false)).toEqual({ list: null, main: h, sheet: null });
  });

  test("wide: the place beside the one back goes to", () => {
    expect(plan("/connections/mail")).toEqual({
      list: "/connections",
      main: "/connections/mail",
      sheet: null,
    });
    expect(plan("/connections")).toEqual({
      list: "/",
      main: "/connections",
      sheet: null,
    });
    expect(plan("/shrimps/desk")).toEqual({
      list: "/shrimps",
      main: "/shrimps/desk",
      sheet: null,
    });
    expect(plan("/settings/assistant")).toEqual({
      list: "/settings",
      main: "/settings/assistant",
      sheet: null,
    });
    expect(plan("/asks/ask-send")).toEqual({
      list: "/",
      main: "/asks/ask-send",
      sheet: null,
    });
  });

  test("wide: home is the list, waiting for a choice", () => {
    expect(plan("/")).toEqual({ list: "/", main: null, sheet: null });
  });

  test("wide: a sheet over the two places it sits on", () => {
    expect(plan("/connections/mail/sign-in")).toEqual({
      list: "/",
      main: "/connections",
      sheet: "/connections/mail/sign-in",
    });
    expect(plan("/shrimps/sim/forget")).toEqual({
      list: "/shrimps",
      main: "/shrimps/sim",
      sheet: "/shrimps/sim/forget",
    });
    expect(plan("/settings/phone")).toEqual({
      list: "/",
      main: "/settings",
      sheet: "/settings/phone",
    });
  });

  test("wide: a flow is one column on its own", () => {
    for (const h of ["/pair", "/pair/code?first", "/pair/done/desk", "/welcome/2", "/nowhere"])
      expect(plan(h)).toEqual({ list: null, main: h, sheet: null });
  });

  test("resizing keeps the place: the same route, drawn either way", () => {
    for (const h of ["/connections/mail", "/asks/a", "/settings/cheap"]) {
      expect(plan(h, true).main).toBe(h);
      expect(plan(h, false).main).toBe(h);
    }
  });
});

describe("a sheet over the place it was opened from", () => {
  const over = (hash: string, below: string | null) => {
    const p = planOf(at(hash), true, below ? at(below) : null);
    return { list: f(p.list), main: f(p.main), sheet: f(p.sheet) };
  };
  test("the columns behind it stay as they were", () => {
    expect(over("/connections/mail/sign-in", "/connections/mail")).toEqual({
      list: "/connections",
      main: "/connections/mail",
      sheet: "/connections/mail/sign-in",
    });
    expect(over("/connections/other", "/connections/mail")).toEqual({
      list: "/connections",
      main: "/connections/mail",
      sheet: "/connections/other",
    });
  });
  test("opened cold, or over another sheet, it sits on its own place", () => {
    expect(over("/connections/other", null).main).toBe("/connections");
    expect(over("/connections/other", "/connections/mail/sign-in").main).toBe("/connections");
  });
});

describe("how a place opens", () => {
  const how = (from: string, to: string, wide = true, below?: string) =>
    openHow(at(from), at(to), wide, below === undefined ? null : at(below));

  test("a phone always pushes", () => {
    expect(how("/connections/mail", "/connections/calendar", false)).toBe("push");
    expect(how("/apps", "/apps", false)).toBe("push");
  });

  test("wide: a place opened from the open one stacks on it", () => {
    expect(how("/", "/connections")).toBe("push");
    expect(how("/connections", "/connections/mail")).toBe("push");
    expect(how("/connections/mail", "/asks/ask-archive")).toBe("push");
  });

  test("wide: a place beside the open one takes its column, when the list is the entry below", () => {
    expect(how("/connections/mail", "/connections/calendar", true, "/connections")).toBe("replace");
    expect(how("/apps", "/settings", true, "/")).toBe("replace");
    expect(how("/asks/a", "/asks/b", true, "/")).toBe("replace");
    expect(how("/settings/assistant", "/settings/secrets", true, "/settings")).toBe("replace");
  });

  test("wide: else it stacks, so back goes to the place the person saw", () => {
    // Opened cold: nothing below.
    expect(how("/connections/mail", "/connections/calendar")).toBe("push");
    // An ask opened from Mail's approvals: Mail is below, not the home stack beside it.
    expect(how("/asks/a", "/asks/b", true, "/connections/mail")).toBe("push");
  });

  test("wide: a sheet always stacks, from a detail place too", () => {
    expect(how("/connections/mail", "/connections/other", true, "/connections")).toBe("push");
    expect(how("/connections/mail", "/connections/mail/sign-in", true, "/connections")).toBe(
      "push",
    );
    expect(how("/shrimps/desk", "/shrimps/desk/forget", true, "/shrimps")).toBe("push");
  });

  test("wide: the open place again does nothing; a flow is always pushed", () => {
    expect(how("/connections/mail", "/connections/mail")).toBe("none");
    expect(how("/shrimps/desk", "/pair")).toBe("push");
    expect(how("/pair", "/pair/code")).toBe("push");
  });
});
