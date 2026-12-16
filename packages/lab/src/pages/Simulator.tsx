import { scenarios, STATUSES, type Scenario, type Status } from "@openshrimp/schema";
import { useEffect, useMemo, useState } from "react";
import { type DeviceButton, type Press } from "../sim/Device.tsx";
import {
  advance,
  clearAll,
  clockOf,
  endOf,
  put,
  remove,
  point,
  sceneNow,
  seek,
  send,
  setStatus,
  sentSpecs,
  specsNow,
  startPlayback,
  touchGrid,
  type Playback,
} from "../sim/playback.ts";
import { ANSWERED_MS } from "@openshrimp/os";
import { clearOf } from "../sim/clear.ts";
import { agentWidget, SANDBOX, settledAsk, statusOf } from "../sim/sandbox.ts";
import { ease, frameOf } from "../sim/frame.ts";
import { HUB_OPENS, leftHold, lookedAt, putAwayOf } from "../sim/hold.ts";
import { HoldMark, usePutAwayHold } from "../sim/HoldMark.tsx";
import { dotsAt } from "../sim/dots.ts";
import { follow, frameAt, layersAt, startMotion, type Motion } from "../sim/motion.ts";
import {
  ContentMotionPicker,
  Screens,
  SceneInfo,
  SourceSwitch,
  TouchHelp,
  ClearRow,
  useContentMotion,
  useReducedMotion,
  type Source,
} from "../sim/parts.tsx";
import type { WidgetInput } from "../sim/SceneView.tsx";
import { useButtonKeys } from "../sim/useButtonKeys.ts";
import { LIVE_MS, sceneAction, type Touch } from "../sim/touch.ts";
import { canvasMeasure } from "../render/measure.ts";
import { servedByHub } from "../device/served.ts";
import { HubSimulator } from "./HubSimulator.tsx";
import { scenario } from "./common.tsx";
import { EmptyMark } from "../sim/Splash.tsx";
import { emptyStep } from "../sim/splash.ts";
import { describe } from "./Scenarios.tsx";

/**
 * The OS simulator: the device at the panel's real pixels and at its physical size, a scene
 * source (a scenario played through `packages/os`, plus hand-made widgets), its three buttons
 * on screen and on the keyboard, and playback controls. The view only sees a scene and widget
 * specs (`SceneView`'s seam); the live hub is the other source (`HubSimulator.tsx`), switched
 * with the Scenario / Sandbox / Hub buttons.
 *
 * `?capture` stops both clocks and hands them to a script, deterministically: with
 * `#/simulator?id=<scenario>&seek=<ms>&play=<ms>` the page seeks to `seek` (at rest), then plays
 * `play` ms in 10 ms steps, the scenario and animation clocks together, and stops; the frame is
 * then exactly the one `play` ms after `seek`. `window.__sim` steps by hand (playwright).
 * scripts/motion.sh renders the frame strips this way.
 *
 * Paused, both clocks stand still: `,` and `.` (or the buttons) step one frame (1/30 s, the
 * device's rate) back and forward, also through a transition a button press started.
 */

const SPEEDS = [0.1, 0.25, 0.5, 1, 2];
/** One frame of the device (30 per second), the unit of stepping. */
const FRAME_MS = 1000 / 30;
/** Frames kept for stepping back without a replay (10 s at 30 per second). */
const TRAIL = 300;

interface Sim {
  pb: Playback;
  /** Scenario time (ms after its start); runs while playing. */
  t: number;
  /** Animation clock (ms); always runs, so transitions finish while playback is paused. */
  anim: number;
  playing: boolean;
  /** Widgets added by hand: their answers and status changes are made up here, like a hub. */
  manual: string[];
  /** What the view remembers to animate (`sim/motion.ts`), moved on with every change. */
  motion: Motion;
  /** Earlier frames (about 1/30 s apart, newest last), so a step back shows what was drawn. */
  trail: Omit<Sim, "trail">[];
}

function scenarioById(id: string): Scenario {
  return id === SANDBOX.id ? SANDBOX : scenario(id);
}

