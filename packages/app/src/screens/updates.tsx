import { useEffect, useRef, useState, type ReactNode } from "react";
import { RELEASE_REPOSITORY } from "@openshrimp/protocol";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import {
  HubError,
  type HubClient,
  type HubInfo,
  type Shrimp,
  type UpdateRun,
  type Updates,
  type UpdateSettingsPatch,
} from "../hub/types.ts";
import { notBack, notBackWords, restarting } from "../hub/restart.ts";
import { useNav } from "../nav/router.tsx";
import type { Route } from "../nav/routes.ts";
import { DevicePicture } from "../ui/device.tsx";
import { Icon, KindIcon } from "../ui/icons.tsx";
import { ago, Key, Pane, Screen, Seg, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

/**
 * The updates on the phone (design round 10, moment 8; #270; ADR 0015, section 6): the question
 * on Home like any ask, the ask opened (every device with its two versions), "Updating" with a
 * pane per device, done as one calm line, a shrimp that went back in plain words, and Settings ›
 * Updates. The Yes for a hub's firmware key is never here: that one is given on the shrimp.
 *
 * The hub restarts in the middle of an update (into the new release), so the link drops for some
 * seconds: while the run is in the hub's step that reads as part of the update ("Restarting"),
 * never as an error. The app itself comes from the hub: once the hub is back on another version
 * the open page is the older one, so it reloads itself on a calm place (`NewAppReload`).
 */

/**
 * A hub that says nothing about updates (one from before them: its `ops` lack them). Otherwise
 * no `updates` yet means they have not arrived yet (right after a reload): nothing is said.
 */
const silent = (hub: HubClient) => hub.can?.("updates-check") === false;

/** "Update to 0.3.0, asked again tomorrow 03:00": the question put off with Later. */
const laterWords = (u: Updates, now: number) =>
  u.later
    ? `Update to ${u.later.version}, asked again ${whenOf(u.later.until, now, u.zone)}`
    : null;

/** The update, opened: its parent is Home (`nav/routes.ts`). */
const UPDATE: Route = { name: "update" };

// ---- what the moment is ----------------------------------------------------------------------

/** A run that still moves: the hub's step, its restart, the shrimps' turn. */
export const running = (r: UpdateRun | null): boolean =>
  r !== null &&
  r.ended === null &&
  (r.phase === "hub" || r.phase === "restarting" || r.phase === "shrimps");

/** Ended badly: a shrimp went back (the rest not started), the hub went back, or it failed. */
const wentBadly = (r: UpdateRun) =>
  r.ended !== null && (r.phase === "stopped" || r.phase === "went-back" || r.phase === "failed");

const DAY = 24 * 3600_000;

/** What this phone has seen of the last runs (so a line leaves once you left the screen). */
const SEEN_KEY = "openshrimp-updates-seen";
function seenRuns(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function markSeen(key: string) {
  try {
    localStorage.setItem(
      SEEN_KEY,
      JSON.stringify([key, ...seenRuns().filter((k) => k !== key)].slice(0, 8)),
    );
  } catch {
    // Private mode: the line shows again next time, nothing worse.
  }
}
/** The key a run is seen under: its id and how far it got (waiting, then done, are two lines). */
const seenKey = (r: UpdateRun) => `${r.id}:${r.phase}`;

/**
 * The headline Home takes for the update, or null to leave it to the link's words and the asks
 * (also for a hub that has not come back from its update: then the link's words say it).
 */
export function updateTitle(u: Updates | null, info: HubInfo, now: number): string | null {
  if (!u || notBack(u, info, now)) return null;
  if (running(u.run) || restarting(u, info, now)) return "Updating";
  return null;
}

/** The byline's right side while the hub restarts into the new release. */
export const RESTARTING = "Restarting…";

// ---- small words --------------------------------------------------------------------------------

const VERSION_RE = /^\d+\.\d+\.\d+/;
/** "0.3.0", or a simulator's words. */
const versionOf = (s: Shrimp) =>
  s.firmware && VERSION_RE.test(s.firmware.version) ? s.firmware.version : null;
const isSimulator = (s: Shrimp) => s.firmware?.version.startsWith("lab") ?? false;

/** "09:12", in the hub's zone when it said one. */
export function clockOf(ms: number, zone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      ...(zone ? { timeZone: zone } : {}),
    }).format(ms);
  } catch {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
}

