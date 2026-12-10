import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { encode } from "uqr";
import { PHONE_PAIR } from "@openshrimp/protocol";
import type { DeviceStore } from "./devices.ts";
import type { NewDevice, PairingEvent } from "./pairing.ts";
import { MAX_FAILURES } from "./pairing.ts";
import { PHONE_WINDOW_MS } from "./phone-api.ts";
import { SAY_KEY_FILE } from "./server.ts";

/**
 * `openshrimp phone` (ADR 0014, section 2): enrol a phone. It opens the running hub's enrolment
 * window (ten minutes, one phone, one use; the hub draws the 128-bit secret), prints the link,
 * a QR code of it and the same secret as a code to type, waits for the phone, asks for a name,
 * writes the phone into `devices.json` as kind `phone` (the CLI writes it, as for `device pair`),
 * and lets the hub tell the phone. Reaches the hub like `device pair`: loopback, the local key.
 *
 * The address in the link is the one the phone should use for the hub: `--url`, else the hub's
 * (`--public-url`, its one `--allow-host` as `https://<name>`, else loopback on this computer).
 */

type Out = (line: string) => void;
type Event = PairingEvent & { n: number };

export const PHONE_HELP = `  phone [--url https://<name>[:port]] [--name <name>]
                                 Enrol a phone: prints a link, its QR code and a code to type,
                                 for the OpenShrimp app on the phone (once, for 10 minutes)
`;

export interface PhoneOptions {
  port: number;
  dataDir: string;
  store: DeviceStore;
  /** The address the phone should use for the hub (else the hub's own idea). */
  url?: string;
  name?: string;
  ask: (question: string) => Promise<string | null>;
  out?: Out;
  err?: Out;
  pollMs?: number;
  /** Draw the QR code (default true; tests turn it off). */
  qr?: boolean;
}

export async function phoneCommand(o: PhoneOptions): Promise<number> {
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
  const base = `http://127.0.0.1:${o.port}/api/phone`;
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

  const opened = await call("", "POST", o.url ? { origin: o.url } : {});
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
  if (!sameHub(o.store, String(opened.body.hubId))) {
    await call("", "DELETE");
    err(
      `the hub on port ${o.port} has another config dir than ${o.store.dir}: pass the same --config-dir as serve`,
    );
    return 1;
  }
  const link = String(opened.body.link);
  const origin = String(opened.body.origin);
  const minutes = Math.round(PHONE_WINDOW_MS / 60_000);

  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    void call("", "DELETE").finally(() => process.exit(130));
  };
  process.once("SIGINT", onSigint);

  out("Open this on the phone, inside the installed OpenShrimp app:");
  out("");
  if (o.qr !== false) for (const line of terminalQr(link)) out(`  ${line}`);
  out("");
  out(`  ${link}`);
  out(`  or type this code in the app: ${String(opened.body.code)}`);
  out("");
  out(
    "  On an iPhone: open the address in Safari first, add OpenShrimp to the Home Screen (Share,",
  );
  out("  then Add to Home Screen), open it from there and scan or paste this link inside it: what");
  out("  you enrol in a Safari tab stays in Safari.");
  if (!isSecureOrigin(origin))
    out(
      `  NOTE: ${origin} is plain HTTP and not this computer: the app refuses it. Serve the hub over HTTPS (tailscale serve) and pass --url https://<name>.`,
    );
  else if (isLoopbackOrigin(origin))
    out(
      "  NOTE: this address works on this computer only. For a phone: serve the hub over HTTPS (tailscale serve, --allow-host <name>) and pass --url https://<name>.",
    );
  out("");
  out(`This works once, for ${minutes} minutes. Waiting for the phone… (Ctrl-C to stop)`);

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

  let paired = false;
  try {
    for (;;) {
      const e = await next();
      if (e.kind === "asking") out(`A phone is enrolling (${e.where})…`);
      else if (e.kind === "wrong-code") {
        if (e.left > 0)
          out(
            `A phone came without this link's secret (${e.left} ${e.left === 1 ? "try" : "tries"} left).`,
          );
      } else if (e.kind === "dropped") out("The phone went away before it finished. Waiting…");
      else if (e.kind === "matched") {
        const name = await store(o, e.device, err);
        if (name === null) {
          await call("", "DELETE");
          return 1;
        }
        const r = await call("/name", "POST", { name });
        if (r.status !== 200) err(String(r.body.error ?? `the hub answered ${r.status}`));
      } else if (e.kind === "paired") {
        paired = true;
        out(`Paired: ${e.name} (${e.fingerprint})`);
        out(
          `  It shows in openshrimp device list; openshrimp device remove ${e.name} locks it out at once.`,
        );
      } else if (e.kind === "closed") {
        if (e.reason === "failures")
          err(
            `Closed: ${MAX_FAILURES} phones came without the right secret. Run openshrimp phone again.`,
          );
        else if (e.reason === "time" && !paired)
          err(`The link ran out after ${minutes} minutes. Run openshrimp phone again.`);
        else if (e.reason === "ended" && !paired) err("Closed.");
        return paired ? 0 : 1;
      }
    }
  } finally {
    polling = false;
    process.removeListener("SIGINT", onSigint);
    if (!interrupted) await poller.catch(() => {});
  }
}

/** Store the phone (devices.json, kind `phone`) and return its name. */
async function store(o: PhoneOptions, d: NewDevice, err: Out): Promise<string | null> {
  const proposal = o.store.freeName(PHONE_PAIR.device);
  for (let tries = 0; tries < 5; tries++) {
    const answer = o.name ?? (await o.ask(`Name it [${proposal}]: `));
    if (answer === null) return null;
    const name = answer.trim() || proposal;
    try {
      return o.store.enrol(name, d.key, {
        device: d.device,
        profile: d.profile,
        firmware: d.firmware,
      }).name;
    } catch (e) {
      err((e as Error).message);
      if (o.name !== undefined) return null;
    }
  }
  return null;
}

function sameHub(store: DeviceStore, hubId: string): boolean {
  try {
    return (
      (JSON.parse(readFileSync(join(store.dir, "hub.json"), "utf8")) as { id?: string }).id ===
      hubId
    );
  } catch {
    return false;
  }
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    return ["localhost", "127.0.0.1", "[::1]"].includes(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** HTTPS, or a loopback address (a secure context in every browser). */
export function isSecureOrigin(origin: string): boolean {
  try {
    return new URL(origin).protocol === "https:" || isLoopbackOrigin(origin);
  } catch {
    return false;
  }
}

/**
 * A QR code for the terminal: two modules per character (half blocks), dark on a light
 * background set explicitly (ANSI), with the quiet zone a scanner needs.
 */
export function terminalQr(text: string): string[] {
  const modules = encode(text, { ecc: "L", border: 2 }).data;
  const lines: string[] = [];
  const dark = (y: number, x: number) => modules[y]?.[x] === true;
  for (let y = 0; y < modules.length; y += 2) {
    let line = "";
    for (let x = 0; x < modules[y]!.length; x++) {
      const top = dark(y, x);
      const bottom = dark(y + 1, x);
      line += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
    }
    lines.push(`\x1b[30;107m${line}\x1b[0m`);
  }
  return lines;
}
