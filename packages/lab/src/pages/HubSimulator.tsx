import { useEffect, useMemo, useRef, useState } from "react";
import { describeLink, hubUrl } from "../device/hub-url.ts";
import { servedByHub } from "../device/served.ts";
import { canvasMeasure } from "../render/measure.ts";
import { withAnswer } from "../render/answered.ts";
import { useDevice } from "../device/useDevice.ts";
import { type DeviceButton, type Press } from "../sim/Device.tsx";
import { frameAt, layersAt } from "../sim/motion.ts";
import {
  ContentMotionPicker,
  SceneInfo,
  TouchHelp,
  Screens,
  SourceSwitch,
  useContentMotion,
  useReducedMotion,
  type Source,
} from "../sim/parts.tsx";
import { dotsAt } from "../sim/dots.ts";
import { useMotion, type WidgetInput } from "../sim/SceneView.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import { PairingScreen } from "../sim/PairingScreen.tsx";
import {
  begin,
  createOverlay,
  fromHub,
  hear,
  isOpen,
  poll,
  press,
  secondPress,
  touch as touchOverlay,
  windowPassed,
  type DoublePress,
  type OverlayEvent,
  type OverlayState,
} from "../sim/overlay.ts";
import { useButtonKeys } from "../sim/useButtonKeys.ts";
import { LIVE_MS, sceneAction, type Touch } from "../sim/touch.ts";

/**
 * The simulator as a real device: scenes and widgets come from the hub (`../device/`), the
 * three buttons and touches go to it as events, and nothing is played locally. The hub decides
 * everything the person sees, so there are no playback controls here; an empty screen is simply
 * black (principle 9: black when calm; the shrimp is for endings and for asking).
 */
