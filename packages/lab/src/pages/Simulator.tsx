import type { Scene } from "@openshrimp/os";
import { scenarios, STATUSES, type Scenario, type Status } from "@openshrimp/schema";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Device, LONG_PRESS_MS, type DeviceButton, type Press } from "../sim/Device.tsx";
import {
  advance,
  clockOf,
  endOf,
  put,
  remove,
  sceneNow,
  seek,
  send,
  setStatus,
  startPlayback,
  type Playback,
} from "../sim/playback.ts";
import { agentWidget, SANDBOX, statusOf } from "../sim/sandbox.ts";
import { follow, frameAt, layersAt, startMotion, type Motion } from "../sim/motion.ts";
import { FrameView, type WidgetInput } from "../sim/SceneView.tsx";
import { scenario } from "./common.tsx";
import { describe } from "./Scenarios.tsx";

/**
 * The OS simulator: the device at the panel's real pixels and at its physical size, a scene
 * source (a scenario played through `packages/os`, plus hand-made widgets), its three buttons
 * on screen and on the keyboard, and playback controls. The view only sees a scene and widget
 * specs (`SceneView`'s seam); the hub will be another source.
 *
 * `?capture` stops both clocks and hands them to a script, deterministically: with
 * `#/simulator?id=<scenario>&seek=<ms>&play=<ms>` the page seeks to `seek` (at rest), then plays
 * `play` ms in 10 ms steps, the scenario and animation clocks together, and stops; the frame is
 * then exactly the one `play` ms after `seek`. `window.__sim` steps by hand (playwright).
 * scripts/motion.sh renders the frame strips this way.
 */

const SPEEDS = [0.25, 0.5, 1, 2];
const KEYS: Record<string, DeviceButton> = {
  ArrowUp: "top",
  Enter: "middle",
  ArrowRight: "middle",
  ArrowDown: "bottom",
};
/** One millimetre in CSS px (CSS fixes 96 px per inch). */
const MM = 96 / 25.4;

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
}

function scenarioById(id: string): Scenario {
  return id === SANDBOX.id ? SANDBOX : scenario(id);
}

function initial(id: string, playing: boolean, at = 0): Sim {
  const pb = advance(startPlayback(scenarioById(id)), at);
  const motion = startMotion(sceneNow(pb), pb.widgets, 0);
  return { pb, t: at, anim: 0, playing, manual: [], motion };
}

/** After any change: the view follows the new scene and specs at the animation clock. */
function settle(s: Sim, reducedMotion: boolean): Sim {
  const motion = follow(s.motion, sceneNow(s.pb), s.pb.widgets, s.anim, reducedMotion);
  return motion === s.motion ? s : { ...s, motion };
}

