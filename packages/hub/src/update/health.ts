import type { Log } from "../hub.ts";
import { adoptLauncher, healthMark, writeHealthMark } from "./install-root.ts";
import { checkLauncher } from "./launcher-check.ts";
import { existsSync } from "node:fs";

/**
 * The health mark (docs/agents/releases.md, "Going back"; epic #227, #236): a hub under the
 * launcher writes `<install root>/health/<version>.ok` once it is healthy, and only then. While
 * its release is on trial the launcher waits for that file (5 minutes from its start: up to 3 to serve, then the 2 below) and goes back to the
 * release before when it does not come. Nothing but the hub writes it.
 *
 * **Healthy** means all of:
 * - the HTTP server answers its own `/health` on loopback, as `ok` and at this version;
 * - the data dir opened (the hub got that far: `serve` throws otherwise) and the brains were
 *   constructed (likewise);
 * - it has been up for 2 minutes (`HEALTHY_AFTER_MS`), so a hub that falls over shortly after
 *   it starts (a device's first message, the scheduler's first run, a brain's first use) is not
 *   taken for a good one.
 *
 * A `/health` that does not answer is asked again every 10 s until it does (or the launcher's
 * time runs out and it stops this hub).
 *
 * Once the release has proved itself (now, or at an earlier start), its launcher replaces the
 * one in the install root when it differs and passes its own trial (`adoptLauncher`,
 * launcher-check.ts: `sh -n`, then healthy, crash → back and never healthy → back in throwaway
 * roots): a launcher changes only with a release that is known to be good, and only to one
 * that is seen to go back. The one before stays as `launcher.previous`.
 */

export const HEALTHY_AFTER_MS = 120_000;
export const HEALTH_RETRY_MS = 10_000;

export interface HealthOptions {
  /** The install root (the launcher's `OPENSHRIMP_HOME`). */
  root: string;
  /** This hub's version: the release folder's name. */
  version: string;
  /** The hub's own address (`http://127.0.0.1:<port>`). */
  url: string;
  /** What the hub got through at start. */
  dataOpened: boolean;
  brainsMade: boolean;
  log: Log;
  /** Tests: shorter times, another fetch. */
  afterMs?: number;
  retryMs?: number;
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  adopt?: (root: string, version: string) => Promise<string | null>;
}

/** Asks the hub's own `/health`: null when it answers ok at this version, else why not. */
export async function askHealth(
  url: string,
  version: string,
  f: HealthOptions["fetch"] = (i, init) => fetch(i, init),
): Promise<string | null> {
  try {
    const res = await f(`${url}/health`, { signal: AbortSignal.timeout(5_000) });
    if (res.status !== 200) return `/health answered ${res.status}`;
    const body = (await res.json()) as { ok?: unknown; version?: unknown };
    if (body.ok !== true) return "/health does not say ok";
    if (body.version !== version) return `/health says version ${String(body.version)}`;
    return null;
  } catch (e) {
    return `/health did not answer (${(e as Error).message})`;
  }
}

/**
 * Writes the health mark once the hub is healthy (see above). Returns a stop function (the hub
 * stopping before it is healthy writes nothing).
 */
export function watchHealth(o: HealthOptions): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const mark = healthMark(o.root, o.version);
  if (!o.dataOpened || !o.brainsMade) {
    o.log(
      `release: not healthy: ${!o.dataOpened ? "the data dir did not open" : "the brains were not made"}; no health mark`,
    );
    return () => {};
  }
  // A release that proved itself brings its launcher (after `sh -n`): see adoptLauncher.
  const adopt = () => {
    void (o.adopt ?? ((r, v) => adoptLauncher(r, v, checkLauncher)))(o.root, o.version).then(
      (said) => {
        if (said) o.log(`release: ${said}`);
      },
      (e: unknown) => o.log(`release: the launcher was not put in place (${(e as Error).message})`),
    );
  };
  if (existsSync(mark)) {
    adopt();
    return () => {};
  }
  let lastWhy: string | null = null;
  const attempt = async () => {
    timer = null;
    if (stopped) return;
    const why = await askHealth(o.url, o.version, o.fetch);
    if (stopped) return;
    if (why === null) {
      try {
        writeHealthMark(o.root, o.version, (o.now ?? Date.now)());
        o.log(`release: ${o.version} is healthy (health mark written)`);
        adopt();
      } catch (e) {
        o.log(`release: the health mark was not written (${(e as Error).message})`);
        timer = setTimeout(attempt, o.retryMs ?? HEALTH_RETRY_MS);
      }
      return;
    }
    if (why !== lastWhy) o.log(`release: not healthy yet: ${why}`);
    lastWhy = why;
    timer = setTimeout(attempt, o.retryMs ?? HEALTH_RETRY_MS);
  };
  timer = setTimeout(attempt, o.afterMs ?? HEALTHY_AFTER_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
