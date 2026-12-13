import type { SecretStore } from "../secrets/store.ts";
import { madeKeyLine } from "./cli-firmware.ts";
import type { Caller } from "./cli-update.ts";
import { firmwareKey } from "./firmware-key.ts";
import { askText, type AskState } from "./trust.ts";

/**
 * `openshrimp device trust-firmware <name>` (ADR 0015, section 2; epic #174's task 4): asks a
 * paired, connected shrimp to trust this hub's firmware key. The shrimp shows "Trust firmware key
 * <fingerprint> from <hub>?" (or, when it keeps another key of this hub, "Trust the new firmware
 * key <fingerprint> from <hub>?"), and only a press on the shrimp answers it. The command prints
 * the same fingerprint, so the owner can compare. For a shrimp paired before the hub had the key (ADR
 * 0015, open point 1), or after the hub's key changed (open point 2); at pairing the shrimp asks
 * by itself. Makes the key on first use, as `device update` does.
 */

type Out = (line: string) => void;

export interface TrustOptions {
  name: string;
  openStore: () => Promise<SecretStore>;
  /** The lock file under which the firmware key is made on first use (firmware-key.ts). */
  keyLock?: string;
  call: Caller;
  out?: Out;
  err?: Out;
  pollMs?: number;
}

export async function trustFirmwareCommand(o: TrustOptions): Promise<number> {
  const out = o.out ?? console.log;
  const err = o.err ?? console.error;
  const got = await firmwareKey(await o.openStore(), {
    create: true,
    ...(o.keyLock ? { lock: o.keyLock } : {}),
  });
  if (!got) return 1;
  if (got.created) out(madeKeyLine(got.key));
  const q = new URLSearchParams({ device: o.name });
  const started = await o.call(`/trust?${q}`, { method: "POST" });
  if (started.status !== 200) {
    err(
      started.status === 403
        ? "the hub does not know this hub's local key: is it the one with this data dir?"
        : String(started.body.error ?? `the hub answered ${started.status}`),
    );
    return 1;
  }
  const id = Number(started.body.id);
  const fp = String(started.body.fingerprint ?? "");
  out(
    `Asking ${o.name} to trust this hub's firmware key ${fp} (key id ${String(started.body.keyId)}).`,
  );
  // The offer went out ("sent"): what follows is the shrimp's word.
  let state: AskState = "sent";
  for (;;) {
    const r = await o.call(
      `/trust/${id}?${new URLSearchParams({ after: state, wait: String(o.pollMs ?? 10_000) })}`,
      { method: "GET" },
    );
    if (r.status !== 200) {
      err(`lost the question: ${String(r.body.error ?? r.status)}`);
      return 1;
    }
    const now = r.body.state as AskState;
    if (now !== state) {
      state = now;
      const earlier = typeof r.body.earlier === "string" ? r.body.earlier : undefined;
      const still = r.body.still === true;
      (now === "trusted" || now === "asking" ? out : err)(askText(now, o.name, fp, earlier, still));
    }
    if (r.body.over === true) return state === "trusted" ? 0 : 1;
  }
}
