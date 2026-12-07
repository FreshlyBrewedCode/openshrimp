import { createHash } from "node:crypto";
import type { Log } from "../hub.ts";
import reminders from "./builtin/reminders.json" with { type: "json" };
import type { AppRuntime } from "./runtime.ts";

/**
 * The apps that ship with the hub, written as manifests like any other app (ADR 0007), so they
 * prove the format. Installed when the hub first starts with a data dir, upgraded when the hub
 * carries a newer `release`; an upgrade is a new version, so the app's store (the user's items)
 * stays. A built-in app can be paused, never removed or overwritten (`keep` and `edit` refuse its
 * id), so the assistant can always count on it.
 *
 * Changing a manifest here means bumping its `release` and its `sha256` (a test checks the pair).
 */
export interface BuiltinApp {
  id: string;
  release: number;
  /** sha256 of `JSON.stringify(manifest)`: a changed file without a new release fails a test. */
  sha256: string;
  manifest: Record<string, unknown>;
}

export const BUILTIN_APPS: readonly BuiltinApp[] = [
  {
    id: "reminders",
    release: 1,
    sha256: "9a6f5b213a5941957ed5e9a286102aa440c97de860579c4e55e1b8c8430a121f",
    manifest: reminders,
  },
];

export const manifestHash = (m: unknown) =>
  createHash("sha256").update(JSON.stringify(m)).digest("hex");

/** Install the built-in apps that are missing or older than this hub's release. */
export async function installBuiltins(
  apps: AppRuntime,
  log: Log,
  builtins: readonly BuiltinApp[] = BUILTIN_APPS,
): Promise<void> {
  for (const b of builtins) {
    const have = apps.builtinRelease(b.id);
    if (have !== undefined && have >= b.release) continue;
    const r = await apps.keep(b.manifest, { builtin: b.release });
    if (r.ok)
      log(
        `app ${b.id}: built-in release ${b.release} ${have === undefined ? "installed" : `installed over release ${have}`}`,
      );
    else log(`app ${b.id}: the built-in app was not installed (a bug in the hub): ${r.error}`);
  }
}
