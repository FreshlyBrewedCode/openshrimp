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
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { RELEASE_CHANNELS, type ReleaseChannel } from "@openshrimp/protocol";
import type { Log } from "../hub.ts";
import type { Candidate, ListingCaches, Seen } from "./releases.ts";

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
 * at all is set aside (`<file>.corrupt-<time>`) and the defaults apply (by the hub; a CLI command
 * that only reads, `update status`, leaves the file as it is). Writes are atomic (temp file,
 * fsync, rename), mode 0600.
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

/**
 * Reads a JSON object file; a file that is not one is set aside unless `readOnly` (then only
 * ignored). Missing: null.
 */
function readObject(file: string, log: Log, readOnly = false): Raw | null {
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
  if (readOnly) {
    log(`updates: ${file} is not a JSON object; the defaults apply (left as it is)`);
    return null;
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
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, 0o600);
    renameSync(tmp, file);
  } catch (e) {
    // Nothing left behind: a write or a rename that fails (a full disk, a folder in the way)
    // takes its temp file with it.
    rmSync(tmp, { force: true });
    throw e;
  }
}

export interface LoadedSettings {
  settings: UpdateSettings;
  file: string;
  /** The fields that were wrong and took their default, in words (empty: all well). */
  problems: string[];
  /** The file as read: fields of a newer hub survive a write. */
  raw: Raw;
}

/** The settings from the config dir; never throws. `readOnly`: a broken file is left as it is. */
export function loadSettings(
  configDir: string,
  log: Log = () => {},
  o: { readOnly?: boolean } = {},
): LoadedSettings {
  const file = join(configDir, UPDATES_FILE);
  const raw = readObject(file, log, o.readOnly === true) ?? {};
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

/** A file's identity: an atomic write makes a new one (a new inode), any edit a new mtime. */
function identity(file: string): string {
  try {
    const st = statSync(file);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return "missing";
  }
}

/**
 * The settings as the running hub reads them: again only when the file changed (the phone's
 * topic asks for them often), so a broken file, or one that cannot be set aside (a read-only
 * config dir), is logged once per change, not on every read.
 */
export class SettingsFile {
  private seen: string | null = null;
  private loaded: LoadedSettings | null = null;

  constructor(
    readonly configDir: string,
    private readonly log: Log,
    private readonly readOnly = false,
  ) {}

  get(): LoadedSettings {
    const file = join(this.configDir, UPDATES_FILE);
    const now = identity(file);
    if (this.loaded && now === this.seen) return this.loaded;
    const l = loadSettings(this.configDir, this.log, {
      readOnly: this.readOnly,
    });
    for (const p of l.problems) this.log(`updates: ${p}`);
    this.loaded = l;
    // Read after loading: a file set aside meanwhile is "missing" now, and stays read as such.
    this.seen = identity(file);
    return l;
  }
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
  /** GitHub's ETags per address (the latest release, the list), and what each stood for. */
  github: ListingCaches;
}

export const emptyState = (): UpdateState => ({
  last: null,
  seen: {},
  github: {},
});

/** The most addresses whose ETag is kept (there are two). */
const MAX_CACHED = 4;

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

  /** `readOnly` (the CLI's `update status`): a broken file is left as it is, nothing is written. */
  constructor(
    stateDir: string,
    private readonly log: Log = () => {},
    private readonly readOnly = false,
  ) {
    this.file = join(stateDir, STATE_DIR, STATE_FILE);
    this.load();
  }

  /** Reads the file again; what does not read takes its default, said once in the log. */
  load(): UpdateState {
    const raw = readObject(this.file, this.log, this.readOnly) ?? {};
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
      const all = typeof raw.github === "object" ? Object.entries(raw.github as Raw) : null;
      let ok = all !== null;
      for (const [url, v] of (all ?? []).slice(0, MAX_CACHED)) {
        const g = v as Raw | null;
        const cands = Array.isArray(g?.candidates) ? g.candidates.map(readCandidate) : null;
        if (url.startsWith("https://") && typeof g?.etag === "string" && cands?.every((c) => c))
          st.github[url] = { etag: g.etag, candidates: cands as Candidate[] };
        else ok = false;
      }
      // An ETag that does not read is only a lost shortcut: the next check asks in full.
      if (!ok) bad.push("github");
    }
    if (bad.length)
      this.log(
        `updates: ${this.file}: ${bad.join(", ")} did not read; left out (the next check fills them in)`,
      );
    this.state = st;
    return st;
  }

  /**
   * The system update's part of the file (`system`, system.ts reads it), as it was last loaded or
   * written: this class does not read it, only keeps it, like any field it does not know.
   */
  get system(): unknown {
    return this.raw.system;
  }

  /**
   * Writes the system update's part, the rest as it is (one file, one writer: the hub that
   * runs). Returns whether it was written; a failed write is logged, never thrown.
   */
  saveSystem(system: unknown): boolean {
    this.raw = { ...this.raw, system };
    if (this.readOnly) return false;
    try {
      const v = typeof this.raw.v === "number" && this.raw.v > 1 ? this.raw.v : 1;
      writeJson(this.file, { ...this.raw, v, ...this.state });
      return true;
    } catch (e) {
      this.log(`updates: the system update's state was not written (${(e as Error).message})`);
      return false;
    }
  }

  /** Writes the state; fields of a newer hub stay. A failed write is logged, never thrown. */
  save(next: UpdateState): void {
    this.state = next;
    if (this.readOnly) return;
    try {
      // A newer hub's file keeps its version number: this one only wrote the fields it knows.
      const v = typeof this.raw.v === "number" && this.raw.v > 1 ? this.raw.v : 1;
      writeJson(this.file, { ...this.raw, v, ...next });
    } catch (e) {
      this.log(`updates: the state was not written (${(e as Error).message})`);
    }
  }
}
