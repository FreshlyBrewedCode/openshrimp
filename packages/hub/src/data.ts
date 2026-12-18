import { join } from "node:path";
import type { Clock, Log } from "./hub.ts";
import { PageInbox } from "./pages.ts";
import { ResourceStore } from "./resource-store.ts";
import { Scheduler } from "./schedule.ts";
import { DocStore, VersionedStore } from "./store.ts";

/**
 * The hub's data dir: what must survive a restart (ADR 0007). Apart from the config dir (tokens,
 * the user's settings): data the hub writes for itself, which a user backs up but never edits.
 *
 *   <data dir>/
 *     schedules/app.<id>.json each app's schedule entries, one file per app (schedule.ts)
 *     apps/<id>/<n>.json      app manifests, one file per version, the newest 10 kept
 *     stores/<id>.json        each app's store: one JSON document, ≤ 64 KiB
 *     runtime/<id>.json       what the runtime keeps per app: paused, the widgets it shows
 *     agents/agent-<id>.json  each reported agent: its last report, filled in, and its timers
 *     pages/inbox.json        sent pages, read times, Keep and delivery receipts
 *     pages/bindings.json     internal assistant page references to shared resources
 *     resources/displays.json  assistant display bindings and stop markers (after bind)
 *     resources/state.json    shared lists, countdowns and creation receipts (after start)
 *     brain/<role>.json       the brain's session id per role (brain/acp.ts); brain/<role>/ its cwd
 *
 * Opening reads schedules and the page inbox. It prunes expired pages and moves an old
 * `schedules.json` into `schedules/`. Directories appear on the
 * first write. Other live widgets are not here: they stay in memory (see docs/agents/hub.md).
 */

/** An app's store document. */
export const MAX_STORE_BYTES = 64 * 1024;
/** One version of an app manifest. */
export const MAX_MANIFEST_BYTES = 256 * 1024;
/** The runtime's record of one app (paused, the widgets it shows). */
export const MAX_RUNTIME_BYTES = 64 * 1024;
/** One reported agent (agents.ts): a few short texts and times. */
export const MAX_AGENT_BYTES = 8 * 1024;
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
  /** The reported agents, `agent-<id>` (agents.ts). */
  agents: DocStore;
  pages: PageInbox;
  resources: ResourceStore;
  schedules: Scheduler;
}

export function openData(dir: string, opts: { clock: Clock; log?: Log; timeZone?: string }): Data {
  const log = opts.log;
  const resources = new ResourceStore(dir, opts.clock, log);
  return {
    dir,
    apps: new VersionedStore(join(dir, "apps"), {
      maxBytes: MAX_MANIFEST_BYTES,
      keep: MANIFEST_VERSIONS_KEPT,
      log,
    }),
    stores: new DocStore(join(dir, "stores"), { maxBytes: MAX_STORE_BYTES, log }),
    runtime: new DocStore(join(dir, "runtime"), { maxBytes: MAX_RUNTIME_BYTES, log }),
    agents: new DocStore(join(dir, "agents"), { maxBytes: MAX_AGENT_BYTES, log }),
    pages: new PageInbox(dir, opts.clock, log, { resources }),
    resources,
    schedules: new Scheduler({
      dir,
      clock: opts.clock,
      log,
      timeZone: opts.timeZone,
    }),
  };
}