function initial(id: string, playing: boolean, at = 0): Sim {
  const pb = advance(startPlayback(scenarioById(id)), at);
  const motion = startMotion(sceneNow(pb), specsNow(pb), 0);
  return { pb, t: at, anim: 0, playing, manual: [], motion, trail: [] };
}

/** After any change: the view follows the new scene and specs at the animation clock. */
function settle(s: Sim, reducedMotion: boolean): Sim {
  const motion = follow(s.motion, sceneNow(s.pb), specsNow(s.pb), s.anim, reducedMotion);
  return motion === s.motion ? s : { ...s, motion };
}

/** Both clocks forward; while paused only the animation clock (capture scripts). */
function tick(s: Sim, dt: number): Sim {
  const anim = s.anim + dt;
  if (!s.playing) return { ...s, anim };
  const t = s.t + dt;
  return { ...s, anim, t, pb: backToWork(advance(s.pb, t), s.manual) };
}

/**
 * A hand-made ask that was answered settles as the hub settles an agent's (#94): once its
 * answer has shown confirmed for `ANSWERED_MS` (the "got it"), it is a calm notice with the
 * check and the chosen option (`settledAsk`), which a long left marks seen.
 */
function backToWork(pb: Playback, manual: string[]): Playback {
  for (const id of manual) {
    const w = pb.state.widgets.find((x) => x.id === id);
    const spec = pb.widgets[id];
    if (w?.answered && spec && w.status === "needs-you" && pb.t >= w.answered.at + ANSWERED_MS)
      pb = put(pb, id, settledAsk(spec, String(w.answered.value)), true);
  }
  return pb;
}

/** Playing: both clocks forward, remembering a frame every 1/30 s. Paused: nothing moves. */
function run(s: Sim, dt: number): Sim {
  if (!s.playing) return s;
  const last = s.trail.at(-1);
  const trail =
    !last || s.anim - last.anim >= FRAME_MS - 0.5
      ? [...s.trail.slice(1 - TRAIL), snap(s)]
      : s.trail;
  return { ...tick(s, dt), trail };
}

function snap(s: Sim): Omit<Sim, "trail"> {
  const { trail, ...rest } = s;
  void trail;
  return rest;
}

/** One frame forward, both clocks, and stay paused. */
function stepForward(s: Sim, reducedMotion: boolean): Sim {
  const next = settle(tick({ ...s, playing: true }, FRAME_MS), reducedMotion);
  return { ...next, playing: false, trail: [...s.trail.slice(1 - TRAIL), snap(s)] };
}

/**
 * One frame back: the frame drawn before, or (past the remembered ones) the scenario replayed
 * to 1/30 s earlier. A replay drops what was done by hand, as seeking does.
 */
function stepBack(s: Sim, reducedMotion: boolean): Sim {
  const prev = s.trail.at(-1);
  if (prev) return { ...prev, playing: false, trail: s.trail.slice(0, -1) };
  const t = Math.max(0, s.t - FRAME_MS);
  const from = Math.max(0, t - 3000);
  return { ...captured(s.pb.scenario.id, from, t - from, reducedMotion), playing: false };
}

/** Restart the scenario, keeping the animation clock (so the view animates to the start). */
function restart(s: Sim): Sim {
  return { ...initial(s.pb.scenario.id, s.playing), anim: s.anim, motion: s.motion };
}

/** Capture steps (ms): small enough that a transition starts within one step of its scene. */
const CAPTURE_STEP = 10;

/** Capture mode's frame: seek to `seek` at rest, then play `play` ms in small steps. */
function captured(id: string, seekMs: number, playMs: number, reducedMotion: boolean): Sim {
  let s = initial(id, true, seekMs);
  for (let left = playMs; left > 0; left -= CAPTURE_STEP)
    s = settle(tick(s, Math.min(CAPTURE_STEP, left)), reducedMotion);
  return s;
}

const params = () => new URLSearchParams(location.hash.split("?")[1] ?? "");

/**
 * The simulator page: the live hub (the default when a hub served this page, or `?hub=` /
 * `#/simulator?source=hub` says so) or a local scenario.
 */
