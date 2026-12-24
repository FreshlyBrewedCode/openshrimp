import { describe, expect, test } from "bun:test";
import { networksFixture } from "./fixtures.ts";
import {
  NetworkBook,
  passwordProblem,
  ssidProblem,
  type NetworkAction,
  type Networks,
} from "./networks.ts";

describe("what a network may be called, and its password", () => {
  test("a name is 1 to 32 bytes, its spaces kept", () => {
    expect(ssidProblem("")).toContain("Type");
    expect(ssidProblem("a".repeat(32))).toBeNull();
    expect(ssidProblem("a".repeat(33))).toContain("Too long");
    // Bytes, not letters: 17 of two bytes are 34.
    expect(ssidProblem("é".repeat(16))).toBeNull();
    expect(ssidProblem("é".repeat(17))).toContain("Too long");
    expect(ssidProblem(" Home ")).toBeNull();
    expect(ssidProblem("Ho\0me")).toContain("can't have");
    expect(ssidProblem("Ho\ud800me")).toContain("can't have");
  });

  test("a password is 8 to 63 printable ASCII characters; an empty one is no password, not an open network", () => {
    expect(passwordProblem("")).toContain("at least 8");
    expect(passwordProblem("1234567")).toContain("at least 8");
    expect(passwordProblem("12345678")).toBeNull();
    expect(passwordProblem("a".repeat(63))).toBeNull();
    expect(passwordProblem("a".repeat(64))).toContain("Too long");
    expect(passwordProblem(" ~ spaces count ~ ")).toBeNull();
    for (const bad of ["pässword1", "1234\x005678", "1234\t5678", "1234\x7f5678"])
      expect(passwordProblem(bad)).toContain("only plain letters");
  });
});

/** A board that answers when told to. */
function board() {
  const asked: { action: NetworkAction; answer: (v: Networks) => void; fail: () => void }[] = [];
  const book = new NetworkBook(
    (_id, action) =>
      new Promise((answer, reject) =>
        asked.push({ action, answer, fail: () => reject(new Error("dropped")) }),
      ),
  );
  return { asked, book };
}
const tick = () => new Promise((r) => setTimeout(r));

describe("one request at a time", () => {
  test("lists share the one under way; a change waits for it and has the last word", async () => {
    const { asked, book } = board();
    let told = 0;
    book.live("desk").subscribe(() => told++);
    const lists = [book.run("desk", { kind: "list" }), book.run("desk", { kind: "list" })];
    const change = book.run("desk", { kind: "forget", ssid: "Workshop" });
    await tick();
    expect(asked.map((a) => a.action.kind)).toEqual(["list"]);
    // Another shrimp is not held up.
    void book.run("bedside", { kind: "list" });
    expect(asked).toHaveLength(2);
    asked[0]!.answer(networksFixture([]));
    await Promise.all(lists);
    await tick();
    expect(asked[2]!.action.kind).toBe("forget");
    asked[2]!.answer(networksFixture(["one"]));
    await change;
    expect(book.live("desk").get()!.wifi).toHaveLength(1);
    expect(told).toBe(2);
  });

  test("a failed change is not sent again, keeps the last answer and frees the board", async () => {
    const { asked, book } = board();
    const first = book.run("desk", { kind: "list" });
    asked[0]!.answer(networksFixture([]));
    await first;
    const save = book.run("desk", { kind: "save", ssid: "New", password: "12345678" });
    asked[1]!.fail();
    await expect(save).rejects.toThrow("dropped");
    await tick();
    expect(asked).toHaveLength(2);
    expect(book.live("desk").get()!.wifi).toHaveLength(3);
    void book.run("desk", { kind: "list" });
    expect(asked[2]!.action.kind).toBe("list");
  });
});
