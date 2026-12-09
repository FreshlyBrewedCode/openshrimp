import { describe, expect, test } from "bun:test";
import { CHEAP_INSTRUCTIONS, complete, compress, fit } from "./cheap.ts";
import { FakeBrain } from "./fake.ts";

// The cheap role's jobs against the fake brain (the real one: `openshrimp brain cheap`).

describe("the cheap role", () => {
  test("complete: the instructions and the text go as one prompt; the plain text comes back", async () => {
    const brain = new FakeBrain([[{ text: "Tea " }, { text: "is ready. " }]]);
    const r = await complete(brain, "Rephrase it.", "The tea, it is ready now.");
    expect(r).toMatchObject({ ok: true, text: "Tea is ready." });
    expect(brain.sent).toEqual(["Rephrase it.\n\n<text>\nThe tea, it is ready now.\n</text>"]);
    expect(CHEAP_INSTRUCTIONS).toContain("result only");
  });

  test("compress: a text that fits needs no job; a result still too long is cut at a word", async () => {
    const said =
      "Your bookshop parcel arrives tomorrow, 9–13h. Signature needed or name a neighbour.";
    const words = new FakeBrain([[{ text: said }]]);
    const w = await compress(words, "z".repeat(200), 60);
    expect(w.ok && w.text).toBe("Your bookshop parcel arrives tomorrow, 9–13h. Signature…");
    expect(words.sent[0]).toContain("45 characters or fewer");
    expect(fit("short", 60)).toBe("short");
    const brain = new FakeBrain([[{ text: "x".repeat(80) }]]);
    expect(await compress(brain, "  short   one ", 60)).toEqual({
      ok: true,
      text: "short one",
      ms: 0,
      skipped: true,
    });
    expect(brain.sent).toEqual([]);
    const r = await compress(brain, "y".repeat(200), 60);
    expect(r.ok && r.text.length).toBe(60);
    expect(r.ok && r.text.endsWith("…")).toBe(true);
    expect(brain.sent[0]).toContain("Shorten this text to 45 characters or fewer");
  });

  test("a failed job, an empty answer and a slow one are errors; an approval is refused", async () => {
    const failing = new FakeBrain([[{ end: "limit", message: "usage limit" }]]);
    expect(await complete(failing, "x", "y")).toMatchObject({
      ok: false,
      error: "limit: usage limit",
    });
    const empty = new FakeBrain([[]]);
    expect(await complete(empty, "x", "y")).toMatchObject({
      ok: false,
      error: "no text came back",
    });
    const slow = new FakeBrain([[{ wait: 10_000 }, { text: "late" }]]);
    expect(await complete(slow, "x", "y", 30)).toMatchObject({
      ok: false,
      error: "no result within 0 s",
    });
    const asking = new FakeBrain([[{ approval: "Bash" }, { text: "ok" }]]);
    expect(await complete(asking, "x", "y")).toMatchObject({ ok: true, text: "ok" });
    expect(asking.approvals).toEqual([{ tool: "Bash", input: undefined, allowed: false }]);
  });
});
