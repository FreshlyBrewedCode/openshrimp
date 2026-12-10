import { useEffect, useState, type ReactNode } from "react";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { canvasMeasure } from "../render/measure.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import { createOverlay, fromHub } from "../sim/overlay.ts";
import { CardView, EmptyMark, PairView, Strip } from "../sim/Splash.tsx";
import {
  RISE_MS,
  codeRight,
  handover,
  handoverTalk,
  type Card,
  type PairScreen,
} from "../sim/splash.ts";
import { widget } from "./common.tsx";

/**
 * The device's own moments (#147) as the simulator draws them (`sim/Splash.tsx`): the title
 * card in its nine states, the pairing screens, the celebration and the hand-over, the strip
 * and the empty state. The same cases as the core's `shrimp-render --bin splash`, for
 * screenshots side by side. `?bare#/splash?state=<name>`: one screen at 480 × 480.
 */

const T0 = Date.parse("2026-12-04T18:00:00Z");
const HUB = "studio";
const ADDRESS =
  "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";

const api = widget(
  "calm",
  [
    ["Label", { text: "api" }],
    ["Headline", { text: "Fixing the login redirect" }],
  ],
  undefined,
  { kind: "agent", since: "2m 14s" },
);

interface Case {
  name: string;
  caption: string;
  draw: () => ReactNode;
}

const card = (c: Card) => () => <CardView card={c} />;
const pair = (s: PairScreen) => () => <PairView screen={s} />;

/** The hand-over at `at` ms after "Paired". */
function handing(at: number) {
  return () => {
    const h = handover(0);
    let o = fromHub(createOverlay(), handoverTalk(0, h.rises), h.rises, canvasMeasure);
    if (at >= h.sinks) o = fromHub(o, handoverTalk(0, h.sinks), h.sinks, canvasMeasure);
    return (
      <>
        <PairView screen={{ kind: "paired", hub: HUB }} />
        <Overlay overlay={o} now={at} />
      </>
    );
  };
}

function cases(): Case[] {
  const h = handover(0);
  return [
    { name: "1-boot", caption: "1 · Cold boot", draw: card({ kind: "boot" }) },
    { name: "2-wifi", caption: "2 · Joining Wi-Fi", draw: card({ kind: "wifi" }) },
    {
      name: "3-connecting",
      caption: "3 · Connecting to the hub",
      draw: card({ kind: "connecting", hub: HUB }),
    },
    { name: "4-connected", caption: "4 · Connected", draw: card({ kind: "connected" }) },
    { name: "5-not-set-up", caption: "5 · Not set up", draw: card({ kind: "not-set-up" }) },
    {
      name: "6-ready-to-pair",
      caption: "6 · Ready to pair",
      draw: card({ kind: "ready-to-pair" }),
    },
    {
      name: "7-hub-away",
      caption: "7 · Hub away",
      draw: card({ kind: "asleep", since: "14:32" }),
    },
    { name: "8-hub-too-old", caption: "8 · Hub too old", draw: card({ kind: "too-old" }) },
    {
      name: "9-low-battery",
      caption: "9 · Low battery at boot",
      draw: card({ kind: "low-battery" }),
    },
    {
      name: "pair-code",
      caption: "P2 · The code and the digits",
      draw: pair({ kind: "code", code: "481516", right: HUB, address: ADDRESS }),
    },
    {
      name: "pair-large",
      caption: "The code, larger",
      draw: pair({ kind: "large", address: ADDRESS }),
    },
    { name: "pair-checking", caption: "Checking", draw: pair({ kind: "checking", hub: HUB }) },
    { name: "pair-wrong-1", caption: "Wrong code · 2 s", draw: pair({ kind: "wrong", n: 1 }) },
    {
      name: "pair-code-2-of-3",
      caption: "The second try",
      draw: pair({ kind: "code", code: "730284", right: codeRight(HUB, 1), address: ADDRESS }),
    },
    { name: "pair-wrong-3", caption: "The third", draw: pair({ kind: "wrong", n: 3 }) },
    { name: "pair-paused", caption: "Paused", draw: pair({ kind: "paused" }) },
    {
      name: "pair-paired",
      caption: "The celebration · 3 s",
      draw: pair({ kind: "paired", hub: HUB }),
    },
    { name: "pair-here-i-am", caption: "Here I am. · 4 s", draw: handing(h.rises + RISE_MS) },
    { name: "pair-sinking", caption: "It sinks", draw: handing(h.sinks + RISE_MS / 2) },
    {
      name: "pair-cant-verify",
      caption: "Can't verify the hub",
      draw: pair({ kind: "cant-verify", hub: HUB }),
    },
    {
      name: "reconnecting",
      caption: "Reconnecting",
      draw: () => (
        <>
          <WidgetPane
            widget={api}
            now={T0}
            size={{ w: 240, h: 240 }}
            corners={46}
            surface="calm2"
          />
          <Strip hub={HUB} />
        </>
      ),
    },
    { name: "empty-0", caption: "Empty · step 0", draw: () => <EmptyMark step={0} /> },
    { name: "empty-100", caption: "Empty · step 100", draw: () => <EmptyMark step={100} /> },
  ];
}

function Screen({ c, scale }: { c: Case; scale: number }) {
  return (
    <DeviceFrame scale={scale} bezel={scale < 2}>
      {c.draw()}
    </DeviceFrame>
  );
}

export function Splash() {
  // The text is measured with the real font: lay out again once it has loaded.
  const [, setReady] = useState(false);
  useEffect(() => {
    void document.fonts.ready.then(() => setReady(true));
  }, []);
  const q = new URLSearchParams(location.search);
  const hq = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const state = hq.get("state") ?? q.get("state");
  const all = cases();
  const one = all.find((c) => c.name === state);
  if (q.has("bare") && one)
    return (
      <div className="splash-shot" style={{ width: 480, height: 480, background: "#000" }}>
        <Screen c={one} scale={2} />
      </div>
    );
  return (
    <div className="board">
      <h1>The splash, the pairing moment, the empty state</h1>
      <p className="desc">
        Design round 7 (#147) as the simulator draws it: compare with R7Splash, R7Pair, R7Empty and
        R7Build, and with the core's own render (shrimp-render --bin splash).
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 28 }}>
        {all.map((c) => (
          <figure key={c.name} style={{ margin: 0 }}>
            <Screen c={c} scale={1} />
            <figcaption style={{ marginTop: 18 }}>{c.caption}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}
