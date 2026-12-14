import {
  applyStep,
  scenarios,
  type LiveWidgets,
  type Scenario,
  type ScenarioStep,
} from "@openshrimp/schema";
import { useEffect, useMemo, useState } from "react";
import { STEPS } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { scenario } from "./common.tsx";

/**
 * Scenario viewer: the schema package's scenarios, their widgets at the five sizes, and the
 * timeline stepped through with `applyStep`. No scene policy: every widget on screen is shown
 * on its own, at every size.
 */
export function Scenarios() {
  const ids = Object.keys(scenarios);
  const [id, setId] = useState(
    () => new URLSearchParams(location.hash.split("?")[1]).get("id") ?? ids[0]!,
  );
  const s = useMemo(() => scenario(id), [id]);
  return (
    <div className="board scenarios" style={{ maxWidth: 1900 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="eyebrow">LAB · SCENARIOS</div>
        <h1>Scenario viewer</h1>
        <p>
          The scenarios in packages/schema/scenarios: step through the timeline; each widget on
          screen at the five sizes.
        </p>
      </div>
      <div className="scenario-tabs">
        {ids.map((x) => (
          <button key={x} className={x === id ? "on" : ""} onClick={() => setId(x)}>
            {scenario(x).title}
            <span>{x}</span>
          </button>
        ))}
      </div>
      <Player key={id} s={s} />
    </div>
  );
}

function liveAt(s: Scenario, index: number): LiveWidgets {
  let live: LiveWidgets = {};
  for (const step of s.timeline.slice(0, index + 1)) live = applyStep(live, step, s);
  return live;
}

function Player({ s }: { s: Scenario }) {
  // Scenario time: `base` ms after the start when the clock last (re)started at wall time `since`.
  const [base, setBase] = useState(0);
  const [since, setSince] = useState(() => Date.now());
  const [wall, setWall] = useState(() => Date.now());
  const [playing, setPlaying] = useState(false);
  const start = Date.parse(s.start);
  const t = playing ? base + (wall - since) : base;
  const index = Math.max(
    0,
    s.timeline.findLastIndex((step) => step.at <= t),
  );
  const now = start + t;

  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setWall(Date.now()), 250);
    return () => clearInterval(id);
  }, [playing]);

  const live = useMemo(() => liveAt(s, index), [s, index]);
  const jump = (at: number) => {
    setBase(at);
    setSince(Date.now());
    setWall(Date.now());
  };
  const toggle = () => {
    jump(t);
    setPlaying(!playing);
  };
  const go = (i: number) => jump(s.timeline[Math.min(s.timeline.length - 1, Math.max(0, i))]!.at);
  return (
    <div className="player">
      <div className="timeline">
        <div className="controls">
          <button onClick={() => go(index - 1)}>◀</button>
          <button onClick={toggle}>{playing ? "Pause" : "Play"}</button>
          <button onClick={() => go(index + 1)}>▶</button>
          <span className="clock">{new Date(now).toISOString().slice(11, 19)}Z</span>
        </div>
        <p className="desc">{s.description}</p>
        <ol>
          {s.timeline.map((step, i) => (
            <li key={i} className={i === index ? "on" : i < index ? "past" : ""}>
              <button onClick={() => go(i)}>
                <b>{(step.at / 1000).toFixed(step.at % 1000 ? 1 : 0)}s</b> {describe(step)}
                {step.note && <span> · {step.note}</span>}
              </button>
            </li>
          ))}
        </ol>
      </div>
      <div className="live">
        {Object.keys(live).length === 0 && <p className="desc">Nothing on screen.</p>}
        {Object.entries(live).map(([key, w]) => (
          <div key={key} className="live-widget">
            <div className="rl">{key}</div>
            <div className="sizes-row">
              {STEPS.map((st) => (
                <WidgetPane
                  key={st.name}
                  widget={w}
                  now={now}
                  size={{ w: 240, h: st.size }}
                  corners={st.name === "strip" ? 12 : 18}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function describe(t: ScenarioStep): string {
  switch (t.type) {
    case "add":
      return `add ${t.widget}${t.spec ? ` (${t.spec})` : ""}`;
    case "update":
      return `update ${t.widget}${t.spec ? ` → ${t.spec}` : ""}${t.set ? ` set ${Object.keys(t.set).join(", ")}` : ""}`;
    case "status":
      return `${t.widget} is ${t.status}`;
    case "dismiss":
      return `dismiss ${t.widget}`;
    case "put-away":
      return `put away ${t.widget}`;
    case "bring-back":
      return `bring back ${t.widget}`;
    case "shelf":
      return "open the shelf";
    case "button":
      return `button ${t.button}${t.press ? ` (${t.press})` : ""}`;
    case "input":
      return `${t.event} ${String(t.value)} on ${t.widget}.${t.element}`;
  }
}
