import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toBase64url } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { SAY_KEY_FILE } from "../server.ts";
import { madeKeyLine, readImage } from "./cli-firmware.ts";
import { firmwareKey } from "./firmware-key.ts";
import { checkManifest, manifestFor, mismatch, RELEASE_KEYS, signManifest } from "./manifest.ts";
import { MAX_ATTEMPTS, reasonText, shortHash, type NumberedUpdateEvent } from "./updates.ts";

/**
 * `openshrimp device update <name> <image.bin>` (ADR 0015): checks the image here, signs it with
 * this hub's firmware key (made on first use) or takes the signed manifest given with
 * `--manifest`, hands both to the running hub over loopback with the hub's local key (as `device
 * pair` does), and follows the update to its end: the transfer, the restart, and whether the new
 * firmware proved itself on the shrimp or the shrimp went back. There is no unsigned update.
 */

type Out = (line: string) => void;

/** One call to the hub's update API: the HTTP status and the JSON body (status 0: no hub). */
export type Caller = (
  path: string,
  init: RequestInit,
) => Promise<{ status: number; body: Record<string, unknown> }>;

/** The running hub's update API on loopback, with its local key from the data dir; or why not. */
export function loopbackCaller(port: number, dataDir: string): Caller | string {
  const keyFile = join(dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile))
    return `no running hub with this data dir (${keyFile} is missing): start it with openshrimp serve (the same --data-dir)`;
  const key = readFileSync(keyFile, "utf8").trim();
  return async (path, init) => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/device-update${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch (e) {
      return {
        status: 0,
        body: {
          error: `the hub on port ${port} did not answer (${(e as Error).message}); is it running there?`,
        },
      };
    }
  };
}

export interface UpdateOptions {
  name: string;
  file: string;
  /** A signed manifest to send instead of signing here (a release's). */
  manifest?: string;
  allowDowngrade?: boolean;
  /** Offer it as the hub's own (`origin` `auto`): the shrimp asks "Update?" on its screen. */
  ask?: boolean;
  /** The release the image belongs to, when it is signed here. */
  version: string;
  openStore: () => Promise<SecretStore>;
  /** The lock file under which the firmware key is made on first use (firmware-key.ts). */
  keyLock?: string;
  call: Caller;
  /** Return once the image is offered (do not follow it). */
  noWait?: boolean;
  out?: Out;
  err?: Out;
  pollMs?: number;
  /** Called with a cancel function while the update is followed (the CLI binds it to Ctrl-C). */
  onCancel?: (cancel: (() => Promise<void>) | null) => void;
}

const mb = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