export function HubSimulator({ onSource }: { onSource: (source: Source) => void }) {
  const url = useMemo(
    () =>
      hubUrl({
        search: location.search,
        protocol: location.protocol,
        host: location.host,
        servedByHub: servedByHub(),
      }),
    [],
  );
  const { client, state } = useDevice(url);
  const reduced = useReducedMotion();

  const [contentMotion, setContentMotion] = useContentMotion();
  // The animation clock: always running, so transitions move and time values tick; slower to
  // watch a transition (the hub's clock and time values are not slowed).
  const [speed, setSpeed] = useState(1);
  const [anim, setAnim] = useState(0);
  // Real time for the overlay (its timers are the device's: never slowed).
  const [wall, setWall] = useState(0);
  useEffect(() => {
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(t) {
      const dt = Math.min(250, t - last) * speed;
      last = t;
      setAnim((a) => a + dt);
      setWall(t);
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [speed]);

  // A choice made here shows confirmed (the "got it") until the hub takes the widget away.
  const widgets = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(state.widgets).map(([id, w]) => [id, withAnswer(w.spec, w.answered)]),
      ),
    [state.widgets],
  );
  const motion = useMotion(state.scene, widgets, anim, reduced);
  const [sentence, setSentenceState] = useState("");
  const sentenceRef = useRef("");
  const setSentence = (v: string) => {
    sentenceRef.current = v;
    setSentenceState(v);
  };

  // The shrimp overlay (#118): the hub's talk state, the device's own step ahead of it, its
  // timers and the double press, as the board does it (`shrimp_core::overlay`). Real time.
  // `ovRef` is the truth (handlers read it at once); `ov` follows it for drawing.
  const [ov, setOv] = useState<OverlayState>(createOverlay);
  const ovRef = useRef(ov);
  const double = useRef<{ first: DoublePress; swallow: boolean }>({ first: null, swallow: false });
  const toHub = (e: OverlayEvent | null) => {
    if (!e) return;
    if (e.kind === "listen-start") client.listenStart();
    else if (e.kind === "listen-end") {
      client.listenEnd(sentenceRef.current.trim() || undefined);
      setSentence("");
    } else client.answerTalk(e.answer, e.approval);
  };
  const step = (f: (o: OverlayState) => [OverlayState, OverlayEvent | null]) => {
    const [next, e] = f(ovRef.current);
    ovRef.current = next;
    setOv(next);
    toHub(e);
  };
  useEffect(() => {
    const next = fromHub(ovRef.current, state.talk, performance.now(), canvasMeasure);
    ovRef.current = next;
    setOv(next);
  }, [state.talk]);
  useEffect(() => {
    const next = hear(ovRef.current, sentence.trim() !== "", performance.now());
    ovRef.current = next;
    setOv(next);
  }, [sentence]);
  // The device's timers: the double press's window, no speech, an error bubble. One interval
  // for the page's life (the page renders every animation frame): it calls the latest `tick`.
  const tick = useRef(() => {});
  useEffect(() => {
    tick.current = () => {
      const now = performance.now();
      const d = double.current;
      if (windowPassed(d.first, now)) {
        d.first = null;
        if (!isOpen(ovRef.current)) client.press("middle", "short");
      }
      const [next, e] = poll(ovRef.current, now);
      if (next !== ovRef.current) {
        ovRef.current = next;
        setOv(next);
      }
      toHub(e);
    };
  });
  useEffect(() => {
    const id = setInterval(() => tick.current(), 25);
    return () => clearInterval(id);
  }, []);

  const onButtonDown = (button: DeviceButton) => {
    const d = double.current;
    if (button !== "middle" || !secondPress(d.first, performance.now())) return;
    // The second press of a double press: the overlay opens as it goes down.
    d.first = null;
    d.swallow = true;
    step((o) => begin(o, performance.now()));
  };
  const onButton = (button: DeviceButton, kind: Press) => {
    const d = double.current;
    if (button === "middle" && d.swallow) {
      d.swallow = false;
      return;
    }
    if (isOpen(ovRef.current)) {
      // The overlay takes every press while it is open (a long one too: a hold means nothing
      // there, so its release is a short press on the device).
      if (button !== "middle" || kind === "short") step((o) => press(o, button, performance.now()));
      return;
    }
    if (button === "middle" && kind === "short" && state.link === "connected") {
      // A double press means something here: the single press waits for the window.
      d.first = performance.now();
      return;
    }
    client.press(button, kind);
  };
  const onTouch = (w: WidgetInput) =>
    w.event === "choose"
      ? client.choose(w.widget, w.element, String(w.value))
      : client.toggle(w.widget, w.element, w.value === true);
  // Touch (#145): the device's rule set on what is drawn now. Options answer only once the
  // scene has been at rest for LIVE_MS (on the animation clock).
  const [touchNote, setTouchNote] = useState("");
  const onGesture = (t: Touch) => {
    if (t.kind === "down" || t.kind === "cancel") return;
    const what = t.kind === "tap" ? "tap" : `flick ${t.dir}`;
    if (state.pairing?.step === "stopped" && t.kind === "tap") {
      setTouchNote(`${what}: asks to pair again`);
      return client.press("middle", "short");
    }
    if (isOpen(ovRef.current)) {
      setTouchNote(`${what}: the overlay's`);
      return step((o) => touchOverlay(o, t, performance.now()));
    }
    const tr = motion.transition;
    const live = anim >= tr.start + tr.ms + LIVE_MS;
    const a = sceneAction(t, frameAt(tr, anim), widgets, live, client.now(), canvasMeasure);
    switch (a.kind) {
      case "none":
        return setTouchNote(`${what}: nothing`);
      case "tap":
        setTouchNote(`${what}: ${a.widget} (tap)`);
        return client.tap(a.widget);
      case "answer":
        setTouchNote(`${what}: answers ${a.widget} with ${a.value}`);
        return client.choose(a.widget, a.element, a.value);
      case "step":
        setTouchNote(`${what}: ${a.button === "bottom" ? "next (right)" : "previous (left)"}`);
        return onButton(a.button, "short");
      case "dismiss":
        setTouchNote(`${what}: dismisses ${a.widget}`);
        return client.dismiss(a.widget);
      case "tiles":
        return setTouchNote(`${what} from the top edge: the tiles (on the device)`);
    }
  };
  const pressed = useButtonKeys(onButton, undefined, onButtonDown);
  const talk = state.talk;
  // Not paired yet (or the hub it pinned can't be verified): the simulator's own pairing
  // screens instead of the hub's scene (#125).
  const overlay =
    state.pairing && state.link !== "connected" ? (
      <PairingScreen pairing={state.pairing} now={client.deviceNow()} />
    ) : (
      <Overlay overlay={ov} now={wall} />
    );

  const bare = new URLSearchParams(location.search).has("bare");
  const frame = frameAt(motion.transition, anim);
  const screens = (
    <Screens
      frame={frame}
      dots={dotsAt(motion.dots, frame, anim)}
      layers={layersAt(motion, anim, reduced, contentMotion !== "snap")}
      now={client.now()}
      pressed={pressed}
      onButton={onButton}
      onButtonDown={onButtonDown}
      onTouch={onTouch}
      onGesture={onGesture}
      contentMotion={contentMotion}
      bare={bare}
      overlay={overlay}
    />
  );
  if (bare) return <div className="sim-bare">{screens}</div>;

  const link = describeLink(state, url);
  return (
    <div className="sim" data-source="hub" data-link={state.link}>
      {screens}
      <div className="sim-panel">
        <SourceSwitch value="hub" onChange={onSource} />
        <output className={`sim-link ${link.ok ? "ok" : "down"}`}>
          <i aria-hidden="true" />
          <span>{link.text}</span>
        </output>
        {client.pinned && (
          <p className="desc sim-pair">
            Paired with {client.pinned.hub} as “{client.pinned.name}” (this browser keeps the key).{" "}
            <button type="button" className="sim-forget" onClick={() => client.forgetHub()}>
              Forget hub
            </button>
          </p>
        )}
        <p className="desc">
          The screen shows what the hub sends. Buttons and touches go back to it. Agents, MCP tools
          and the HTTP API change it; see docs/agents/hub.md.
        </p>
        <form
          className="talk-say"
          onSubmit={(e) => {
            e.preventDefault();
            const text = sentence.trim();
            if (!text) return;
            // Listening: this is what was said (the middle button sends it, so does Enter).
            if (ov.talk.state === "listening")
              return step((o) => press(o, "middle", performance.now()));
            client.say(text);
            setSentence("");
          }}
        >
          <input
            value={sentence}
            onChange={(e) => setSentence(e.target.value)}
            placeholder="Say something to the shrimp"
            aria-label="Say something to the shrimp"
            maxLength={500}
          />
          <button type="submit" disabled={state.link !== "connected"}>
            Say
          </button>
        </form>
        <p className="desc talk-help">
          Talking: press the middle button twice to open the shrimp; type here (it stands in for
          your voice), then the middle button sends it. Left dismisses; on a question left is No and
          right is Yes. {talk.state !== "idle" ? `The shrimp: ${talk.state}.` : ""}
        </p>
        <TouchHelp note={touchNote} />
        <label className="sim-row">
          <span>Motion speed</span>
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Motion speed"
          >
            {[0.1, 0.25, 0.5, 1].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
        <SceneInfo scene={state.scene} />
        <ContentMotionPicker value={contentMotion} onChange={setContentMotion} />
      </div>
    </div>
  );
}
