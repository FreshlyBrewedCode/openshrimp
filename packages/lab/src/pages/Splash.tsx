import { useEffect, useState, type ReactNode } from "react";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { canvasMeasure } from "../render/measure.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import { createOverlay, fromHub } from "../sim/overlay.ts";
import { CardView, EmptyMark, PairView, Strip, UpdateCardView } from "../sim/Splash.tsx";
import {
  RISE_MS,
  codeRight,
  handover,
  handoverTalk,
  type Card,
  type Choice,
  type PairScreen,
  type Progress,
  type Under,
  type UpdateCard,
} from "../sim/splash.ts";
import { widget } from "./common.tsx";
import { stripWords, told as toldOf, type Ended } from "../device/after.ts";
import {
  goBackDefine,
  olderDetail,
  olderOf,
  olderVersions,
  olderWord,
  refusedOlder,
  type OlderView,
} from "../device/lifeline.ts";
import { renderable } from "../device/renderable.ts";
import type { LifelineImage } from "@openshrimp/protocol";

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
const update = (c: UpdateCard) => () => <UpdateCardView card={c} />;
/** Round 10's sample update: 0.2.0 → 0.3.0 (`shrimp-render --bin splash`'s). */
const ask = (fill: [Choice, number] | null, chosen: Choice | null, covers = "this shrimp") =>
  update({ kind: "question", ask: { version: "0.3.0", covers, fill, chosen } });
const progress = (percent: number, under: Under, from = "0.2.0", to = "0.3.0"): Progress => ({
  percent,
  from,
  to,
  under,
});
const plugged: Under = { kind: "plugged" };
const pair = (s: PairScreen) => () => <PairView screen={s} />;
/** "Went back" or "Stopped" from the round's table (`device/after.ts`, the core's). */
const told = (ended: Ended, reason: string, tried: string, still: string) =>
  update({ kind: "told", told: toldOf(ended, reason, tried, still)! });

/** The scene with the "Updated" strip over its bottom edge (#266): the device's own widget, its
 * icon with a check, as the board raises it (`after::strip_widget`). */
function updatedStrip(back: boolean | null, version: string) {
  const words = stripWords(back, version, (s) => canvasMeasure(s, 15, 600, 0));
  const strip = widget("calm", [["Label", { text: words }]], undefined, {
    kind: "device",
    mark: "check",
  });
  return () => (
    <>
      <WidgetPane widget={api} now={T0} size={{ w: 240, h: 240 }} corners={46} surface="calm2" />
      <div style={{ position: "absolute", left: 0, bottom: 0 }} data-strip="updated">
        <WidgetPane
          widget={strip}
          now={T0}
          size={{ w: 240, h: 34 }}
          corners={{ tl: 0, tr: 0, br: 46, bl: 46 }}
          surface="black"
          step="strip"
        />
      </div>
    </>
  );
}

/** "Older hub" (#267) for a hub at `v` (this shrimp speaks 5), as `shrimp-render --bin splash`
 * makes it. */
const HUB_IMAGE: LifelineImage = {
  board: "c6-amoled-2.16",
  version: "0.2.0",
  order: 4,
  image: "01".repeat(32),
};
const olderView = (v: number, firmware: LifelineImage[], release: string | null, floor = 0) =>
  olderOf({ t: "lifeline", v, oldest: v - 1, hub: "0.2.0", firmware }, 5, {
    board: "c6-amoled-2.16",
    image: "5c".repeat(32),
    release,
    floor,
  });
const olderCard = (o: OlderView) =>
  update({
    kind: "older",
    older: {
      word: olderWord(o),
      line: olderDetail(o),
      versions: olderVersions(o),
      pill: o.back !== null,
    },
  });