/** "today 09:12", "yesterday 03:00", "tomorrow 03:00", "14 Dec 03:00". */
export function whenOf(ms: number, now: number, zone?: string): string {
  const day = (t: number) => {
    try {
      return new Intl.DateTimeFormat("en-CA", zone ? { timeZone: zone } : {}).format(t);
    } catch {
      return new Date(t).toDateString();
    }
  };
  const d = day(ms);
  if (d === day(now)) return `today ${clockOf(ms, zone)}`;
  if (d === day(now - DAY)) return `yesterday ${clockOf(ms, zone)}`;
  if (d === day(now + DAY)) return `tomorrow ${clockOf(ms, zone)}`;
  let date: string;
  try {
    date = new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      ...(zone ? { timeZone: zone } : {}),
    }).format(ms);
  } catch {
    date = d;
  }
  return `${date} ${clockOf(ms, zone)}`;
}

/** The release's page (its notes), on the project's GitHub. */
export const notesUrl = (version: string) =>
  `https://github.com/${RELEASE_REPOSITORY}/releases/tag/v${version}`;

/** "Bedside is on a battery at 34 %": why a shrimp's turn waits, before the Yes. */
function turnWords(s: Shrimp | undefined, first: boolean): string {
  if (!s) return "when it is back";
  if (!s.online && !s.updatesOnly) return "away now: it updates when it is back";
  if (s.battery !== undefined && s.battery <= 50)
    return `at ${s.battery} %: when it is on the cable`;
  return first ? "then, about 2 minutes" : "after that, about 2 minutes";
}

// ---- Home: the pane on top, "Updating", the line, "Went back" ---------------------------------

/**
 * What Home shows of the updates, above the asks: the question (orange, like an ask), the run's
 * panes while it moves, one calm line once it is done (it leaves when you leave Home), or a pane
 * for a shrimp that went back (it leaves once opened).
 */
export function UpdateHome() {
  const hub = useHub();
  const nav = useNav();
  const u = useLive(hub.updates);
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  const now = useNow();
  const [seen] = useState(seenRuns);
  const r = u?.run ?? null;
  const fresh = r !== null && r.ended !== null && now - r.ended < DAY && !seen.includes(seenKey(r));
  const line =
    r &&
    ((fresh && (r.phase === "done" || r.phase === "cancelled")) ||
      (r.phase === "waiting" && !seen.includes(seenKey(r))));
  // The line leaves when Home does.
  const shown = useRef<string | null>(null);
  const showing = line && r ? seenKey(r) : null;
  useEffect(() => {
    shown.current = showing;
  }, [showing]);
  useEffect(
    () => () => {
      if (shown.current) markSeen(shown.current);
    },
    [],
  );
  if (!u) return null;
  const open = () => nav.push(UPDATE);
  if (u.question && !running(r)) return <QuestionPane u={u} shrimps={shrimps} />;
  if (running(r)) return <RunPanes u={u} run={r!} shrimps={shrimps} info={info} now={now} />;
  if (r && fresh && wentBadly(r))
    return <WentBackPane run={r} info={info} shrimps={shrimps} now={now} />;
  if (line && r) return <DoneLine run={r} onOpen={open} />;
  return null;
}

function QuestionPane({ u, shrimps }: { u: Updates; shrimps: Shrimp[] }) {
  const q = u.question!;
  const n = q.scope.shrimps.length;
  const who = `${q.scope.hub ? "Hub" : ""}${q.scope.hub && n ? " + " : ""}${n ? `${n} ${n === 1 ? "shrimp" : "shrimps"}` : ""}`;
  const away = q.scope.shrimps.filter((name) => {
    const s = shrimps.find((x) => x.name === name);
    return s && !s.online && !s.updatesOnly;
  });
  const detail = `${who}${away.length ? ` · ${away.join(" and ")} ${away.length > 1 ? "are" : "is"} away` : ""}`;
  return (
    <Pane
      need
      minHeight={150}
      to={UPDATE}
      label={`OpenShrimp asks: Update to ${q.version}? ${detail}. Open it.`}
    >
      <div className="col" style={{ padding: "18px 0" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            minHeight: 22,
          }}
        >
          <KindIcon kind="device" size={22} />
          <div
            style={{
              fontSize: "0.9375rem",
              lineHeight: "1.25rem",
              fontWeight: 600,
              flex: 1,
            }}
          >
            OpenShrimp
          </div>
        </div>
        <div className="n" style={{ marginTop: 8, fontSize: "1.75rem", lineHeight: "2rem" }}>
          Update to {q.version}?
        </div>
        <div className="d" style={{ marginTop: 6 }}>
          {detail}
        </div>
      </div>
      <div className="disc fill big">
        <Icon name="arrow" size={24} />
      </div>
    </Pane>
  );
}

