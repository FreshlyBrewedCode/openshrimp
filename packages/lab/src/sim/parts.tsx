import type { Scene } from "@openshrimp/os";
import { useSyncExternalStore, type ReactNode } from "react";
import type { Frame } from "./frame.ts";
import { Device, type DeviceButton, type Press } from "./Device.tsx";
import type { ContentLayer } from "./motion.ts";
import { FrameView, type WidgetInput } from "./SceneView.tsx";

/** Pieces both simulator sources (a local scenario, the hub) share. */

/** One millimetre in CSS px (CSS fixes 96 px per inch). */
export const MM = 96 / 25.4;

export type Source = "scenario" | "sandbox" | "hub";

/** Where the simulator's scenes come from: the local scenarios, the sandbox, or the live hub. */
export function SourceSwitch({
  value,
  onChange,
}: {
  value: Source;
  onChange: (source: Source) => void;
}) {
  const options: [Source, string][] = [
    ["scenario", "Scenario"],
    ["sandbox", "Sandbox"],
    ["hub", "Hub"],
  ];
  return (
    <div className="sim-source" role="group" aria-label="Source">
      {options.map(([v, title]) => (
        <button
          key={v}
          type="button"
          className={v === value ? "on" : ""}
          aria-pressed={v === value}
          onClick={() => v !== value && onChange(v)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}

/** The device at the panel's pixels and at its real size, with the same frame drawn in both. */
export function Screens({
  frame,
  layers,
  now,
  pressed,
  onButton,
  onTouch,
  captions = true,
  bare = false,
  children,
}: {
  frame: Frame;
  layers: Map<string, ContentLayer>;
  now: number;
  pressed: ReadonlySet<DeviceButton>;
  onButton: (button: DeviceButton, press: Press) => void;
  onTouch: (input: WidgetInput) => void;
  captions?: boolean;
  /** Only the 480 px screen, no captions (`?bare`, for screenshots). */
  bare?: boolean;
  children?: ReactNode;
}) {
  const screen = (unit: number) => (
    <Device unit={unit} pressed={pressed} onButton={onButton}>
      <FrameView frame={frame} layers={layers} now={now} scale={1} onInput={onTouch} />
    </Device>
  );
  if (bare) return screen(2);
  return (
    <div className="sim-devices">
      <figure>
        {screen(2)}
        {captions && (
          <figcaption>
            480 × 480: the panel's pixels. Buttons on the right edge, or ↑ Enter ↓ (hold for a long
            press).
          </figcaption>
        )}
        {children}
      </figure>
      <figure>
        {screen((39 * MM) / 240)}
        {captions && (
          <figcaption>
            Real size: the screen is 39 mm wide (CSS millimetres, true only if your monitor's DPI
            matches what the browser assumes).
          </figcaption>
        )}
      </figure>
    </div>
  );
}

const REDUCED = "(prefers-reduced-motion: reduce)";

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = matchMedia(REDUCED);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => matchMedia(REDUCED).matches,
  );
}

export function SceneInfo({ scene }: { scene: Scene }) {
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
