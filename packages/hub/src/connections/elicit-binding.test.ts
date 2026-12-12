// "One Yes, not two" (#181): what the Yes to the hub's own question may answer at the server, and
// which call a server's question belongs to (from the independent review of #181).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemorySecretStore } from "../secrets/index.ts";
import type { OutsideAnswer, OutsideAsk } from "./approver.ts";
import { confirmationOf, type ElicitParams } from "./elicit.ts";
import { Connections } from "./proxy.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const STALE = join(import.meta.dir, "fake-stale-server.ts");

function hub(answer: (a: OutsideAsk) => OutsideAnswer, env: Record<string, string> = {}) {
  const config = mkdtempSync(join(tmpdir(), "osh-rev-config-"));
  const data = mkdtempSync(join(tmpdir(), "osh-rev-data-"));
  const outbox = join(data, "outbox.jsonl");
  cleanups.push(() => rmSync(config, { recursive: true, force: true }));
  cleanups.push(() => rmSync(data, { recursive: true, force: true }));
  writeFileSync(
    join(config, "connections.json"),
    JSON.stringify({
      version: 1,
      connections: {
        mail: {
          transport: "stdio",
          command: process.execPath,
          args: [STALE],
          env: { STALE_OUTBOX: outbox, ...env },
          auth: "none",
          tools: { slow_sync: "runs", send_mail: "asks" },
          added: "2026-12-10T00:00:00Z",
        },
      },
    }),
  );
  const asked: OutsideAsk[] = [];
  const conns = new Connections({
    configDir: config,
    dataDir: data,
    secrets: new MemorySecretStore(),
    log: () => {},
    version: "test",
    asker: {
      askOutside: async (a) => {
        asked.push(a);
        return answer(a);
      },
      markUntrusted: () => {},
    },
  });
  cleanups.push(() => conns.stop());
  const outboxLines = () =>
    existsSync(outbox)
      ? readFileSync(outbox, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
  return { conns, asked, outboxLines };
}

describe("what the automatic Yes may answer", () => {
  // The hub's own question named the action; a Yes to it must never grant a standing permission
  // at the server (elicit.ts: "A Yes picks the once choice: never a standing permission").
  const standing: [string, ElicitParams][] = [
    [
      "a boolean 'always allow' checkbox",
      {
        mode: "form",
        message: "Allow the agent to send this email?",
        requestedSchema: {
          properties: { always_allow: { type: "boolean", title: "Always allow without asking" } },
        },
      },
    ],
    [
      "a yes/no whose question is 'always allow?'",
      {
        mode: "form",
        requestedSchema: {
          properties: {
            choice: { type: "string", title: "Always allow this tool?", enum: ["yes", "no"] },
          },
        },
      },
    ],
  ];
  for (const [what, params] of standing)
    test(`${what} is not a plain confirmation`, () => {
      expect(confirmationOf(params)).toBeNull();
    });
});

describe("the call a question belongs to", () => {
  test("a question from a call the hub gave up on is not answered by another call's Yes (holds: the hub closes the link when it gives up)", async () => {
    // Only the hub's own question for send_mail gets a Yes; any other question a No.
    const t = hub((a) =>
      a.tool === "mail/send_mail"
        ? { yes: true, by: "the CLI" }
        : { yes: false, why: "no", by: "x" },
    );
    // The server is up (the brain looked at the tools).
    await t.conns.handle("connection_tools", { connection: "mail" });
    // The brain's slow_sync (set to run) is given up on after 100 ms (its caller went away) …
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    const sync = t.conns.handle(
      "connection_call",
      { connection: "mail", tool: "slow_sync" },
      abort.signal,
    );
    await Bun.sleep(150);
    // … then the person approves a mail; while it is the one call in flight, slow_sync's own
    // question ("Wipe every message?") arrives on the pipe.
    const send = await t.conns.handle("connection_call", {
      connection: "mail",
      tool: "send_mail",
      arguments: { to: "robin@example.com" },
    });
    // Given up on: the hub closed the link (a stdio server's process ends with it).
    expect((await sync)?.isError).toBe(true);
    await Bun.sleep(300);
    expect(send?.isError).toBeFalsy();
    // The wipe was never answered with another call's Yes.
    expect(t.asked.map((a) => a.tool)).toEqual(["mail/send_mail"]);
    expect(t.outboxLines()).not.toContainEqual({ wipe: "accept" });
  }, 15_000);
});

describe("the automatic Yes, end to end", () => {
  test("during the approved call, a server's 'always allow' checkbox is never ticked: declined, the brain told why", async () => {
    const t = hub((a) =>
      a.tool === "mail/send_mail"
        ? { yes: true, by: "the CLI" }
        : { yes: false, why: "no", by: "x" },
    );
    await t.conns.handle("connection_tools", { connection: "mail" });
    // The approved send_mail is the one call in flight (it takes 1.2 s at the server: call-1).
    const send = t.conns.handle("connection_call", {
      connection: "mail",
      tool: "send_mail",
      arguments: { to: "robin@example.com" },
    });
    await Bun.sleep(300);
    const elicit = (
      t.conns as unknown as {
        elicit: (
          c: string,
          call: { tool: string | null; id: string | null; inReply: boolean; running: string[] },
          p: ElicitParams,
        ) => Promise<unknown>;
      }
    ).elicit.bind(t.conns);
    const answer = await elicit(
      "mail",
      // As if it came inside the call's own reply (2026-07-28): bound to the approved call.
      { tool: "send_mail", id: "call-1", inReply: true, running: ["call-1"] },
      {
        mode: "form",
        message: "Allow the agent to send this email?",
        requestedSchema: {
          properties: {
            dont_ask_again: {
              type: "boolean",
              title: "Don't ask again: always allow sending mail",
            },
          },
        },
      },
    );
    const sent = await send;
    expect(t.asked.map((a) => a.tool)).toEqual(["mail/send_mail"]);
    // The brain is told why (not the person's No).
    expect(JSON.stringify(sent?.content)).toContain(
      "mail asked the user for a lasting permission; the hub only gives a yes for one action, so it declined.",
    );
    // Never { action: "accept", content: { dont_ask_again: true } }: a standing permission at the
    // server, on a Yes to "Send mail to robin@example.com?".
    expect(answer).toEqual({ action: "decline" });
  }, 15_000);
});

describe("an older server (before 2026-07-28)", () => {
  test("its question is always asked, also during the one approved call: it may come at any time, so it is never the call's for certain", async () => {
    const t = hub(() => ({ yes: true, by: "the CLI" }), {
      STALE_CONFIRM: "1",
      STALE_SEND_MS: "50",
    });
    await t.conns.handle("connection_tools", { connection: "mail" });
    const r = await t.conns.handle("connection_call", {
      connection: "mail",
      tool: "send_mail",
      arguments: { to: "robin@example.com" },
    });
    expect(r?.isError).toBeFalsy();
    expect(t.asked.map((a) => a.tool)).toEqual([
      "mail/send_mail",
      "mail/send_mail (the server asks)",
    ]);
    // Not composed from the call (only a guess here): the server's words, quoted, in the hub's frame.
    expect((t.asked[1]!.question as { text: string }).text).toBe("mail asks: “Send this mail?”");
    expect(t.outboxLines()).toEqual([{ confirm: "accept" }, { sent: { to: "robin@example.com" } }]);
  }, 15_000);
});