/** "Downgrade to 0.2.0?", the ask in place of the card (`control::go_back_widget`). */
function goBack() {
  const d = goBackDefine(olderView(3, [HUB_IMAGE], "0.3.0"))!;
  return () => (
    <WidgetPane widget={renderable(d)} now={T0} size={{ w: 240, h: 240 }} corners={46} />
  );
}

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
    {
      name: "4-connected-after-update",
      caption: "Connected, after an update",
      draw: card({ kind: "connected", version: "0.3.0" }),
    },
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
    // Design round 10 (#265): the question, "Plug me in", the shrimp that fills, "Checking",
    // "Restarting".
    { name: "u1-question", caption: "U1 · Update?", draw: ask(null, null) },
    {
      name: "u1-question-plugged",
      caption: "Below 50 %, on the battery",
      draw: ask(null, null, "starts once plugged in"),
    },
    { name: "u1-question-hold-update", caption: "Holding Update", draw: ask(["update", 40], null) },
    { name: "u1-question-hold-later", caption: "Holding Later", draw: ask(["later", 70], null) },
    { name: "u1-question-got-update", caption: "Update · got it", draw: ask(null, "update") },
    { name: "u1-question-got-later", caption: "Later · got it", draw: ask(null, "later") },
    {
      name: "u1-question-pre-release",
      caption: "A pre-release",
      draw: update({
        kind: "question",
        ask: { version: "0.4.0-pre.12", covers: "this shrimp", fill: null, chosen: null },
      }),
    },
    {
      name: "u2-plug-me-in",
      caption: "U2 · Plug me in",
      draw: update({ kind: "plug-in", to: "0.3.0", percent: 34 }),
    },
    {
      name: "u3-progress-0",
      caption: "U3 · 0 %",
      draw: update({ kind: "updating", progress: progress(0, plugged) }),
    },
    {
      name: "u3-progress-42",
      caption: "42 %",
      draw: update({ kind: "updating", progress: progress(42, plugged) }),
    },
    {
      name: "u3-progress-87",
      caption: "87 %",
      draw: update({ kind: "updating", progress: progress(87, plugged) }),
    },
    {
      name: "u3-progress-battery",
      caption: "On the battery",
      draw: update({ kind: "updating", progress: progress(42, { kind: "battery" }) }),
    },
    {
      name: "u3-progress-paused",
      caption: "A press: buttons pause",
      draw: update({ kind: "updating", progress: progress(42, { kind: "paused" }) }),
    },
    {
      name: "u3-progress-waiting",
      caption: "The hub away",
      draw: update({ kind: "updating", progress: progress(42, { kind: "waiting", hub: HUB }) }),
    },
    {
      name: "u3-progress-cable-image",
      caption: "From a cable image",
      draw: update({ kind: "updating", progress: progress(3, plugged, "5c25cc2") }),
    },
    {
      name: "u3-progress-pre-release",
      caption: "Pre-releases",
      draw: update({
        kind: "updating",
        progress: progress(56, plugged, "0.4.0-pre.12", "0.4.0-pre.13"),
      }),
    },
    {
      name: "u4-checking",
      caption: "U4 · Checking",
      draw: update({ kind: "checking", progress: progress(100, plugged) }),
    },
    {
      name: "u5-restarting",
      caption: "U5 · Restarting",
      draw: update({ kind: "restarting", from: "0.2.0", to: "0.3.0" }),
    },
    // Design round 10 (#266): after the restart.
    { name: "u6-updated-strip", caption: "U6 · Updated", draw: updatedStrip(false, "0.3.0") },
    {
      name: "u6-updated-strip-pre-release",
      caption: "Updated, a pre-release",
      draw: updatedStrip(false, "0.4.0-pre.13"),
    },
    {
      name: "u7-went-back-lost-the-hub",
      caption: "U7 · Went back",
      draw: told("rolled-back", "timeout", "0.3.0", "0.2.0"),
    },
    {
      name: "u7-went-back-did-not-start",
      caption: "Went back: did not start",
      draw: told("rolled-back", "reset", "0.3.0", "0.2.0"),
    },
    {
      name: "u7-went-back-long-version",
      caption: "A long version",
      draw: told("rolled-back", "timeout", "0.4.0-pre.1234", "0.4.0-pre.1233"),
    },
    {
      name: "u8-stopped-damaged",
      caption: "U8 · Stopped",
      draw: told("failed", "hash", "0.3.0", "0.2.0"),
    },
    {
      name: "u8-stopped-signature",
      caption: "Stopped: no signature",
      draw: told("refused", "signature", "0.3.0", "0.2.0"),
    },
    {
      name: "u8-stopped-hub-away",
      caption: "Stopped: the hub went away",
      draw: told("failed", "idle", "0.3.0", "5c25cc2"),
    },
    {
      name: "cc-hub-older",
      caption: "H1 · Older hub, the pill",
      draw: olderCard(olderView(3, [HUB_IMAGE], "0.3.0")),
    },
    {
      name: "cc-hub-older-go-back",
      caption: "Downgrade to 0.2.0?",
      draw: goBack(),
    },
    {
      name: "cc-hub-older-cable-image",
      caption: "Older hub, a cable image",
      draw: olderCard(olderView(3, [HUB_IMAGE], null)),
    },
    {
      name: "cc-hub-older-below-floor",
      caption: "Below the floor",
      draw: olderCard(olderView(3, [HUB_IMAGE], "0.3.0", 5)),
    },
    {
      name: "cc-shrimp-older",
      caption: "Older shrimp",
      draw: olderCard(olderView(9, [], "0.1.0")),
    },
    {
      name: "cc-hub-older-refused",
      caption: "The hub turned it down",
      draw: olderCard(refusedOlder(olderView(3, [], "0.3.0"), "Hub's key not trusted")),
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
        Design rounds 7 (#147) and 10 (#265) as the simulator draws them: compare with R7Splash,
        R7Pair, R7Empty, R7Build, R10Question, R10Progress and R10Build, and with the core's own
        render (shrimp-render --bin splash).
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
