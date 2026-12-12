import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DeviceStore } from "./devices.ts";
import { MAX_FAILURES, WINDOW_MS, type NewDevice, type PairingEvent } from "./pairing.ts";
import { SAY_KEY_FILE } from "./server.ts";

/**
 * `openshrimp device pair` (#125, ADR 0010 section 3): open the running hub's pairing window,
 * wait for a shrimp, ask for the six digits it shows, then for a name; write the device into
 * `devices.json` (the CLI writes it for its own flows, under the file's lock) and let the hub
 * tell the shrimp.
 *
 * It reaches the hub over loopback with the hub's local key (`<data dir>/brain/say.key`, as
 * `openshrimp say` does), so it needs the same `--port`, `--data-dir` and `--config-dir` as
 * `serve`. The code is read from the terminal and sent in a request body: it never appears in a
 * command line, a URL or a log.
 */

type Out = (line: string) => void;
type Event = PairingEvent & { n: number };

export interface PairOptions {
  port: number;
  dataDir: string;
  /** The hub's config dir: where `devices.json` lives. */
  store: DeviceStore;
  keepOpen?: boolean;
  /** The name for the new device (else asked, with a proposal). */
  name?: string;
  /** Ask the person; null when the input ended (Ctrl-D). */
  ask: (question: string) => Promise<string | null>;
  out?: Out;
  err?: Out;
  /** How long one events poll waits (ms). */
  pollMs?: number;
}

/** The name proposed for a new device: `simulator` for the lab's, `shrimp` for a board. */
export const proposedName = (store: DeviceStore, d: NewDevice): string =>
  store.freeName(d.firmware.startsWith("lab") ? "simulator" : "shrimp");

export async function pairCommand(o: PairOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const keyFile = join(o.dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile)) {
    err(
      `no running hub with this data dir (${keyFile} is missing): start it with openshrimp serve (the same --data-dir)`,
    );
    return 1;
  }
  const key = readFileSync(keyFile, "utf8").trim();
  const base = `http://127.0.0.1:${o.port}/api/pair`;
  const call = async (
    path: string,
    method: "GET" | "POST" | "DELETE",
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch (e) {
      return { status: 0, body: { error: (e as Error).message } };
    }
  };

  const opened = await call("", "POST", { keepOpen: o.keepOpen === true });
  if (opened.status === 0) {
    err(
      `the hub on port ${o.port} did not answer (${String(opened.body.error)}); is it running there?`,
    );
    return 1;
  }
  if (opened.status !== 200) {
    err(
      opened.status === 403
        ? `the hub on port ${o.port} does not know this key: is it the one with data dir ${o.dataDir}?`
        : String(opened.body.error ?? `the hub answered ${opened.status}`),
    );
    return 1;
  }
  // The device goes into this config dir's devices.json: it must be that hub's.
  if (!sameHub(o.store, String(opened.body.hubId))) {
    await call("", "DELETE");
    err(
      `the hub on port ${o.port} has another config dir than ${o.store.dir}: pass the same --config-dir as serve`,
    );
    return 1;
  }

  // Ctrl-C: close the window before leaving.
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    void call("", "DELETE").finally(() => process.exit(130));
  };
  process.once("SIGINT", onSigint);

  // The events, polled in the background (the poll is also the heartbeat that keeps the window
  // open while the person types).
  const queue: Event[] = [];
  const wake: { fn: (() => void) | null } = { fn: null };
  let after = 0;
  let polling = true;
  const poller = (async () => {
    while (polling) {
      const r = await call(`/events?after=${after}&wait=${o.pollMs ?? 10_000}`, "GET");
      if (r.status !== 200) {
        queue.push({ n: after + 1, kind: "closed", reason: "ended" });
        wake.fn?.();
        return;
      }
      for (const e of r.body.events as Event[]) {
        after = Math.max(after, e.n);
        queue.push(e);
      }
      wake.fn?.();
      if (r.body.open === false) return;
    }
  })();
  const next = async (): Promise<Event> => {
    while (!queue.length) await new Promise<void>((r) => (wake.fn = r));
    return queue.shift()!;
  };

  const minutes = Math.round(WINDOW_MS / 60_000);
  out(
    `Pairing is open for ${minutes} minutes${o.keepOpen ? " (kept open for more than one shrimp)" : ""}. Waiting for a shrimp to ask…`,
  );
  out("  A shrimp that is not paired asks by itself; the simulator: open it in a browser.");
  let paired = 0;
  let code = 1;
  try {
    for (;;) {
      const e = await next();
      if (e.kind === "asking") {
        out(`A shrimp is asking to pair (${e.where}).`);
        const digits = await askCode(o.ask, out);
        if (digits === null) {
          await call("", "DELETE");
          err("Pairing cancelled.");
          return 1;
        }
        const r = await call("/code", "POST", { code: digits });
        if (r.status === 200) out("Checking…");
        else
          out("The shrimp went away before the code reached the hub. Waiting for it to ask again…");
      } else if (e.kind === "wrong-code") {
        if (e.left > 0)
          out(
            `That code did not match. Type the new code your shrimp shows (${e.left} ${e.left === 1 ? "try" : "tries"} left).`,
          );
      } else if (e.kind === "dropped") {
        out("The shrimp went away before pairing finished. Waiting for it to ask again…");
      } else if (e.kind === "matched") {
        const name = await store(o, e.device, out, err);
        if (name === null) {
          await call("", "DELETE");
          return 1;
        }
        const r = await call("/name", "POST", { name });
        if (r.status !== 200) err(String(r.body.error ?? `the hub answered ${r.status}`));
      } else if (e.kind === "paired") {
        paired++;
        out(`Paired: ${e.name} (${e.fingerprint})`);
        if (e.firmwareKey)
          out(
            `  It asks "Trust firmware key ${e.firmwareKey} from …?" on its screen: if that is the key it shows, hold the right button for Yes. No keeps release firmware only.`,
          );
        code = 0;
        if (o.keepOpen) out("Waiting for the next shrimp (Ctrl-C to stop)…");
      } else if (e.kind === "closed") {
        if (e.reason === "failures")
          err(
            `Pairing closed: ${MAX_FAILURES} codes did not match; something else may be answering.`,
          );
        else if (e.reason === "time")
          err(
            paired
              ? `Pairing closed after ${minutes} minutes.`
              : `Pairing closed: no shrimp finished pairing within ${minutes} minutes. Is it on, on this network, and not paired?`,
          );
        else if (e.reason === "ended" && !paired) err("Pairing closed.");
        return paired ? 0 : code;
      }
    }
  } finally {
    polling = false;
    process.removeListener("SIGINT", onSigint);
    if (!interrupted) await poller.catch(() => {});
  }
}

