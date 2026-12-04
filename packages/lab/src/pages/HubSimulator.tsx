import { useEffect, useMemo, useState } from "react";
import { describeLink, hubUrl } from "../device/hub-url.ts";
import { servedByHub } from "../device/served.ts";
import { useDevice } from "../device/useDevice.ts";
import { type DeviceButton, type Press } from "../sim/Device.tsx";
import { frameAt, layersAt } from "../sim/motion.ts";
import { SceneInfo, Screens, SourceSwitch, useReducedMotion, type Source } from "../sim/parts.tsx";
import { useMotion, type WidgetInput } from "../sim/SceneView.tsx";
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

  // The animation clock: always running, so transitions move and time values tick.
  const [anim, setAnim] = useState(0);
  useEffect(() => {
    let raf = requestAnimationFrame(function frame(t) {
      setAnim(t);
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const widgets = useMemo(
    () => Object.fromEntries(Object.entries(state.widgets).map(([id, w]) => [id, w.spec])),
    [state.widgets],
  );
  const motion = useMotion(state.scene, widgets, anim, reduced);
  const onButton = (button: DeviceButton, press: Press) => client.press(button, press);
  const onTouch = (w: WidgetInput) =>
    w.event === "choose"
      ? client.choose(w.widget, w.element, String(w.value))
      : client.toggle(w.widget, w.element, w.value === true);
  const pressed = useButtonKeys(onButton);

  const bare = new URLSearchParams(location.search).has("bare");
  const screens = (
    <Screens
      frame={frameAt(motion.transition, anim)}
      layers={layersAt(motion, anim, reduced)}
      now={client.now()}
      pressed={pressed}
      onButton={onButton}
      onTouch={onTouch}
      bare={bare}
    />
  );
  if (bare) return <div className="sim-bare">{screens}</div>;

  const link = describeLink(state, url);
  return (
    <div className="sim" data-source="hub" data-link={state.link}>
      {screens}
      <div className="sim-panel">
        <SourceSwitch value="hub" onChange={onSource} />
        <div className={`sim-link ${link.ok ? "ok" : "down"}`} role="status">
          <i aria-hidden="true" />
          <span>{link.text}</span>
        </div>
        <p className="desc">
          The screen shows what the hub sends. Buttons and touches go back to it. Agents, MCP tools
          and the HTTP API change it; see docs/agents/hub.md.
        </p>
        <SceneInfo scene={state.scene} />
      </div>
    </div>
  );
}