/** One pane per device while the run moves: the hub, then each shrimp in its turn. */
function RunPanes({
  u,
  run,
  shrimps,
  info,
  now,
}: {
  u: Updates;
  run: UpdateRun;
  shrimps: Shrimp[];
  info: HubInfo;
  now: number;
}) {
  return (
    <>
      <HubPane u={u} run={run} info={info} now={now} alt />
      {run.shrimps.map((x, i) => (
        <ShrimpRunPane
          key={x.name}
          step={x}
          run={run}
          shrimp={shrimps.find((s) => s.name === x.name)}
          alt={i % 2 === 1}
        />
      ))}
    </>
  );
}

function hubWords(
  u: Updates,
  run: UpdateRun,
  info: HubInfo,
  now: number,
): { line: string; done: boolean } {
  if (notBack(u, info, now))
    return { line: `${run.from} → ${run.version} · not back from its restart`, done: false };
  if (restarting(u, info, now) || run.hub === "restarting")
    return {
      line: `${run.from} → ${run.version} · restarting, back in a moment`,
      done: false,
    };
  switch (run.hub) {
    case "staging":
      return {
        line: `${run.from} → ${run.version} · fetching it`,
        done: false,
      };
    case "installing":
      return { line: `${run.from} → ${run.version} · installing`, done: false };
    case "on-trial":
      return { line: `${run.version} · proving itself`, done: false };
    case "updated":
      return { line: `${run.version} · done`, done: true };
    case "skipped":
      return { line: `${run.version} · already current`, done: true };
    case "went-back":
      return { line: `went back to ${run.from}`, done: false };
    case "failed":
      return { line: `stays on ${run.from}`, done: false };
  }
}

function HubPane({
  u,
  run,
  info,
  now,
  alt,
}: {
  u: Updates;
  run: UpdateRun;
  info: HubInfo;
  now: number;
  alt?: boolean;
}) {
  const w = hubWords(u, run, info, now);
  return (
    <Pane alt={alt} minHeight={96}>
      <KindIcon kind="home" size={34} cut={alt ? "var(--bg2)" : "var(--bg)"} />
      <div className="col" style={{ padding: "14px 0" }}>
        <div className="n">{info.name}</div>
        <div className="d">{w.line}</div>
      </div>
      {w.done && <Icon name="check" size={26} stroke={3} />}
    </Pane>
  );
}

/** A shrimp's own progress card, as small as a thumbnail: the percent, from → to. */
function ProgressPicture({
  percent,
  from,
  to,
  px,
}: {
  percent: number;
  from: string;
  to: string;
  px: number;
}) {
  return (
    <figure aria-hidden="true" style={{ flex: "none", margin: 0 }}>
      <DevicePicture px={px}>
        <div
          style={{
            position: "absolute",
            inset: 0,
            background: "#000",
            color: "#fff",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "var(--font)",
          }}
        >
          <div style={{ fontSize: 64, fontWeight: 700, letterSpacing: "-0.03em" }}>{percent} %</div>
          <div style={{ fontSize: 26, fontWeight: 600, marginTop: 6 }}>
            {from} → {to}
          </div>
        </div>
      </DevicePicture>
    </figure>
  );
}

function ShrimpRunPane({
  step: x,
  run,
  shrimp,
  alt,
}: {
  step: UpdateRun["shrimps"][number];
  run: UpdateRun;
  shrimp: Shrimp | undefined;
  alt?: boolean;
}) {
  const from = shrimp ? (versionOf(shrimp) ?? run.from) : run.from;
  const counting = x.step === "updating";
  const pct = x.percent ?? 0;
  const head =
    x.step === "updating"
      ? `${from} → ${run.version}${x.percent !== undefined ? ` · ${pct} %` : " · starting"}`
      : x.step === "updated"
        ? `${run.version} · done`
        : x.step === "current"
          ? `${run.version} · already current`
          : x.step === "queued"
            ? `${from} → ${run.version} · next`
            : x.step === "waiting"
              ? `Still on ${from}`
              : x.step === "rolled-back"
                ? `went back to ${from}`
                : `stays on ${from}`;
  const why =
    x.step === "updating"
      ? "Keep it plugged in"
      : x.step === "waiting" ||
          x.step === "failed" ||
          x.step === "not-started" ||
          x.step === "skipped" ||
          x.step === "rolled-back"
        ? sentence(x.text)
        : null;
  return (
    <Pane alt={alt} minHeight={counting ? 150 : 96}>
      {counting ? (
        <ProgressPicture percent={pct} from={from} to={run.version} px={96} />
      ) : (
        <KindIcon kind="device" size={34} cut={alt ? "var(--bg2)" : "var(--bg)"} />
      )}
      <div className="col" style={{ padding: "14px 0" }}>
        <div className="n">{x.name}</div>
        <div className="d">{head}</div>
        {counting && (
          <progress className="meter" value={pct} max={100} aria-label={`${x.name}'s update`} />
        )}
        {why && (
          <div className="d" style={{ marginTop: counting ? 8 : 2 }}>
            {why}
          </div>
        )}
      </div>
      {(x.step === "updated" || x.step === "current") && <Icon name="check" size={26} stroke={3} />}
    </Pane>
  );
}