export function Simulator() {
  const [hub, setHub] = useState(startsOnHub);
  useEffect(() => {
    const on = () => setHub(startsOnHub());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const go = (source: Source) => {
    const hash =
      source === "hub"
        ? "source=hub"
        : `id=${source === "sandbox" ? SANDBOX.id : "split-in-motion"}`;
    history.replaceState(null, "", `${location.search}#/simulator?${hash}`);
    setHub(source === "hub");
  };
  return hub ? <HubSimulator onSource={go} /> : <LocalSimulator onSource={go} />;
}

/** Hub mode is the landing view when a hub served the page; a scenario's `id` asks for local. */
function startsOnHub(): boolean {
  const q = params();
  if (q.get("source")) return q.get("source") === "hub";
  if (q.has("id") || new URLSearchParams(location.search).has("capture")) return false;
  return servedByHub() || new URLSearchParams(location.search).has("hub");
}

function LocalSimulator({ onSource }: { onSource: (source: Source) => void }) {
  const capture = new URLSearchParams(location.search).has("capture");
  const ids = [...Object.keys(scenarios), SANDBOX.id];
  const systemReduced = useReducedMotion();
  const [reduceOverride, setReduceOverride] = useState<boolean | null>(null);
  const reducedMotion = reduceOverride ?? systemReduced;
  const [id, setId] = useState(() => params().get("id") ?? "split-in-motion");
  const [sim, setSim] = useState<Sim>(() =>
    capture
      ? captured(id, Number(params().get("seek") ?? 0), Number(params().get("play") ?? 0), false)
      : initial(id, true),
  );
  const [speed, setSpeed] = useState(1);
  const [contentMotion, setContentMotion] = useContentMotion();

  /** Every change goes through here, so the view follows it. */
  const update = (f: (s: Sim) => Sim) => setSim((s) => settle(f(s), reducedMotion));
  // What the last gesture or hold did, under the device.
  const [touchNote, setTouchNote] = useState("");
  // The hold of left on the widget you look at (round 9, #251, #252): as it goes down, what it
  // would put away (the scene at rest, the widgets as sent, the OS's statuses) and whether it is
  // the ladder; on the release after 0.8 s the OS puts it away (the hub's `dismiss`), if it would
  // still go the same way; at the ladder's second step (or at 0.8 s where nothing is looked at)
  // the shelf opens while held.
  // A grid with an item opened here (#244) puts nothing away (`Hub::put_away`).
  const putAwayNow = (s: Sim, id: string) =>
    s.pb.grid.open === id
      ? null
      : putAwayOf(
          sentSpecs(s.pb)[id],
          HUB_OPENS,
          s.pb.state.widgets.find((w) => w.id === id)?.status,
        );
  const holds = usePutAwayHold(
    () => {
      const frame = frameOf(sceneNow(sim.pb));
      const id = lookedAt(frame);
      const how = id ? putAwayNow(sim, id) : null;
      const kind = leftHold(frame, how, HUB_OPENS);
      return id && how ? { widget: id, how, kind } : { kind };
    },
    () => {
      setTouchNote("left held: the shelf opens");
      update((s) => ({ ...s, pb: send(s.pb, { type: "shelf" }) }));
    },
  );
  const onButton = (button: DeviceButton, press: Press) => {
    const h = button === "top" && press === "long" ? holds.take() : null;
    if (h?.widget && h.how)
      return update((s) =>
        putAwayNow(s, h.widget!) === h.how ? { ...s, pb: remove(s.pb, h.widget!) } : s,
      );
    update((s) => ({ ...s, pb: send(s.pb, { type: "button", button, press }) }));
  };
  const onTouch = (w: WidgetInput) =>
    // A hand-made ask goes back to work a moment later (`backToWork`).
    update((s) => ({ ...s, pb: send(s.pb, { type: "input", ...w }) }));
  // Touch (#145): the device's rule set on what is drawn now; the OS here is the local one.
  const onGesture = (t: Touch) => {
    if (t.kind === "down" || t.kind === "cancel") return;
    const what = t.kind === "tap" ? "tap" : `flick ${t.dir}`;
    const tr = sim.motion.transition;
    const live = sim.anim >= tr.start + tr.ms + LIVE_MS;
    // Touch sees the widgets as sent (a grid, never its opened item: `grid.ts`).
    const specs = sentSpecs(sim.pb);
    const status = (id: string) => sim.pb.state.widgets.find((w) => w.id === id)?.status;
    const frameNow = frameAt(tr, sim.anim);
    const grid = touchGrid(sim.pb);
    const a = sceneAction(t, frameNow, specs, live, clockOf(sim.pb), canvasMeasure, status, grid);
    switch (a.kind) {
      case "none":
        return setTouchNote(`${what}: nothing`);
      case "tap":
        setTouchNote(`${what}: ${a.widget} (tap)`);
        return update((s) => ({ ...s, pb: send(s.pb, { type: "tap", widget: a.widget }) }));
      case "answer":
        setTouchNote(`${what}: answers ${a.widget} with ${a.value}`);
        return onTouch({ widget: a.widget, element: a.element, event: "choose", value: a.value });
      case "step":
        setTouchNote(`${what}: ${a.button === "bottom" ? "next (right)" : "previous (left)"}`);
        return onButton(a.button, "short");
      case "dismiss":
        setTouchNote(`${what}: puts ${a.widget} away`);
        return update((s) => ({ ...s, pb: remove(s.pb, a.widget) }));
      case "tiles":
        return setTouchNote(`${what} from the top edge: the tiles (on the device)`);
      case "point":
        setTouchNote(`${what}: points at item ${a.index + 1} of the grid`);
        return update((s) => ({ ...s, pb: point(s.pb, a.index) }));
      case "open":
        setTouchNote(`${what}: ${grid?.open ? "back to the grid" : "opens the pointed item"}`);
        return onButton("middle", "short");
      case "shelf":
        setTouchNote(`${what} from the left edge: the shelf opens`);
        return update((s) => ({ ...s, pb: send(s.pb, { type: "shelf" }) }));
      case "bring":
        setTouchNote(`${what}: brings the pointed widget back`);
        return onButton("middle", "short");
    }
  };
  const choose = (next: string) => {
    setId(next);
    update((s) => ({ ...initial(next, !capture), anim: s.anim, motion: s.motion }));
    history.replaceState(null, "", `${location.search}#/simulator?id=${next}`);
  };
  const seekTo = (t: number) =>
    update((x) => ({ ...x, t, pb: seek(x.pb, t), manual: [], trail: [] }));
  const stepFrame = (dir: 1 | -1) =>
    setSim((s) => (dir > 0 ? stepForward(s, reducedMotion) : stepBack(s, reducedMotion)));

  // Another scenario through the address (a link, the back button).
  useEffect(() => {
    const on = () => {
      const next = params().get("id");
      if (next && next !== id) choose(next);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  });

  // The clocks: real time × speed, on animation frames.
  useEffect(() => {
    if (capture) return;
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(nowMs) {
      const dt = Math.min(250, nowMs - last) * speed;
      last = nowMs;
      setSim((s) => settle(run(s, dt), reducedMotion));
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [capture, speed, reducedMotion]);

  // Keyboard: ↑ Enter ↓ are the buttons; space plays and pauses, r restarts, `,` and `.` step
  // one frame back and forward (pausing first).
  const pressed = useButtonKeys(
    onButton,
    (e) => {
      if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
      if (e.key === " ") {
        e.preventDefault();
        update((s) => ({ ...s, playing: !s.playing }));
      } else if (e.key === "r") update(restart);
      else if (e.key === "," || e.key === ".") {
        e.preventDefault();
        stepFrame(e.key === "," ? -1 : 1);
      }
    },
    undefined,
    holds.onUp,
    holds.holdOf,
  );

  // Capture mode: stepping by hand from a script (playwright).
  useEffect(() => {
    if (!capture) return;
    (window as unknown as { __sim: unknown }).__sim = {
      /** Run both clocks forward (the scenario clock only while playing). */
      advance: (ms: number) => {
        for (let left = ms; left > 0; left -= CAPTURE_STEP)
          update((s) => tick(s, Math.min(CAPTURE_STEP, left)));
      },
      /** Scenario time to `ms` (from the start). */
      seek: seekTo,
      /** `n` frames (1/30 s) forward, or back when negative; pauses. */
      step: (n: number) => {
        for (let i = 0; i < Math.abs(n); i++) stepFrame(n > 0 ? 1 : -1);
      },
      play: () => update((s) => ({ ...s, playing: true })),
      pause: () => update((s) => ({ ...s, playing: false })),
      press: (button: DeviceButton, press: Press = "short") => onButton(button, press),
      /** Add a hand-made agent in `status` (as Poke does). */
      add: (status: Status = "working") =>
        update((s) => {
          let n = 1;
          while (s.pb.widgets[`agent-${n}`]) n++;
          const name = `agent-${n}`;
          return {
            ...s,
            manual: [...s.manual, name],
            pb: put(s.pb, name, agentWidget(name, status, clockOf(s.pb))),
          };
        }),
    };
  });

  const scene = useMemo(() => sceneNow(sim.pb), [sim.pb]);
  const frame = frameAt(sim.motion.transition, sim.anim);
  const layers = layersAt(sim.motion, sim.anim, reducedMotion, contentMotion !== "snap");
  const now = clockOf(sim.pb);
  const s = sim.pb.scenario;
  const end = Math.max(endOf(s) + 3000, sim.t);

  const bare = new URLSearchParams(location.search).has("bare");
  const screens = (
    <Screens
      frame={frame}
      dots={dotsAt(sim.motion.dots, frame, sim.anim)}
      layers={layers}
      now={now}
      pressed={pressed}
      onButton={onButton}
      onButtonUp={holds.onUp}
      holdOf={holds.holdOf}
      onTouch={onTouch}
      onGesture={onGesture}
      contentMotion={contentMotion}
      bare={bare}
      hold={<HoldMark hold={holds.hold} frame={frame} widgets={sentSpecs(sim.pb)} now={now} />}
      under={
        // The empty state (#147): with no widget at all, the small shrimp, its step from the
        // scenario's clock.
        frame.panes.length === 0 ? <EmptyMark step={emptyStep(sim.anim)} /> : undefined
      }
    />
  );
  if (bare) return <div className="sim-bare">{screens}</div>;
  const tr = sim.motion.transition;
  const progress = tr.ms > 0 && sim.anim < tr.start + tr.ms ? (sim.anim - tr.start) / tr.ms : null;
  const fading = [...layers.values()].find((l) => l.previous);

  return (
    <div className="sim">
      {screens}
      <div className="sim-panel">
        <SourceSwitch
          value={id === SANDBOX.id ? "sandbox" : "scenario"}
          onChange={(v) =>
            v === "hub" ? onSource(v) : choose(v === "sandbox" ? SANDBOX.id : "split-in-motion")
          }
        />
        <label className="sim-row">
          <span>Scenario</span>
          <select value={id} onChange={(e) => choose(e.target.value)}>
            {ids.map((x) => (
              <option key={x} value={x}>
                {scenarioById(x).title}
              </option>
            ))}
          </select>
        </label>
        {s.description && <p className="desc">{s.description}</p>}
        <div className="controls">
          <button onClick={() => update((x) => ({ ...x, playing: !x.playing }))}>
            {sim.playing ? "Pause" : "Play"}
          </button>
          <button
            onClick={() => stepFrame(-1)}
            title="One frame back (,)"
            aria-label="One frame back"
          >
            ◀ Frame
          </button>
          <button
            onClick={() => stepFrame(1)}
            title="One frame forward (.)"
            aria-label="One frame forward"
          >
            Frame ▶
          </button>
          <button onClick={() => update(restart)}>Restart</button>
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Speed"
          >
            {SPEEDS.map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
          <span className="clock">
            {(sim.t / 1000).toFixed(1)} s · {new Date(now).toISOString().slice(11, 19)}Z
          </span>
        </div>
        <output className="sim-readout" aria-label="Frame">
          <span>{Math.round(sim.t)} ms</span>
          {progress !== null && (
            <span>
              transition {progress.toFixed(3)} <i>eased {ease(progress).toFixed(3)}</i>
            </span>
          )}
          {fading && <span>content {fading.mix.toFixed(3)}</span>}
          {!sim.playing && <span className="hint">paused · , and . step one frame</span>}
        </output>
        <Scrubber scenario={s} t={sim.t} end={end} onSeek={seekTo} />
        <ol className="sim-steps">
          {s.timeline.map((step, i) => (
            <li key={i} className={i < sim.pb.next ? "past" : ""}>
              <button
                onClick={() =>
                  setSim((x) => ({
                    ...x,
                    t: step.at,
                    pb: seek(x.pb, step.at),
                    manual: [],
                    trail: [],
                  }))
                }
              >
                <b>{(step.at / 1000).toFixed(step.at % 1000 ? 1 : 0)}s</b> {describe(step)}
                {step.note && <span> · {step.note}</span>}
              </button>
            </li>
          ))}
        </ol>
        <label className="sim-row">
          <input
            type="checkbox"
            checked={reducedMotion}
            onChange={(e) => setReduceOverride(e.target.checked)}
          />
          <span>Reduce motion{reduceOverride === null ? " (from the system)" : ""}</span>
        </label>
        <TouchHelp note={touchNote} />
        <SceneInfo scene={scene} />
        <Poke sim={sim} update={update} />
        <ContentMotionPicker value={contentMotion} onChange={setContentMotion} />
      </div>
    </div>
  );
}

function Scrubber({
  scenario: s,
  t,
  end,
  onSeek,
}: {
  scenario: Scenario;
  t: number;
  end: number;
  onSeek: (t: number) => void;
}) {
  return (
    <div className="scrubber">
      <div className="ticks">
        {s.timeline.map((step, i) => (
          <i
            key={i}
            style={{ left: `${(step.at / end) * 100}%` }}
            title={`${(step.at / 1000).toFixed(1)}s ${describe(step)}${step.note ? ` · ${step.note}` : ""}`}
          />
        ))}
      </div>
      <input
        type="range"
        min={0}
        max={end}
        step={100}
        value={Math.min(t, end)}
        onChange={(e) => onSeek(Number(e.target.value))}
        aria-label="Scenario time"
      />
    </div>
  );
}

/** Add an agent by hand, change a widget's status, dismiss one. */
function Poke({ sim, update }: { sim: Sim; update: (f: (s: Sim) => Sim) => void }) {
  const [status, setStatusChoice] = useState<Status>("working");
  const ids = Object.keys(sim.pb.widgets);
  const add = () =>
    update((s) => {
      let n = 1;
      while (s.pb.widgets[`agent-${n}`]) n++;
      const name = `agent-${n}`;
      return {
        ...s,
        manual: [...s.manual, name],
        pb: put(s.pb, name, agentWidget(name, status, clockOf(s.pb))),
      };
    });
  const change = (wid: string, next: Status) =>
    update((s) => ({
      ...s,
      pb: s.manual.includes(wid)
        ? put(s.pb, wid, agentWidget(wid, next, clockOf(s.pb)))
        : setStatus(s.pb, wid, next),
    }));
  return (
    <div className="poke">
      <div className="rl">Poke</div>
      <div className="controls">
        <button onClick={add}>Add an agent</button>
        <StatusSelect value={status} onChange={setStatusChoice} />
      </div>
      <ClearRow
        tile={clearOf(sceneNow(sim.pb))}
        onClear={() => update((s) => ({ ...s, pb: clearAll(s.pb) }))}
      />
      {ids.map((wid) => (
        <div key={wid} className="controls">
          <span className="poke-id">{wid}</span>
          <StatusSelect value={statusOf(sim.pb.widgets[wid]!)} onChange={(v) => change(wid, v)} />
          <button onClick={() => update((s) => ({ ...s, pb: remove(s.pb, wid) }))}>Dismiss</button>
        </div>
      ))}
    </div>
  );
}

function StatusSelect({ value, onChange }: { value: Status; onChange: (s: Status) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as Status)}>
      {STATUSES.map((v) => (
        <option key={v} value={v}>
          {v}
        </option>
      ))}
    </select>
  );
}
