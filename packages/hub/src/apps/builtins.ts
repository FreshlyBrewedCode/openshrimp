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
    // Release 3: catalog version 2 (a headline, the reminder kind, done as a check mark).
    release: 3,
    sha256: "cc4594a701f2d51122010058d22ea2c47190fa1cf246894de14795ce5d90879e",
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
    // A broken older release (one this hub's rules no longer read) is upgraded, not a bug.
    const old = apps.brokenBuiltinRelease(b.id);
    const over = have ?? (old !== undefined && old < b.release ? old : undefined);
    const r = await apps.keep(b.manifest, { builtin: b.release });
    if (r.ok)
      log(
        `app ${b.id}: built-in release ${b.release} ${over === undefined ? "installed" : `installed over release ${over}`}`,
      );
    else {
      // One line to say what happened and what stays, then each error whole on its own line: a
      // log viewer cuts a long line at the terminal's width (`systemctl status`), and the
      // errors are what a fix needs.
      const errors = r.validation.errors.length ? r.validation.errors : r.error.split("\n");
      const stays =
        have !== undefined
          ? `release ${have} stays, with the user's store`
          : apps.has(b.id)
            ? "the kept version stays as it is, with the user's store"
            : "it is not installed";
      log(
        `ERROR: the built-in app ${b.id} release ${b.release} was not installed, a bug in the hub; ${stays}. ${errors.length === 1 ? "1 error" : `${errors.length} errors`}:`,
      );
      for (const e of errors) log(`ERROR:   ${e}`);
    }
  }
}