/** The hub's words as a sentence: capital first, a full stop at the end. */
const sentence = (t: string) => {
  const s = t.trim();
  if (!s) return s;
  const c = s[0]!.toUpperCase() + s.slice(1);
  return /[.!?]$/.test(c) ? c : `${c}.`;
};

/** "Updated to 0.3.0" and what still waits, in one calm line. */
function DoneLine({ run, onOpen }: { run: UpdateRun; onOpen: () => void }) {
  const waits = run.shrimps.filter((x) => x.step === "waiting").length;
  const cancelled = run.phase === "cancelled";
  const text = cancelled ? `Update to ${run.version} stopped` : `Updated to ${run.version}`;
  const right = waits ? `${waits} ${waits === 1 ? "waits" : "wait"}` : "";
  return (
    <button
      type="button"
      className="done-line"
      onClick={onOpen}
      aria-label={`${text}${right ? `, ${right}` : ""}. Open it.`}
    >
      {!cancelled && <Icon name="check" size={20} stroke={3} />}
      <span className="t">{text}</span>
      <span className="sp" />
      {right && <span className="d">{right}</span>}
    </button>
  );
}

/** Which device went back, and what was not started, as on the shrimp: plain words. */
function wentBack(
  run: UpdateRun,
  hubName: string,
  shrimps: Shrimp[],
): { who: string; kind: "home" | "device"; title: string; line: string } {
  const back = run.shrimps.find((x) => x.step === "rolled-back");
  const notStarted = run.shrimps.filter((x) => x.step === "not-started").map((x) => x.name);
  const rest = notStarted.length
    ? ` ${notStarted.join(" and ")} ${notStarted.length > 1 ? "were" : "was"} not started.`
    : "";
  if (back) {
    const why = back.text.match(/lost the hub|did not start|did not prove itself/)?.[0];
    // Its own earlier firmware (what it runs again), not the hub's earlier version.
    const own = shrimps.find((x) => x.name === back.name);
    return {
      who: back.name,
      kind: "device",
      title: `Went back to ${(own && versionOf(own)) ?? run.from}`,
      line: `${why ? `${run.version} ${why}.` : sentence(back.text)}${rest}`,
    };
  }
  if (run.phase === "went-back")
    return {
      who: hubName,
      kind: "home",
      title: `Went back to ${run.from}`,
      line: `${sentence(run.text)} No shrimp was touched.`,
    };
  return {
    who: hubName,
    kind: "home",
    title: `Not updated to ${run.version}`,
    line: sentence(run.text),
  };
}

function WentBackPane({
  run,
  info,
  shrimps,
  now,
}: {
  run: UpdateRun;
  info: HubInfo;
  shrimps: Shrimp[];
  now: number;
}) {
  const w = wentBack(run, info.name, shrimps);
  const when = ago(run.ended ?? now, now);
  return (
    <Pane
      minHeight={130}
      to={UPDATE}
      label={`${w.who}: ${w.title}. ${w.line} Open it.`}
      style={{ borderBottom: "2px solid var(--bg2)" }}
    >
      <div className="col" style={{ padding: "16px 0" }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            minHeight: 22,
          }}
        >
          <KindIcon kind={w.kind} size={22} />
          <div
            style={{
              fontSize: "0.9375rem",
              lineHeight: "1.25rem",
              fontWeight: 600,
              flex: 1,
            }}
          >
            {w.who}
          </div>
          <div className="d" style={{ fontSize: "0.875rem" }}>
            {when}
          </div>
        </div>
        <div className="n" style={{ marginTop: 8 }}>
          {w.title}
        </div>
        <div className="d" style={{ marginTop: 4 }}>
          {w.line}
        </div>
      </div>
      <span style={{ color: "var(--dim)" }}>
        <Icon name="chev" size={24} />
      </span>
    </Pane>
  );
}

/** Home's Settings line while an update is ready ("0.2.0 · update ready"); null otherwise. */
export function settingsLine(u: Updates | null): string | null {
  if (!u) return null;
  if (u.question) return `${u.version} · update ready`;
  if (running(u.run)) return `${u.version} · updating`;
  return null;
}

