import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  MAX_PAGE_BYTES,
  PageSchema,
  pageDestination,
  parsePageMarkdown,
  type Page,
  type PagePart,
} from "./index.ts";

const text = { id: "note", type: "Text", markdown: "Go at **8:00**." } as const;
const link = {
  id: "times",
  type: "Link",
  label: "Opening times",
  url: "https://pool.example/hours",
} as const;
const chart = {
  id: "week",
  type: "Trend",
  title: "Morning swims",
  unit: "swimmers",
  caption: "No reading on Monday.",
  samples: [
    { label: "Mon", value: null },
    { label: "Tue", value: 0 },
    { label: "Wed", value: 8.5 },
  ],
} satisfies PagePart;
const page = { schemaVersion: 1, title: "A quieter swim", parts: [text] } satisfies Page;

function rejects(...parts: unknown[]) {
  expect(PageSchema.safeParse({ ...page, parts }).success).toBe(false);
}

describe("the static page catalog", () => {
  test("the public examples validate and round-trip without changing reading order", () => {
    const guide = readFileSync(new URL("../pages.md", import.meta.url), "utf8");
    const examples = [...guide.matchAll(/```json\n(.*?)\n```/gs)];
    expect(examples.length).toBeGreaterThanOrEqual(2);
    for (const [, json] of examples) {
      const input = JSON.parse(json!);
      expect(PageSchema.parse(input)).toEqual(input);
    }
  });

  test("one paragraph, a figure first, repeated kinds and gaps including an empty series", () => {
    for (const parts of [
      [text],
      [chart, link, text, { ...text, id: "another" }],
      [{ ...chart, samples: chart.samples.map(({ label }) => ({ label, value: null })) }],
      [{ ...chart, type: "Comparison" }],
      [link],
    ] satisfies PagePart[][]) {
      const input = { ...page, parts };
      expect(PageSchema.parse(input)).toEqual(input);
    }
  });

  test("unknown versions, forged metadata and fields at every level are refused", () => {
    for (const extra of [
      { schemaVersion: 2 },
      { schemaVersion: "1" },
      { schemaVersion: undefined },
      { sender: "assistant" },
      { kept: true },
      { series: "daily" },
      { id: "delivery" },
      { style: "orange" },
      { state: {} },
      JSON.parse('{"__proto__":{}}'),
    ])
      expect(PageSchema.safeParse({ ...page, ...extra }).success).toBe(false);
    for (const extra of [
      { on: { press: "approve" } },
      { action: "tick" },
      { children: [text] },
      { style: {} },
      { visible: true },
      { markdown: { $state: "/private" } },
      { markdown: { $computed: "run" } },
      { type: "Image" },
      { type: "List" },
      { type: "Value" },
      { type: "Html" },
    ])
      rejects({ ...text, ...extra });
    rejects({ ...link, host: "different.example" });
    rejects({ ...chart, orientation: "rows" });
    rejects({ ...chart, samples: [...chart.samples, { label: "Thu", value: 2, unit: "hours" }] });
  });

  test("part IDs are bounded and unique across kinds, with the duplicate identified", () => {
    for (const id of ["", "2", "Bad", "a/b", "a".repeat(25)]) rejects({ ...text, id });
    const result = PageSchema.safeParse({ ...page, parts: [text, { ...link, id: text.id }] });
    expect(result.error?.issues[0]?.path).toEqual(["parts", 1, "id"]);
  });

  test("array and text bounds", () => {
    const parts = Array.from({ length: 24 }, (_, i) => ({ ...text, id: "p" + i }));
    expect(PageSchema.parse({ ...page, parts }).parts).toHaveLength(24);
    rejects();
    rejects(...parts, text);
    for (const title of [" ", "\u200b", "x".repeat(97), "two\nlines", "<em>title</em>", "\ud800"])
      expect(PageSchema.safeParse({ ...page, title }).success).toBe(false);
    rejects({ ...link, label: " " });
    rejects({ ...chart, caption: "x".repeat(241) });
    rejects({ ...chart, title: "" });
    rejects({ ...chart, samples: [...chart.samples, { label: "", value: 1 }] });
    for (const [type, max] of [
      ["Trend", 12],
      ["Comparison", 8],
    ] as const) {
      const samples = Array.from({ length: max }, (_, i) => ({ label: String(i), value: i }));
      expect(PageSchema.safeParse({ ...page, parts: [{ ...chart, type, samples }] }).success).toBe(
        true,
      );
      rejects({ ...chart, type, samples: samples.slice(0, 1) });
      rejects({ ...chart, type, samples: [...samples, { label: "extra", value: null }] });
    }
  });

  test("UTF-8 bytes include JSON escapes and overhead, exactly at the boundary", () => {
    const parts = Array.from({ length: 4 }, (_, i) => ({
      ...text,
      id: "p" + i,
      markdown: "泳".repeat(2000),
    }));
    const last = { ...text, markdown: '"' };
    const input = { ...page, parts: [...parts, last] };
    const size = () => new TextEncoder().encode(JSON.stringify(input)).length;
    last.markdown += "x".repeat(MAX_PAGE_BYTES - size());
    expect(size()).toBe(MAX_PAGE_BYTES);
    expect(PageSchema.parse(input)).toEqual(input);
    last.markdown += "x";
    expect(PageSchema.safeParse(input).error?.issues[0]?.message).toContain("KiB");
  });

  test("one explicit unit, only finite nonnegative numbers or an explicit null", () => {
    for (const unit of [undefined, "", " ", "x".repeat(25), ["km", "m"], "km\nm"])
      rejects({ ...chart, unit });
    for (const value of [
      -1,
      NaN,
      Infinity,
      -Infinity,
      "12",
      true,
      undefined,
      { $state: "/private" },
    ])
      rejects({ ...chart, samples: [...chart.samples, { label: "Thu", value }] });
  });
});

