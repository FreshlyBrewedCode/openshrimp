import { useEffect, useMemo, useState } from "react";
import { describeLink, hubUrl } from "../device/hub-url.ts";
import { servedByHub } from "../device/served.ts";
import { withAnswer } from "../render/answered.ts";
import { useDevice } from "../device/useDevice.ts";
import { type DeviceButton, type Press } from "../sim/Device.tsx";
import { frameAt, layersAt } from "../sim/motion.ts";
import {
  ContentMotionPicker,
  SceneInfo,
  Screens,
  SourceSwitch,
  useContentMotion,
  useReducedMotion,
  type Source,
} from "../sim/parts.tsx";
import { dotsAt } from "../sim/dots.ts";
import { useMotion, type WidgetInput } from "../sim/SceneView.tsx";
import { TalkBubble } from "../sim/TalkBubble.tsx";
import { useButtonKeys } from "../sim/useButtonKeys.ts";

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
  useEffect(() => {
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(t) {
      const dt = Math.min(250, t - last) * speed;
      last = t;
      setAnim((a) => a + dt);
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
  const onButton = (button: DeviceButton, press: Press) => client.press(button, press);
  const onTouch = (w: WidgetInput) =>
    w.event === "choose"
      ? client.choose(w.widget, w.element, String(w.value))
      : client.toggle(w.widget, w.element, w.value === true);
  const pressed = useButtonKeys(onButton);
  const [sentence, setSentence] = useState("");
  const talk = state.talk;
  const overlay = (
    <TalkBubble talk={talk} onAnswer={(answer, approval) => client.answerTalk(answer, approval)} />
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
      onTouch={onTouch}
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
          <button
            type="button"
            disabled={talk.state === "idle"}
            onClick={() => client.answerTalk("dismiss")}
          >
            Dismiss
          </button>
        </form>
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