// ---- the update, opened ---------------------------------------------------------------------------

/**
 * The update, opened (`#/update`): the question grown to the screen (every device with its two
 * versions and when its turn is, what is new; Later and Update in the strip), the run under way
 * (a pane per device; Cancel while the shrimps' turn runs), or how the last one ended (Try again
 * for the shrimps left behind).
 */
export function UpdateScreen() {
  const hub = useHub();
  const u = useLive(hub.updates);
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  const [fix, setFix] = useState<string | null>(null);
  const [busy, setBusy] = useState<"yes" | "later" | "cancel" | null>(null);
  const nav = useNav();
  const now = useNow();
  const r = u?.run ?? null;
  // Opened: a line or a pane about this run has been seen.
  useEffect(() => {
    if (r && r.ended !== null) markSeen(seenKey(r));
  }, [r]);

  if (!u)
    return (
      <Screen
        kind="settings"
        name="Updates"
        title={silent(hub) ? "Not here" : "Updates"}
        sub={silent(hub) ? `${info.name} does not say anything about updates.` : undefined}
        strip={<Strip />}
      />
    );

  const act = async (what: "yes" | "later" | "cancel", f: () => Promise<string>) => {
    setFix(null);
    setBusy(what);
    try {
      await f();
      if (what === "later") nav.back();
    } catch (e) {
      setFix(e instanceof HubError ? e.fix : "That did not reach your hub. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const up = info.link.kind === "connected";

  // The question, or the one put off with Later (also from another phone): still on offer.
  const deferred = !u.question && u.later && !running(r) ? u.later : null;
  if ((u.question && !running(r)) || deferred) {
    const own = shrimps.filter((s) => !isSimulator(s));
    const q = u.question ?? {
      version: deferred!.version,
      scope: {
        hub: u.version !== deferred!.version,
        shrimps: own.filter((s) => versionOf(s) !== deferred!.version).map((s) => s.name),
      },
    };
    const inScope = new Set(q.scope.shrimps);
    const firstTurn = own.find((s) => inScope.has(s.name))?.id;
    return (
      <Screen
        need={!deferred}
        kind="device"
        name="OpenShrimp"
        right={deferred ? "later" : u.later?.version === q.version ? "again" : "now"}
        title={deferred ? `Update to ${q.version}` : `Update to ${q.version}?`}
        sub={deferred ? `Asked again ${whenOf(deferred.until, now, u.zone)}.` : undefined}
        strip={
          <Strip>
            {up && (
              <>
                {!deferred && (
                  <Key
                    variant="line"
                    disabled={busy !== null}
                    onClick={() => void act("later", () => hub.laterUpdate(q.version))}
                  >
                    Later
                  </Key>
                )}
                {u.can.ok && (
                  <Key
                    disabled={busy !== null}
                    onClick={() => void act("yes", () => hub.startUpdate(q.version))}
                  >
                    {busy === "yes" ? "Starting…" : "Update"}
                  </Key>
                )}
              </>
            )}
          </Strip>
        }
      >
        <div
          className={deferred ? undefined : "calm"}
          style={{
            background: deferred ? "var(--bg2)" : "var(--bg)",
            color: "var(--fg)",
            padding: "20px 28px 22px",
          }}
        >
          {q.scope.hub && (
            <Row label={info.name} value={`${u.version} → ${q.version}`} sub="goes first" />
          )}
          {own.map((s) => {
            const v = versionOf(s);
            if (!inScope.has(s.name))
              return (
                <Row
                  key={s.id}
                  label={s.name}
                  value={v ?? "—"}
                  sub={v === q.version ? "already current: not flashed" : "stays as it is"}
                />
              );
            const sub = turnWords(s, s.id === firstTurn);
            return (
              <Row key={s.id} label={s.name} value={`${v ?? "older"} → ${q.version}`} sub={sub} />
            );
          })}
          <Row
            label="New"
            value={
              <a
                href={notesUrl(q.version)}
                target="_blank"
                rel="noreferrer noopener"
                style={{ color: "inherit" }}
              >
                Release notes
              </a>
            }
          />
        </div>
        <output className="d" style={{ padding: "22px 28px 0" }}>
          {!up
            ? `${info.name} is out of reach, so this can't be answered here right now.`
            : !u.can.ok
              ? u.can.text
              : "One Yes covers all of it: the hub first, then each shrimp in turn. A shrimp on a battery waits for the cable."}
        </output>
        {fix && (
          <p className="d" role="alert" style={{ padding: "12px 28px 0" }}>
            {fix}
          </p>
        )}
      </Screen>
    );
  }

  if (r && (running(r) || r.phase === "waiting")) {
    const cancellable = r.phase === "shrimps" || r.phase === "waiting" || r.hub === "on-trial";
    const late = notBack(u, info, now);
    return (
      <Screen
        kind="home"
        name={info.name}
        right={
          restarting(u, info, now)
            ? RESTARTING
            : late
              ? "Reconnecting…"
              : r.by === "automatic"
                ? "automatic"
                : undefined
        }
        title={r.phase === "waiting" ? `Updated to ${r.version}` : "Updating"}
        sub={r.phase === "waiting" ? sentence(r.text) : late ? notBackWords(info.name) : undefined}
        strip={
          <Strip>
            {up && cancellable && (
              <Key
                variant="line"
                disabled={busy !== null}
                onClick={() => void act("cancel", () => hub.cancelUpdate())}
              >
                {busy === "cancel" ? "Stopping…" : "Stop"}
              </Key>
            )}
          </Strip>
        }
      >
        <RunPanes u={u} run={r} shrimps={shrimps} info={info} now={now} />
        {fix && (
          <p className="d" role="alert" style={{ padding: "12px 28px 0" }}>
            {fix}
          </p>
        )}
      </Screen>
    );
  }

  if (r && r.ended !== null) {
    const bad = wentBadly(r);
    const w = bad ? wentBack(r, info.name, shrimps) : null;
    const rest = u.rest;
    return (
      <Screen
        kind={w?.kind ?? "home"}
        name={w?.who ?? info.name}
        right={ago(r.ended, now)}
        title={
          w?.title ??
          (r.phase === "done" ? `Updated to ${r.version}` : `Update to ${r.version} stopped`)
        }
        sub={w?.line ?? sentence(r.text)}
        strip={
          <Strip>
            {up && rest && u.can.ok && (
              <Key
                disabled={busy !== null}
                onClick={() => void act("yes", () => hub.startUpdate(rest.version))}
              >
                {busy === "yes" ? "Starting…" : "Try again"}
              </Key>
            )}
          </Strip>
        }
      >
        <HubPane u={u} run={r} info={info} now={now} alt />
        {r.shrimps.map((x, i) => (
          <ShrimpRunPane
            key={x.name}
            step={x}
            run={r}
            shrimp={shrimps.find((s) => s.name === x.name)}
            alt={i % 2 === 1}
          />
        ))}
        {rest && (
          <p className="d" style={{ padding: "18px 28px 0" }}>
            {sentence(
              rest.text.replace(/: openshrimp update install [^ ]+ updates (it|them)\.?$/, ""),
            )}{" "}
            Try again updates {rest.shrimps.length > 1 ? "them" : "it"}, firmware only.
          </p>
        )}
        {fix && (
          <p className="d" role="alert" style={{ padding: "12px 28px 0" }}>
            {fix}
          </p>
        )}
      </Screen>
    );
  }

  return (
    <Screen
      kind="settings"
      name="Updates"
      title="Up to date"
      sub={sentence(u.summary)}
      strip={<Strip />}
    />
  );
}

function Row({ label, value, sub }: { label: string; value: ReactNode; sub?: string }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 14,
        alignItems: "baseline",
        padding: "6px 0",
      }}
    >
      <div className="lab" style={{ width: 84, flex: "none", overflowWrap: "anywhere" }}>
        {label}
      </div>
      <div style={{ minWidth: 0 }}>
        <div className="t" style={{ fontSize: "1.0625rem", lineHeight: "1.375rem" }}>
          {value}
        </div>
        {sub && (
          <div className="d" style={{ fontSize: "0.9375rem", lineHeight: "1.25rem" }}>
            {sub}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Settings › Updates -------------------------------------------------------------------------

/** Settings' row: the version, and where updates stand in a few words. */
export function updatesDetail(u: Updates, now: number): string {
  if (u.question) return `Update to ${u.question.version} waits for your yes`;
  if (running(u.run)) return `Updating to ${u.run!.version}`;
  const later = laterWords(u, now);
  if (later) return later;
  if (u.run?.phase === "waiting")
    return `${u.run.shrimps
      .filter((x) => x.step === "waiting")
      .map((x) => x.name)
      .join(" and ")} waits for power`;
  if (!u.settings.check) return "The daily check is off";
  return u.settings.automatic
    ? `Every day at ${u.settings.at}, automatic`
    : `Every day at ${u.settings.at}`;
}

/**
 * Settings › Updates (`#/settings/updates`): the version and "Check now", the daily check and
 * when it runs, automatic updates (off by default: then the hub first, then the shrimps, without
 * a question), the pre-release channel, and each shrimp with its version and hash.
 */
export function UpdatesPage() {
  const hub = useHub();
  const say = useSay();
  const u = useLive(hub.updates);
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  const now = useNow();
  const [busy, setBusy] = useState<string | null>(null);
  if (!u)
    return (
      <Screen
        kind="settings"
        name={info.name}
        title="Updates"
        sub={
          silent(hub)
            ? `${info.name} does not say anything about updates: update it by hand.`
            : undefined
        }
        strip={<Strip />}
      />
    );
  const set = async (what: string, patch: UpdateSettingsPatch) => {
    setBusy(what);
    try {
      say(await hub.setUpdateSettings(patch));
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const check = async () => {
    setBusy("check");
    try {
      say((await hub.checkUpdates()).text);
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not reach your hub. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const s = u.settings;
  const status = u.question
    ? `Update to ${u.question.version} waits for your yes`
    : running(u.run)
      ? sentence(u.run!.text)
      : u.later
        ? laterWords(u, now)!
        : u.last
          ? `${u.last.ok && !u.question && /^Up to date/.test(u.last.text) ? "Up to date" : sentence(u.last.text)} · checked ${whenOf(u.last.at, now, u.zone)}`
          : sentence(u.summary);
  const opens = u.question !== null || u.later !== null || u.run !== null;
  const onOff = (label: string, value: boolean, onChange: (v: boolean) => void, key: string) => (
    <Seg
      label={label}
      value={value ? "on" : "off"}
      options={[
        { value: "on", label: "On" },
        { value: "off", label: "Off" },
      ]}
      onChange={(v) => busy !== key && onChange(v === "on")}
    />
  );
  const own = shrimps.filter((x) => !isSimulator(x));
  const waiting = new Map(
    (u.run && (u.run.ended === null || u.run.phase === "waiting") ? u.run.shrimps : [])
      .filter((x) => x.step === "waiting" || x.step === "updating")
      .map((x) => [x.name, x]),
  );
  const pre = u.channels.find((c) => c.id === "prerelease");
  return (
    <Screen
      kind="settings"
      name={info.name}
      right="Settings"
      title="Updates"
      strip={
        <Strip>
          <Key disabled={busy === "check" || u.checking} onClick={() => void check()}>
            {busy === "check" || u.checking ? "Checking…" : "Check now"}
          </Key>
        </Strip>
      }
    >
      <Pane
        alt
        minHeight={104}
        to={opens ? UPDATE : undefined}
        label={
          opens ? `This hub and the app: OpenShrimp ${u.version}. ${status}. Open it.` : undefined
        }
      >
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">This hub and the app</div>
          <div className="n" style={{ marginTop: 5 }}>
            OpenShrimp {u.version}
          </div>
          <div className="d">{status}</div>
          {!u.can.ok && (
            <div className="d" style={{ marginTop: 4 }}>
              {sentence(u.can.text)}
            </div>
          )}
          {u.held && (
            <div className="d" style={{ marginTop: 4 }}>
              {sentence(u.held.text)}
            </div>
          )}
        </div>
        {opens && <Icon name="chev" size={26} />}
      </Pane>
      <Pane minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Look for releases</div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginTop: 5,
            }}
          >
            <div className="n" style={{ flex: 1, minWidth: 0 }}>
              {s.check ? "Every day" : "Off"}
            </div>
            {onOff("The daily check", s.check, (v) => void set("check", { check: v }), "check")}
          </div>
          <div className="d">
            {s.check
              ? `The hub asks GitHub once a day, at ${s.at}. Nothing is sent.`
              : "The hub calls GitHub only when you press Check now."}
          </div>
        </div>
      </Pane>
      {s.check && (
        <Pane alt minHeight={110}>
          <div className="col" style={{ padding: "14px 0" }}>
            <label className="lab" htmlFor="update-at">
              When it looks
            </label>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                marginTop: 5,
              }}
            >
              <input
                id="update-at"
                className="time-input n"
                type="time"
                value={s.at}
                disabled={busy === "at"}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) && v !== s.at) void set("at", { at: v });
                }}
              />
              {!s.atDefault && (
                <Key
                  variant="line"
                  disabled={busy === "at"}
                  onClick={() => void set("at", { at: null })}
                >
                  Default
                </Key>
              )}
            </div>
            <div className="d">
              The hub's time{u.zone ? ` (${u.zone.replace(/_/g, " ")})` : ""}
              {s.atDefault ? ", its default" : ""}. Pick an hour when the shrimps are not in use.
            </div>
          </div>
        </Pane>
      )}
      <Pane alt={!s.check} minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Automatic updates</div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginTop: 5,
            }}
          >
            <div className="n" style={{ flex: 1, minWidth: 0 }}>
              {s.automatic ? "On" : "Off"}
            </div>
            {onOff(
              "Automatic updates",
              s.automatic,
              (v) => void set("automatic", { automatic: v }),
              "automatic",
            )}
          </div>
          <div className="d">
            {s.automatic
              ? s.check
                ? `A new release is installed at ${s.at} without asking: the hub first, then the shrimps. Release builds only; a shrimp on a battery waits for the cable.`
                : "On, but the daily check is off: nothing runs by itself until it is on."
              : "Every update asks you first, here or on a shrimp."}
          </div>
        </div>
      </Pane>
      <Pane alt={!!s.check} minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Pre-releases</div>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              marginTop: 5,
            }}
          >
            <div className="n" style={{ flex: 1, minWidth: 0 }}>
              {s.channel === "prerelease" ? "On" : "Off"}
            </div>
            {onOff(
              "Pre-releases",
              s.channel === "prerelease",
              (v) => void set("channel", { channel: v ? "prerelease" : "stable" }),
              "channel",
            )}
          </div>
          <div className="d">{pre?.words ?? "Every change, before it is a release."}</div>
        </div>
      </Pane>
      {own.length > 0 && (
        <Pane minHeight={96}>
          <div className="col" style={{ padding: "16px 0" }}>
            <div className="lab" style={{ marginBottom: 6 }}>
              Shrimps
            </div>
            {own.map((x) => {
              const w = waiting.get(x.name);
              const v = versionOf(x);
              const right = w
                ? w.step === "updating"
                  ? `${v ?? ""} · updating${w.percent !== undefined ? ` ${w.percent} %` : ""}`
                  : `${v ?? ""} · waits for power`
                : v
                  ? `${v}${x.firmware?.hash ? ` · ${x.firmware.hash}` : ""}`
                  : x.online
                    ? "an older firmware"
                    : "away";
              return (
                <div
                  key={x.id}
                  style={{
                    display: "flex",
                    gap: 12,
                    alignItems: "baseline",
                    minHeight: 28,
                  }}
                >
                  <div className="t" style={{ flex: 1, minWidth: 0, fontSize: "1.0625rem" }}>
                    {x.name}
                  </div>
                  <div
                    className="d"
                    style={{
                      textAlign: "right",
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {right}
                  </div>
                </div>
              );
            })}
          </div>
        </Pane>
      )}
      <p className="d" style={{ padding: "18px 28px 0" }}>
        A shrimp asks on its own screen before it trusts a new firmware key: that Yes is never given
        here.
      </p>
    </Screen>
  );
}

