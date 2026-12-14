import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { RELEASE_CHANNELS, type ReleaseChannel } from "@openshrimp/protocol";
import type { Log } from "../hub.ts";
import type { ListingCache, Seen, Candidate } from "./releases.ts";

/**
 * The hub's update settings and its update state (epic #227; docs/agents/hub.md, "Updates").
 *
 * - **Settings** are the owner's, in the config dir: `updates.json`,
 *   `{"check": true, "at": null, "channel": "stable", "automatic": false}`. Written by
 *   `openshrimp update channel|settings` and by the phone (`updates-settings`).
 * - **State** is the hub's own, in the state dir (it belongs to this machine and is not a setting):
 *   `updates/state.json`, the last check, the newest index seen per channel, GitHub's ETag.
 *
 * **Neither file ever stops the hub.** Each field is read on its own: one that is missing or
 * wrong takes its default (and the hub says which); fields this version does not know (a newer
 * hub wrote them) are kept as they are when the file is written again; a file that is not JSON
 * at all is set aside (`<file>.corrupt-<time>`) and the defaults apply. Writes are atomic (temp
 * file, fsync, rename), mode 0600.
 */

export const UPDATES_FILE = "updates.json";
export const STATE_DIR = "updates";
export const STATE_FILE = "state.json";

/** The quiet hour the daily check runs in by default (local time), plus this hub's own minutes. */
export const DEFAULT_CHECK_HOUR = 4;

export interface UpdateSettings {
  /** The daily check is on (default; ADR 0015, open point 12). */
  check: boolean;
  /** Its time, `hh:mm` local; null: the default (`DEFAULT_CHECK_HOUR` and this hub's minutes). */
  at: string | null;
  channel: ReleaseChannel;
  /** Install without asking at the check's time (off; stored only, acted on in a later task). */
  automatic: boolean;
}

export const DEFAULT_SETTINGS: UpdateSettings = {
  check: true,
  at: null,
  channel: "stable",
  automatic: false,
};

export const HHMM = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/** The minutes past the quiet hour this hub checks at: from its hub id, the same every day. */
export function checkMinutes(hubId: Uint8Array): number {
  const d = createHash("sha256").update("openshrimp/update-check\n").update(hubId).digest();
  return d.readUInt16BE(0) % 60;
}

/** The daily check's time: the setting, or the default for this hub. */
export const checkTime = (s: UpdateSettings, hubId: Uint8Array): string =>
  s.at ??
  `${String(DEFAULT_CHECK_HOUR).padStart(2, "0")}:${String(checkMinutes(hubId)).padStart(2, "0")}`;

type Raw = Record<string, unknown>;

/** Reads a JSON object file; a file that is not one is set aside. Missing: null. */
function readObject(file: string, log: Log): Raw | null {
  if (!existsSync(file)) return null;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (e) {
    log(`updates: ${file} does not read (${(e as Error).message}); the defaults apply`);
    return null;
  }
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Raw;
  } catch {
    // below
  }
  const aside = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    renameSync(file, aside);
    log(`updates: ${file} is not a JSON object; set aside as ${aside}, the defaults apply`);
  } catch (e) {
    log(
      `updates: ${file} is not a JSON object and could not be set aside (${(e as Error).message})`,
    );
  }
  return null;
}