function tick(s: Sim, dt: number): Sim {
  const anim = s.anim + dt;
  if (!s.playing) return { ...s, anim };
  const t = s.t + dt;
  return { ...s, anim, t, pb: advance(s.pb, t) };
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

export function Simulator() {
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
  const [pressed, setPressed] = useState<ReadonlySet<DeviceButton>>(new Set());

  /** Every change goes through here, so the view follows it. */
  const update = (f: (s: Sim) => Sim) => setSim((s) => settle(f(s), reducedMotion));
  const onButton = (button: DeviceButton, press: Press) =>
    update((s) => ({ ...s, pb: send(s.pb, { type: "button", button, press }) }));
  const onTouch = (w: WidgetInput) =>
    update((s) => {
      let pb = send(s.pb, { type: "input", ...w });
      // A hand-made ask is answered: the agent goes back to work (the hub's job later).
      const spec = pb.widgets[w.widget];
      if (s.manual.includes(w.widget) && spec && statusOf(spec) === "needs-you")
        pb = put(pb, w.widget, agentWidget(w.widget, "working", clockOf(pb)));
      return { ...s, pb };
    });
  const choose = (next: string) => {
    setId(next);
    update((s) => ({ ...initial(next, !capture), anim: s.anim, motion: s.motion }));
    history.replaceState(null, "", `${location.search}#/simulator?id=${next}`);
  };
  const seekTo = (t: number) => update((x) => ({ ...x, t, pb: seek(x.pb, t), manual: [] }));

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
      setSim((s) => settle(tick(s, dt), reducedMotion));
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [capture, speed, reducedMotion]);

  // Keyboard: arrow up / enter / arrow down are the buttons (hold for a long press); space
  // plays and pauses, r restarts. Held keys live in a ref: the listeners are renewed often.
  const held = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; fired: boolean }>());
  useEffect(() => {
    const keys = held.current;
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
      const b = KEYS[e.key];
      if (b) {
        e.preventDefault();
        if (e.repeat || keys.has(e.key)) return;
        const h = {
          fired: false,
          timer: setTimeout(() => {
            h.fired = true;
            onButton(b, "long");
          }, LONG_PRESS_MS),
        };
        keys.set(e.key, h);
        setPressed((p) => new Set(p).add(b));
      } else if (e.key === " ") {
        e.preventDefault();
        update((s) => ({ ...s, playing: !s.playing }));
      } else if (e.key === "r") update(restart);
    };
    const up = (e: KeyboardEvent) => {
      const b = KEYS[e.key];
      const h = keys.get(e.key);
      if (!b || !h) return;
      clearTimeout(h.timer);
      keys.delete(e.key);
      if (!h.fired) onButton(b, "short");
      setPressed((p) => {
        const n = new Set(p);
        n.delete(b);
        return n;
      });
    };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
    };
  });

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
      play: () => update((s) => ({ ...s, playing: true })),
      pause: () => update((s) => ({ ...s, playing: false })),
      press: (button: DeviceButton, press: Press = "short") => onButton(button, press),
    };
  });

  const scene = useMemo(() => sceneNow(sim.pb), [sim.pb]);
  const frame = frameAt(sim.motion.transition, sim.anim);
  const layers = layersAt(sim.motion, sim.anim, reducedMotion);
  const now = clockOf(sim.pb);
  const s = sim.pb.scenario;
  const end = Math.max(endOf(s) + 3000, sim.t);

  const screen = (unit: number) => (
    <Device unit={unit} pressed={pressed} onButton={onButton}>
      <FrameView frame={frame} layers={layers} now={now} scale={1} onInput={onTouch} />
    </Device>
  );

  if (new URLSearchParams(location.search).has("bare"))
    return <div className="sim-bare">{screen(2)}</div>;

  return (
    <div className="sim">
      <div className="sim-devices">
        <figure>
          {screen(2)}
          <figcaption>
            480 × 480: the panel's pixels. Buttons on the right edge, or ↑ Enter ↓ (hold for a long
            press).
          </figcaption>
        </figure>
        <figure>
          {screen((39 * MM) / 240)}
          <figcaption>
            Real size: the screen is 39 mm wide (CSS millimetres, true only if your monitor's DPI
            matches what the browser assumes).
          </figcaption>
        </figure>
      </div>
      <div className="sim-panel">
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
          <button onClick={() => update(restart)}>Restart</button>
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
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
        <Scrubber scenario={s} t={sim.t} end={end} onSeek={seekTo} />
        <ol className="sim-steps">
          {s.timeline.map((step, i) => (
            <li key={i} className={i < sim.pb.next ? "past" : ""}>
              <button
                onClick={() =>
                  setSim((x) => ({ ...x, t: step.at, pb: seek(x.pb, step.at), manual: [] }))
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
        <SceneInfo scene={scene} />
        <Poke sim={sim} update={update} />
      </div>
    </div>
  );
}

const REDUCED = "(prefers-reduced-motion: reduce)";

function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = matchMedia(REDUCED);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => matchMedia(REDUCED).matches,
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

function SceneInfo({ scene }: { scene: Scene }) {
  return (
    <div className="scene-info">
      <div className="rl">
        Scene{" "}
        <span>
          · {scene.layout}
          {scene.direction ? `, ${scene.direction}` : ""}
        </span>
      </div>
      {scene.panes.length === 0 && <div>Nothing on screen.</div>}
      {scene.panes.map((p) => (
        <div key={p.widget}>
          {p.open ? "▸ " : ""}
          {p.widget}{" "}
          <span>
            · {p.size} {p.length} · {p.surface}
          </span>
        </div>
      ))}
      {scene.peek && (
        <div>
          peek {scene.peek.widget}{" "}
          <span>
            · from the {scene.peek.edge} · {scene.peek.surface}
          </span>
        </div>
      )}
      {scene.overflow && <div>+{scene.overflow} waiting off screen</div>}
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