/** Ask for the six digits until they look like six digits (a typo costs no attempt). */
async function askCode(ask: PairOptions["ask"], out: Out): Promise<string | null> {
  for (;;) {
    const a = await ask("Type the six digits it shows (Ctrl-C if it shows none): ");
    if (a === null) return null;
    const digits = a.replace(/\s+/g, "");
    if (/^\d{6}$/.test(digits)) return digits;
    out("That is not six digits (spaces are fine: 481 516).");
  }
}

/** Store the device (devices.json) and return its name; a key paired before keeps its name. */
async function store(o: PairOptions, d: NewDevice, out: Out, err: Out): Promise<string | null> {
  // The shrimps' window takes `code` and `qr` only (pairing.ts `accepts`).
  const via = d.via === "qr" ? ("qr" as const) : ("code" as const);
  const info = { via, device: d.device, profile: d.profile, firmware: d.firmware };
  const known = o.store.nameOf(d.key);
  if (known) {
    o.store.pair(known, d.key, info);
    out(`This shrimp was paired before as "${known}": paired again.`);
    return known;
  }
  const proposal = proposedName(o.store, d);
  for (let tries = 0; tries < 5; tries++) {
    const answer = o.name ?? (await o.ask(`Name it [${proposal}]: `));
    if (answer === null) return null;
    const name = answer.trim() || proposal;
    try {
      return o.store.pair(name, d.key, info).record.name;
    } catch (e) {
      err((e as Error).message);
      if (o.name !== undefined) return null;
    }
  }
  return null;
}

/** Does this store's hub.json name the hub that answered? (Never creates hub.json.) */
function sameHub(store: DeviceStore, hubId: string): boolean {
  try {
    const file = join(store.dir, "hub.json");
    return (JSON.parse(readFileSync(file, "utf8")) as { id?: string }).id === hubId;
  } catch {
    return false;
  }
}