export async function updateCommand(o: UpdateOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const image = readImage(o.file, err);
  if (!image) return 1;

  let manifest: Uint8Array;
  if (o.manifest !== undefined) {
    if (!existsSync(o.manifest)) {
      err(`no such file: ${o.manifest}`);
      return 1;
    }
    manifest = new Uint8Array(readFileSync(o.manifest));
    const hub = await firmwareKey(await o.openStore()).catch(() => null);
    const c = checkManifest(manifest, { release: RELEASE_KEYS, hub: hub?.key.public ?? null });
    if (!c.ok) {
      err(`${o.manifest}: ${c.message}`);
      return 1;
    }
    const wrong = mismatch(c.manifest, image);
    if (wrong) {
      err(`${o.manifest}: ${wrong}`);
      return 1;
    }
  } else {
    const fields = manifestFor(image, { version: o.version });
    if (!fields.ok) {
      err(fields.error);
      return 1;
    }
    const got = await firmwareKey(await o.openStore(), {
      create: true,
      ...(o.keyLock ? { lock: o.keyLock } : {}),
    });
    if (!got) return 1;
    if (got.created) out(madeKeyLine(got.key));
    manifest = signManifest(fields.fields, got.key.seed);
  }

  const q = new URLSearchParams({
    device: o.name,
    ...(o.allowDowngrade ? { allowDowngrade: "1" } : {}),
    ...(o.ask ? { ask: "1" } : {}),
  });
  const started = await o.call(`?${q}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Firmware-Manifest": toBase64url(manifest),
    },
    body: new Blob([new Uint8Array(image.bytes)]),
  });
  if (started.status !== 200) {
    err(
      started.status === 403
        ? "the hub does not know this hub's local key: is it the one with this data dir?"
        : String(started.body.error ?? `the hub answered ${started.status}`),
    );
    return 1;
  }
  const id = Number(started.body.id);
  const signer = started.body.signer === "release" ? "release" : "hub";
  out(
    `Updating ${o.name} to ${String(started.body.version)}+${shortHash(image.sha256)} (${mb(image.size)}, signed by ${signer === "release" ? "a release key" : "this hub's firmware key"}); it runs ${String(started.body.from)} now.`,
  );
  if (o.noWait) {
    out(`Offered (update #${id}). The hub's log follows it.`);
    return 0;
  }

  o.onCancel?.(async () => {
    const r = await o.call(`/${id}`, { method: "DELETE" });
    err(r.status === 200 ? "Cancelled." : `Not cancelled: ${String(r.body.error)}`);
  });
  let after = 0;
  try {
    for (;;) {
      const r = await o.call(`/${id}/events?after=${after}&wait=${o.pollMs ?? 10_000}`, {
        method: "GET",
      });
      if (r.status !== 200) {
        err(`lost the update: ${String(r.body.error ?? r.status)}`);
        return 1;
      }
      for (const e of r.body.events as NumberedUpdateEvent[]) {
        after = Math.max(after, e.n);
        const line = describe(e, o.name);
        if (line) out(line);
        if (e.kind === "proven") return 0;
        if (["rolled-back", "refused", "failed", "cancelled"].includes(e.kind)) return 1;
      }
      if (r.body.over === true) return 1;
    }
  } finally {
    o.onCancel?.(null);
  }
}

/**
 * `openshrimp device update --cancel <name>`: withdraws the update under way for the shrimp
 * (offered, asking "Update?" on its screen, or sending; not once it restarts into the image).
 * The shrimp hears `update-cancel` now, or when it is back.
 */
export async function cancelCommand(o: {
  name: string;
  call: Caller;
  out?: Out;
  err?: Out;
}): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const found = await o.call(`?${new URLSearchParams({ device: o.name })}`, { method: "GET" });
  if (found.status !== 200) {
    err(String(found.body.error ?? `the hub answered ${found.status}`));
    return 1;
  }
  const id = Number(found.body.id);
  const r = await o.call(`/${id}`, { method: "DELETE" });
  if (r.status !== 200) {
    err(`Not cancelled: ${String(r.body.error ?? r.status)}`);
    return 1;
  }
  out(`Cancelled update #${id} of ${o.name}.`);
  return 0;
}

/** One event in words. */
export function describe(e: NumberedUpdateEvent, name: string): string | null {
  switch (e.kind) {
    case "offered":
      if (e.again) return "Offered again.";
      return e.ask
        ? `Offered; ${name} asks "Update?" on its screen once it is calm (a quiet minute); waiting for Update or Later…`
        : `Offered; waiting for ${name}…`;
    case "approved":
      return `The person said Update on ${name}; it starts once plugged in (its battery is at 50 % or below)…`;
    case "from-start":
      return `${name} restarted, so the image goes over again from the start (attempt ${e.attempt} of ${MAX_ATTEMPTS}).`;
    case "progress":
      return `  ${String(e.percent).padStart(3)} %  ${mb(e.sent)} of ${mb(e.size)}`;
    case "away":
      return `${name} went away at ${mb(e.at)}; the update goes on when it is back.`;
    case "resumed":
      return `Going on from ${mb(e.offset)}.`;
    case "verifying":
      return `Every byte is there; ${name} checks the image…`;
    case "restarting":
      return `Sent in ${e.seconds} s${e.retries ? `, after ${e.retries} ${e.retries === 1 ? "retry" : "retries"}` : ""}. ${name} restarts into the new firmware, which has two minutes to prove itself…`;
    case "back":
      return `${name} is back.`;
    case "proven":
      return `Done: ${name} runs ${e.version}+${e.image} (proved itself ${e.seconds} s after the restart).`;
    case "rolled-back":
      return `${name} went back to the firmware it had: ${e.version} did not prove itself${e.reason ? ` (${reasonText(e.reason)})` : ""}.`;
    case "refused":
      return `${name} refused the update: ${e.message}.`;
    case "failed":
      return `The update failed: ${name}: ${e.message}. It keeps the firmware it runs.`;
    case "cancelled":
      return "Cancelled.";
  }
}
