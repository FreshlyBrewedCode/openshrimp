import type { Talk as TalkState } from "@openshrimp/protocol";
import { useEffect, useState } from "react";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { canvasMeasure } from "../render/measure.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import {
  createOverlay,
  fit,
  fromHub,
  hear,
  LINK_LOST,
  messageMs,
  RISE_MS,
} from "../sim/overlay.ts";
import { widget } from "./common.tsx";

/**
 * The shrimp overlay (#118) in every state, as the simulator draws it, over the round-5 boards'
 * Pasta timer (`R5dStage`, `R5dTalkFlow`) and over a split with an ask. The same cases as the
 * core's `shrimp-render --bin overlay`, for screenshots side by side. `?bare&state=<name>`:
 * one screen at the panel's 480 × 480 pixels.
 */

const T0 = Date.parse("2026-12-04T18:00:00Z");
const TEXT1 = "Trash goes out at 7.";
const TEXT3 = "Trash goes out at 7. I set a reminder for a quarter to.";
const ANSWER = "Pasta timer set: 12 minutes.";
const FLOOR = "The pasta timer is set for twelve minutes and I will tell you when the water boils.";
const LONGEST =
  "I moved the dentist to Thursday at 10, told Sam you will be late, and set a reminder for the train at 8:40 so you have time to pack the bag.";
const REFUSED = "I can't talk over this link yet.";

const pasta = widget(
  "calm",
  [
    ["Value", { text: "12:40" }],
    ["Label", { text: "Pasta" }],
    ["Detail", { text: "Ends at 18:52" }],
  ],
  undefined,
  { kind: "timer" },
);
const docs = widget(
  "needs-you",
  [
    ["Headline", { text: "Delete the dist folder?" }],
    [
      "Choice",
      {
        options: [
          { label: "Keep", value: "keep" },
          { label: "Delete", value: "delete" },
        ],
      },
    ],
    ["Label", { text: "docs" }],
  ],
  undefined,
  { kind: "agent", since: "40s" },
);

const reply = (text: string, awaits = false): TalkState => ({
  t: "talk",
  state: "reply",
  text,
  ...(awaits ? { awaits: true } : {}),
});
const approval = (text: string): TalkState => ({
  t: "talk",
  state: "approval",
  text,
  approval: "a1",
  no: "No",
  yes: "Yes",
});

interface Case {
  name: string;
  caption: string;
  talk: TalkState;
  at: number;
  speech?: boolean;
  split?: boolean;
}

function cases(): Case[] {
  const up = RISE_MS;
  const paged = fit(LONGEST, canvasMeasure);
  const page2 = Math.max(up, messageMs(paged.pages[0]!.length));
  return [
    {
      name: "listening",
      caption: "Listening (the microphone, before speech)",
      talk: { t: "talk", state: "listening" },
      at: up,
    },
    {
      name: "listening-speech",
      caption: "Listening (the waves, typed)",
      talk: { t: "talk", state: "listening" },
      at: up,
      speech: true,
    },
    { name: "thinking", caption: "Thinking", talk: { t: "talk", state: "thinking" }, at: 1500 },
    { name: "reply-ends", caption: "A reply that ends", talk: reply(ANSWER), at: up },
    {
      name: "reply-awaits",
      caption: "A reply that awaits",
      talk: reply("For how long?", true),
      at: up,
    },
    { name: "reply-one-line", caption: "One line", talk: reply(TEXT1), at: up },
    { name: "reply-three-lines", caption: "Three lines of 17", talk: reply(TEXT3), at: up },
    { name: "reply-floor-15", caption: "Four lines of 15", talk: reply(FLOOR), at: up },
    { name: "reply-paged-1", caption: "140 characters, page 1", talk: reply(LONGEST), at: up },
    { name: "reply-paged-2", caption: "Page 2", talk: reply(LONGEST), at: page2 },
    { name: "approval", caption: "An approval", talk: approval("Send it to the list?"), at: up },
    {
      name: "approval-long",
      caption: "A long approval",
      talk: approval("Run the command: git push origin main --force-with-lease?"),
      at: up,
    },
    {
      name: "error",
      caption: "An error (a refusal)",
      talk: { t: "talk", state: "error", text: REFUSED },
      at: up,
    },
    {
      name: "error-link-lost",
      caption: "The link lost while listening",
      talk: { t: "talk", state: "error", text: LINK_LOST },
      at: up,
    },
    { name: "rising", caption: "Rising, half-way", talk: reply(ANSWER), at: up / 2 },
    { name: "over-a-split", caption: "Over a split", talk: reply(TEXT1), at: up, split: true },
    {
      name: "approval-over-a-split",
      caption: "An approval over a split",
      talk: approval("Send it to the list?"),
      at: up,
      split: true,
    },
  ];
}

function Screen({ c, scale }: { c: Case; scale: number }) {
  let o = fromHub(createOverlay(), c.talk, 0, canvasMeasure);
  if (c.speech) o = hear(o, true, 0);
  return (
    <DeviceFrame scale={scale} bezel={scale < 2}>
      {c.split ? (
        <>
          <WidgetPane
            widget={pasta}
            now={T0}
            size={{ w: 240, h: 119 }}
            corners={{ tl: 46, tr: 46, br: 12, bl: 12 }}
          />
          <div style={{ position: "absolute", left: 0, top: 121 }}>
            <WidgetPane
              widget={docs}
              now={T0}
              size={{ w: 240, h: 119 }}
              corners={{ tl: 12, tr: 12, br: 46, bl: 46 }}
            />
          </div>
        </>
      ) : (
        <WidgetPane widget={pasta} now={T0} size={{ w: 240, h: 240 }} corners={46} />
      )}
      <Overlay overlay={o} now={c.at} />
    </DeviceFrame>
  );
}

export function Talk() {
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
      <div className="talk-shot" style={{ width: 480, height: 480, background: "#000" }}>
        <Screen c={one} scale={2} />
      </div>
    );
  return (
    <div className="board">
      <h1>The shrimp overlay</h1>
      <p className="desc">
        Every state of the overlay (#118) as the simulator draws it, over the round-5 boards' Pasta
        timer: compare with R5dStage and R5dTalkFlow, and with the core's own render (shrimp-render
        --bin overlay).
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