/** Writes a JSON file atomically, mode 0600, its folder 0700. */
export function writeJson(file: string, value: unknown) {
  const dir = join(file, "..");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = openSync(tmp, "w", 0o600);
  try {
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export interface LoadedSettings {
  settings: UpdateSettings;
  file: string;
  /** The fields that were wrong and took their default, in words (empty: all well). */
  problems: string[];
  /** The file as read: fields of a newer hub survive a write. */
  raw: Raw;
}

/** The settings from the config dir; never throws. */
export function loadSettings(configDir: string, log: Log = () => {}): LoadedSettings {
  const file = join(configDir, UPDATES_FILE);
  const raw = readObject(file, log) ?? {};
  const problems: string[] = [];
  const s: UpdateSettings = { ...DEFAULT_SETTINGS };
  const take = <K extends keyof UpdateSettings>(
    k: K,
    ok: (v: unknown) => v is UpdateSettings[K],
    words: string,
  ) => {
    if (!(k in raw)) return;
    if (ok(raw[k])) s[k] = raw[k];
    else
      problems.push(
        `${UPDATES_FILE}: "${k}" is not ${words}; ${JSON.stringify(DEFAULT_SETTINGS[k])} applies`,
      );
  };
  take("check", (v): v is boolean => typeof v === "boolean", "true or false");
  take(
    "at",
    (v): v is string | null => v === null || (typeof v === "string" && HHMM.test(v)),
    'a time "hh:mm" or null',
  );
  take(
    "channel",
    (v): v is ReleaseChannel => (RELEASE_CHANNELS as readonly unknown[]).includes(v),
    '"stable" or "prerelease"',
  );
  take("automatic", (v): v is boolean => typeof v === "boolean", "true or false");
  return { settings: s, file, problems, raw };
}

export type SettingsPatch = Partial<UpdateSettings>;

/** Changes the settings (only the fields given) and writes them; returns them as they are now. */
export function saveSettings(
  configDir: string,
  patch: SettingsPatch,
  log: Log = () => {},
): UpdateSettings {
  if (patch.at !== undefined && patch.at !== null && !HHMM.test(patch.at))
    throw new Error(`"${patch.at}" is not a time hh:mm`);
  if (patch.channel !== undefined && !RELEASE_CHANNELS.includes(patch.channel))
    throw new Error(`"${String(patch.channel)}" is not stable or prerelease`);
  const before = loadSettings(configDir, log);
  const settings = { ...before.settings, ...patch };
  writeJson(before.file, { ...before.raw, ...settings });
  return settings;
}

// ---------- the state ----------

export interface LastCheck {
  /** When it ended (ms). */
  at: number;
  /** It reached an answer (found something, or found that there is nothing newer). */
  ok: boolean;
  text: string;
  channel: ReleaseChannel;
}

export interface UpdateState {
  last: LastCheck | null;
  /** The newest index verified per channel: never goes down. */
  seen: Partial<Record<ReleaseChannel, Seen>>;
  /** GitHub's ETag for the list, and what it stood for. */
  github: ListingCache | null;
}

export const emptyState = (): UpdateState => ({ last: null, seen: {}, github: null });

const isU32 = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function readSeen(v: unknown): Seen | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Raw;
  if (
    typeof s.version !== "string" ||
    s.version.length > 32 ||
    !isU32(s.order) ||
    typeof s.commit !== "string" ||
    !/^[0-9a-f]{40}$/.test(s.commit) ||
    !isTime(s.at)
  )
    return null;
  return { version: s.version, order: s.order, commit: s.commit, at: s.at };
}

function readCandidate(v: unknown): Candidate | null {
  if (!v || typeof v !== "object") return null;
  const c = v as Raw;
  if (
    typeof c.tag !== "string" ||
    typeof c.version !== "string" ||
    typeof c.prerelease !== "boolean"
  )
    return null;
  return {
    tag: c.tag,
    version: c.version,
    prerelease: c.prerelease,
    indexSize: isU32(c.indexSize) ? c.indexSize : null,
  };
}

export class StateFile {
  readonly file: string;
  private raw: Raw = {};
  state: UpdateState = emptyState();

  constructor(
    stateDir: string,
    private readonly log: Log = () => {},
  ) {
    this.file = join(stateDir, STATE_DIR, STATE_FILE);
    this.load();
  }

  /** Reads the file again; what does not read takes its default, said once in the log. */
  load(): UpdateState {
    const raw = readObject(this.file, this.log) ?? {};
    this.raw = raw;
    const st = emptyState();
    const bad: string[] = [];
    if (raw.last !== undefined) {
      const l = raw.last as Raw | null;
      if (
        l &&
        typeof l === "object" &&
        isTime(l.at) &&
        typeof l.ok === "boolean" &&
        typeof l.text === "string" &&
        (RELEASE_CHANNELS as readonly unknown[]).includes(l.channel)
      )
        st.last = {
          at: l.at,
          ok: l.ok,
          text: l.text.slice(0, 500),
          channel: l.channel as ReleaseChannel,
        };
      else if (raw.last !== null) bad.push("last");
    }
    if (raw.seen !== undefined && raw.seen && typeof raw.seen === "object") {
      for (const ch of RELEASE_CHANNELS) {
        const v = (raw.seen as Raw)[ch];
        if (v === undefined) continue;
        const s = readSeen(v);
        if (s) st.seen[ch] = s;
        else bad.push(`seen.${ch}`);
      }
    }
    if (raw.github !== undefined && raw.github !== null) {
      const g = raw.github as Raw;
      const cands = Array.isArray(g?.candidates) ? g.candidates.map(readCandidate) : null;
      if (typeof g?.etag === "string" && cands && cands.every((c) => c !== null))
        st.github = { etag: g.etag, candidates: cands as Candidate[] };
      else bad.push("github");
    }
    if (bad.length)
      this.log(
        `updates: ${this.file}: ${bad.join(", ")} did not read; left out (the next check fills them in)`,
      );
    this.state = st;
    return st;
  }

  /** Writes the state; fields of a newer hub stay. A failed write is logged, never thrown. */
  save(next: UpdateState): void {
    this.state = next;
    try {
      // A newer hub's file keeps its version number: this one only wrote the fields it knows.
      const v = typeof this.raw.v === "number" && this.raw.v > 1 ? this.raw.v : 1;
      writeJson(this.file, { ...this.raw, v, ...next });
    } catch (e) {
      this.log(`updates: the state was not written (${(e as Error).message})`);
    }
  }
}
