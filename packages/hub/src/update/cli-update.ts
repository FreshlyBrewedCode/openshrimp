import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { toBase64url } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { SAY_KEY_FILE } from "../server.ts";
import { describeSigner, manifestForUpdate } from "./cli-firmware.ts";
import { checkImage } from "./image.ts";
import type { NumberedUpdateEvent } from "./updates.ts";
import { reasonText } from "./updates.ts";

/**
 * `openshrimp device update <name> <image.bin>` (spike #155, ADR 0015, proposed): checks the
 * image here first, hands it to the running hub over loopback with the hub's local key (as
 * `device pair` does), and follows the update to its end: the transfer, the restart, and whether
 * the new image proved itself on the device or the device rolled back.
 */

type Out = (line: string) => void;

export interface UpdateOptions {
  port: number;
  dataDir: string;
  name: string;
  file: string;
  allowDowngrade?: boolean;
  /** The signed manifest (else `<image>.manifest`, else signed now with the owner's key). */
  manifest?: string;
  /** No manifest at hand and no owner key: offer it unsigned (developer mode only). */
  unsigned?: boolean;
  /** More public keys (hex) to check the manifest's signature with (`--key`). */
  keys?: string[];
  openStore: () => Promise<SecretStore>;
  /** Return once the image is offered (do not follow it). */
  noWait?: boolean;
  out?: Out;
  err?: Out;
  pollMs?: number;
}

const mb = (n: number) => `${(n / 1_000_000).toFixed(1)} MB`;

export async function updateCommand(o: UpdateOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  if (!existsSync(o.file)) {
    err(`no such file: ${o.file}`);
    return 1;
  }
  const bytes = new Uint8Array(readFileSync(o.file));
  const checked = checkImage(bytes);
  if (!checked.ok) {
    err(`${o.file}: ${checked.error}`);
    return 1;
  }
  const image = checked.image;
  const man = await manifestForUpdate(o.file, image, {
    ...(o.manifest ? { manifest: o.manifest } : {}),
    ...(o.unsigned ? { unsigned: true } : {}),
    ...(o.keys ? { keys: o.keys } : {}),
    openStore: o.openStore,
  });
  if (!man.ok) {
    err(man.error);
    return 1;
  }
  const keyFile = join(o.dataDir, "brain", SAY_KEY_FILE);
  if (!existsSync(keyFile)) {
    err(
      `no running hub with this data dir (${keyFile} is missing): start it with openshrimp serve (the same --data-dir)`,
    );
    return 1;
  }
  const key = readFileSync(keyFile, "utf8").trim();
  const base = `http://127.0.0.1:${o.port}/api/device-update`;
  const call = async (
    path: string,
    init: RequestInit,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    try {
      const res = await fetch(`${base}${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${key}`, ...(init.headers ?? {}) },
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch (e) {
      return { status: 0, body: { error: (e as Error).message } };
    }
  };

  const q = new URLSearchParams({
    device: o.name,
    ...(o.allowDowngrade ? { allowDowngrade: "1" } : {}),
  });
  const started = await call(`?${q}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Firmware-Manifest": toBase64url(man.bytes),
    },
    body: bytes,
  });
  if (started.status === 0) {
    err(
      `the hub on port ${o.port} did not answer (${String(started.body.error)}); is it running there?`,
    );
    return 1;
  }
  if (started.status !== 200) {
    err(
      started.status === 403
        ? `the hub on port ${o.port} does not know this key: is it the one with data dir ${o.dataDir}?`
        : String(started.body.error ?? `the hub answered ${started.status}`),
    );
    return 1;
  }
  const id = Number(started.body.id);
  out(
    `Updating ${o.name} from ${String(started.body.from)} to ${image.version} (${mb(image.size)}, sha256 ${image.sha256.slice(0, 12)}…, ${describeSigner(man.checked)}).`,
  );
  if (o.noWait) {
    out(`Offered (update #${id}). Follow it in the hub's log.`);
    return 0;
  }

  const onSigint = () => {
    void call(`/${id}`, { method: "DELETE" }).then((r) => {
      err(r.status === 200 ? "Cancelled." : `Not cancelled: ${String(r.body.error)}`);
      process.exit(130);
    });
  };
  process.once("SIGINT", onSigint);
  let after = 0;
  try {
    for (;;) {
      const r = await call(`/${id}/events?after=${after}&wait=${o.pollMs ?? 10_000}`, {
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
    process.removeListener("SIGINT", onSigint);
  }
}

function describe(e: NumberedUpdateEvent, name: string): string | null {
  switch (e.kind) {
    case "offered":
      return e.attempt > 1
        ? `Offered again (attempt ${e.attempt}).`
        : `Offered; waiting for ${name}…`;
    case "progress":
      return `  ${String(e.percent).padStart(3)} %  ${mb(e.sent)} of ${mb(e.size)}`;
    case "away":
      return `${name} went away at ${mb(e.at)}; it resumes when it is back.`;
    case "resumed":
      return `Resuming at ${mb(e.offset)}.`;
    case "verifying":
      return "Every byte is there; the device checks the image…";
    case "restarting":
      return `Sent in ${e.seconds} s. ${name} restarts into the new firmware and has to prove itself (reach this hub)…`;
    case "back":
      return `${name} is back, running ${e.firmware}.`;
    case "proven":
      return `Done: ${name} runs ${e.firmware} (proven ${e.seconds} s after the restart).`;
    case "rolled-back":
      return `${name} rolled back: ${e.firmware} did not prove itself${e.reason ? ` (${reasonText(e.reason)})` : ""}. It runs the firmware from before.`;
    case "refused":
      return `${name} refused the update: ${e.message}.`;
    case "failed":
      return `The update failed: ${e.message}. ${name} keeps the firmware it runs.`;
    case "cancelled":
      return "Cancelled.";
  }
}