describe("page Markdown", () => {
  test("only fixed text nodes, with flat adjacent bullets grouped", () => {
    expect(
      parsePageMarkdown("## A plan\r\n\r\nAt **eight**.\n- Swim\n- **Rest**\n\n- Home"),
    ).toEqual([
      { type: "heading", spans: [{ type: "text", text: "A plan" }] },
      {
        type: "paragraph",
        spans: [
          { type: "text", text: "At " },
          { type: "bold", text: "eight" },
          { type: "text", text: "." },
        ],
      },
      {
        type: "bullets",
        items: [[{ type: "text", text: "Swim" }], [{ type: "bold", text: "Rest" }]],
      },
      { type: "bullets", items: [[{ type: "text", text: "Home" }]] },
    ]);
    const literal = "3 < 5 &lt;script&gt; {{value}}";
    expect(parsePageMarkdown(literal)).toEqual([
      { type: "paragraph", spans: [{ type: "text", text: literal }] },
    ]);
    expect(parsePageMarkdown("泳".repeat(2048))).not.toBeNull();
    const markdown = "🦐".repeat(2048);
    expect(PageSchema.safeParse({ ...page, parts: [{ ...text, markdown }] }).success).toBe(true);
    expect(parsePageMarkdown(Array(32).fill("泳").join("\n"))).not.toBeNull();
  });

  test("no raw markup, embeds, nested blocks, malformed bold, hidden controls or oversized text", () => {
    for (const markdown of [
      "",
      "\n  ",
      "## ",
      "- ",
      "** **",
      "****",
      "unclosed **bold",
      "*italic*",
      "# Title",
      "### Too deep",
      " - nested",
      "- - nested",
      "1. numbered",
      "> quote",
      "~~~code",
      "`code`",
      "![image](https://pool.example)",
      "[text](javascript:alert(1))",
      "[ref][id]",
      "https://pool.example",
      "<script>alert(1)</script>",
      "<img src=x onerror=run()>",
      "<!--hidden-->",
      "<SVG/onload=run()>",
      "**<a** href=x>",
      "one\u0000two",
      "one\n\t",
      "swim\u202e",
      "x".repeat(2049),
      "a\n".repeat(32) + "a",
    ]) {
      expect(parsePageMarkdown(markdown)).toBeNull();
      rejects({ ...text, markdown });
    }
  });
});

describe("page links", () => {
  test("the actual destination is derived from the exact URL to open", () => {
    const url = "HTTPS://Pool.Example:8443/path/@elsewhere.example?next=one%20two#hours";
    expect(pageDestination(url)).toEqual({
      host: "pool.example:8443",
      href: "https://pool.example:8443/path/@elsewhere.example?next=one%20two#hours",
    });
    expect(pageDestination("https://bücher.example")?.host).toBe("xn--bcher-kva.example");
    expect(PageSchema.safeParse({ ...page, parts: [{ ...link, url }] }).success).toBe(true);
  });

  test("the input limit counts Unicode code points before URL normalisation", () => {
    const url = "https://pool.example/" + "🦐".repeat(1024) + "/../hours";
    expect(pageDestination(url)?.href).toBe("https://pool.example/hours");
    expect(PageSchema.safeParse({ ...page, parts: [{ ...link, url }] }).success).toBe(true);
    expect(pageDestination(url.replace("/../", "🦐".repeat(1024) + "/../"))).toBeNull();
  });

  test("no alternate schemes, relative paths, credentials, URL repairs or deceptive authorities", () => {
    for (const url of [
      "/",
      "//pool.example",
      "http://pool.example",
      "javascript:alert(1)",
      "data:text/html,test",
      "file:///test",
      "https:",
      "https:/pool.example",
      "https:///pool.example",
      "https://?q",
      "https://.",
      "https://pool..example",
      "https://-pool.example",
      "https://pool.example:99999",
      "https://pool.example:",
      "https://pool.example@elsewhere.example",
      "https://a:b@pool.example",
      "https://@pool.example",
      "https://%70ool.example",
      "https://pool.example\\@other.example",
      "https://pool.example/a b",
      " https://pool.example",
      "https://po\nol.example",
      "https://pool.example/\u202e",
      "https://pool.example/" + "泳".repeat(300),
      "https://pool.example/" + "a".repeat(2048),
    ]) {
      expect(pageDestination(url)).toBeNull();
      rejects({ ...link, url });
    }
  });
});