// ---- a page older than its hub ----------------------------------------------------------------------

/** The version this page first met its hub on. */
let pageVersion: string | null = null;

/** Places where a reload loses nothing (no half-typed code, no open sheet). */
const CALM: Route["name"][] = ["home", "update", "updates", "settings"];

/** Set before a reload for a hub of another vocabulary; cleared once a link is up again. */
const RELOADED_KEY = "openshrimp-reloaded-for-version";

/**
 * Reload once for a hub that refused this page as of another vocabulary (`refused`, `version`):
 * the hub updated and the page is the older app. Never twice without a link up in between (the
 * session's flag), so a page the new app does not help either can never loop.
 */
export function reloadForVersion(
  link: HubInfo["link"],
  store: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
  reload: () => void,
): void {
  try {
    if (link.kind === "connected") store?.removeItem(RELOADED_KEY);
    if (link.kind !== "refused" || link.reason !== "version" || !store) return;
    if (store.getItem(RELOADED_KEY)) return;
    store.setItem(RELOADED_KEY, "1");
  } catch {
    // No session storage (a private window that refuses it): never reload, so never loop.
    return;
  }
  reload();
}

const sessionStore = () => {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
};

/**
 * The phone app comes from the hub: after the hub's own update the open page is the older one.
 * Once the hub is back on another version, the page reloads on a calm place (the service worker
 * takes the page from the network first, so it gets the new app); a hub that refuses the page's
 * vocabulary outright gets one reload too (`reloadForVersion`).
 */
export function NewAppReload() {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const connected = info.link.kind === "connected";
  useEffect(() => {
    if (hub.kind !== "hub") return;
    reloadForVersion(info.link, sessionStore(), () => location.reload());
  }, [hub.kind, info.link]);
  useEffect(() => {
    if (hub.kind !== "hub" || !connected || !info.version) return;
    pageVersion ??= info.version;
    if (info.version !== pageVersion && CALM.includes(nav.route.name)) location.reload();
  }, [hub.kind, connected, info.version, nav.route.name]);
  return null;
}
