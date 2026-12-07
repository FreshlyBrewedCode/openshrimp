import { join } from "node:path";
import type { Clock, Log } from "./hub.ts";
import { Scheduler } from "./schedule.ts";
import { DocStore, VersionedStore } from "./store.ts";

/**
 * The hub's data dir: what must survive a restart (ADR 0007). Apart from the config dir (tokens,
 * the user's settings): data the hub writes for itself, which a user backs up but never edits.
 *
 *   <data dir>/
 *     schedules.json          every schedule entry (schedule.ts)
 *     apps/<id>/<n>.json      app manifests, one file per version, the newest 10 kept
 *     stores/<id>.json        each app's store: one JSON document, ≤ 64 KiB
 *     runtime/<id>.json       what the runtime keeps per app: paused, the widgets it shows
 *
 * Opening reads nothing but `schedules.json` and creates nothing; directories appear on the
 * first write. Live widgets are not here: they stay in memory (see docs/agents/hub.md).
 */

/** An app's store document. */
export const MAX_STORE_BYTES = 64 * 1024;
/** One version of an app manifest. */
export const MAX_MANIFEST_BYTES = 256 * 1024;
/** All schedule entries together. */
export const MAX_SCHEDULES_BYTES = 1024 * 1024;
/** The runtime's record of one app (paused, the widgets it shows). */
export const MAX_RUNTIME_BYTES = 64 * 1024;
/** Manifest versions kept per app. */
export const MANIFEST_VERSIONS_KEPT = 10;

export interface Data {
  dir: string;
  /** App manifests, versioned, by app id. */
  apps: VersionedStore;
  /** App stores, by app id. */
  stores: DocStore;
  /** The apps runtime's own record per app, by app id (apps/runtime.ts). */
  runtime: DocStore;
  schedules: Scheduler;
}

export function openData(dir: string, opts: { clock: Clock; log?: Log; timeZone?: string }): Data {
  const log = opts.log;
  return {
    dir,
    apps: new VersionedStore(join(dir, "apps"), {
      maxBytes: MAX_MANIFEST_BYTES,
      keep: MANIFEST_VERSIONS_KEPT,
      log,
    }),
    stores: new DocStore(join(dir, "stores"), { maxBytes: MAX_STORE_BYTES, log }),
    runtime: new DocStore(join(dir, "runtime"), { maxBytes: MAX_RUNTIME_BYTES, log }),
    schedules: new Scheduler({
      docs: new DocStore(dir, { maxBytes: MAX_SCHEDULES_BYTES, log }),
      clock: opts.clock,
      log,
      timeZone: opts.timeZone,
    }),
  };
}
