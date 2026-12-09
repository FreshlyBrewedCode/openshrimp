import type { Scene } from "@openshrimp/os";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import type { ContentMotion } from "../render/interpolate.ts";
import { P } from "../render/tokens.ts";
import type { Frame } from "./frame.ts";
import { DEVICE, Device, unitFor, type DeviceButton, type Press } from "./Device.tsx";
import type { ContentLayer } from "./motion.ts";
import type { DotDraw } from "./dots.ts";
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
    <div className="sim-source">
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

/** The panel's pixels per design unit: the screen drawn at 480 × 480. */
const PANEL_UNIT = 2;
/** The hero never grows past this (a big monitor); the panel's pixels are the usual size. */
const MAX_UNIT = 2.5;
/** The real-size device is shown beside the hero only where there is room for both. */
const REAL_SIZE_QUERY = "(min-width: 1200px)";
const COARSE = "(pointer: coarse)";
/** The real-size device: the screen is 39 mm wide, in CSS millimetres. */
const REAL_UNIT = (39 * MM) / P.canvas.width;
const GAP = 56;
/** Room the caption (fine pointers only) takes under the device. */
const CAPTION_H = 64;

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (on) => {
      const m = matchMedia(query);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => matchMedia(query).matches,
  );
}

/**
 * How large the hero device may be: as wide as its container allows, and as tall as the
 * viewport minus the navigation. The height is only re-read when the width changes or the
 * viewport changes by a lot, so a phone's address bar sliding away does not make the device
 * jump while scrolling.
 */
function useFit(ref: RefObject<HTMLElement | null>, reserveW: number, reserveH: number): number {
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = { w: 0, h: 0, vh: 0 };
    const measure = () => {
      const w = el.clientWidth;
      const vh = window.innerHeight;
      if (w === last.w && Math.abs(vh - last.vh) < 120 && last.vh) return;
      const nav = document.querySelector("nav")?.getBoundingClientRect().height ?? 0;
      last = { w, h: Math.max(0, vh - nav), vh };
      setBox({ w: last.w, h: last.h });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      removeEventListener("resize", measure);
    };
  }, [ref]);
  if (!box.w) return PANEL_UNIT;
  // 24 px: the page's margin above and below the device.
  return Math.max(0.5, Math.min(MAX_UNIT, unitFor(box.w - reserveW, box.h - reserveH - 24)));
}

/**
 * The device, scaled to fit the viewport (and, on a wide screen, the same device at its real
 * size beside it), with the same frame drawn in both. `bare`: only the screen at the panel's
 * pixels, for screenshots.
 */
export function Screens({
  frame,
  dots,
  layers,
  now,
  pressed,
  onButton,
  onButtonDown,
  onTouch,
  contentMotion = "morph",
  captions = true,
  bare = false,
  overlay,
  children,
}: {
  frame: Frame;
  /** The position dots at this moment (`dots.ts` `dotsAt`). */
  dots?: DotDraw[];
  layers: Map<string, ContentLayer>;
  now: number;
  contentMotion?: ContentMotion;
  pressed: ReadonlySet<DeviceButton>;
  onButton: (button: DeviceButton, press: Press) => void;
  /** A button went down (the double press of the middle button opens the overlay then). */
  onButtonDown?: (button: DeviceButton) => void;
  onTouch: (input: WidgetInput) => void;
  captions?: boolean;
  /** Only the 480 px screen, no captions (`?bare`, for screenshots). */
  bare?: boolean;
  /** Drawn over the screen, in design units (the shrimp overlay). */
  overlay?: ReactNode;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const real = useMedia(REAL_SIZE_QUERY);
  const coarse = useMedia(COARSE);
  const showCaption = captions && !coarse;
  const unit = useFit(ref, real ? DEVICE.w * REAL_UNIT + GAP : 0, showCaption ? CAPTION_H : 0);
  const screen = (u: number) => (
    <Device unit={u} pressed={pressed} onButton={onButton} onButtonDown={onButtonDown}>
      <FrameView
        frame={frame}
        dots={dots}
        layers={layers}
        now={now}
        scale={1}
        contentMotion={contentMotion}
        onInput={onTouch}
      />
      {overlay}
    </Device>
  );
  if (bare) return screen(PANEL_UNIT);
  return (
    <div className="sim-devices" ref={ref}>
      <figure className="sim-hero">
        {screen(unit)}
        {showCaption && (
          <figcaption>
            Buttons on the top edge: ↑ Enter ↓ on the keyboard (hold for a long press). Scaled to
            fit; the panel is 480 × 480 pixels.
          </figcaption>
        )}
        {children}
      </figure>
      {real && (
        <figure className="sim-real">
          {screen(REAL_UNIT)}
          {captions && (
            <figcaption>
              Real size: the screen is 39 mm wide (CSS millimetres, true only if your monitor's DPI
              matches what the browser assumes).
            </figcaption>
          )}
        </figure>
      )}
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

const CONTENT_KEY = "openshrimp.contentMotion";
const CONTENT_MOTIONS: [ContentMotion, string][] = [
  ["morph", "Morph"],
  ["fade", "Cross-fade"],
  ["snap", "Snap"],
];
/**
 * The rule: what persists moves and scales, what changes cross-fades in place, what one end
 * has fades (design README, "Content motion"). Snap and Cross-fade stay only to compare.
 */
export const DEFAULT_CONTENT_MOTION: ContentMotion = "morph";
const isContentMotion = (v: unknown): v is ContentMotion => CONTENT_MOTIONS.some(([m]) => m === v);

/**
 * How pane content moves between layouts (`render/interpolate.ts`): Morph, unless another
 * mode was picked to compare (remembered in this browser; `content=<mode>` in the address
 * overrides it, for screenshots).
 */
export function useContentMotion(): [ContentMotion, (m: ContentMotion) => void] {
  const [mode, setMode] = useState<ContentMotion>(() => {
    const q = new URLSearchParams(location.hash.split("?")[1] ?? "").get("content");
    if (isContentMotion(q)) return q;
    try {
      const v = localStorage.getItem(CONTENT_KEY);
      if (isContentMotion(v)) return v;
    } catch {
      // Storage blocked (a private window): the default it is.
    }
    return DEFAULT_CONTENT_MOTION;
  });
  const set = (m: ContentMotion) => {
    setMode(m);
    try {
      localStorage.setItem(CONTENT_KEY, m);
    } catch {
      // Not remembered, still used.
    }
  };
  return [mode, set];
}

/**
 * The content motion, under "Debug": Morph is the rule, the other two are there to compare.
 * Open by itself while one of them is picked, so a forgotten choice does not hide.
 */
export function ContentMotionPicker({
  value,
  onChange,
}: {
  value: ContentMotion;
  onChange: (m: ContentMotion) => void;
}) {
  return (
    <details className="sim-debug" open={value !== DEFAULT_CONTENT_MOTION || undefined}>
      <summary>Debug</summary>
      <label className="sim-row">
        <span>Content motion</span>
        <select value={value} onChange={(e) => onChange(e.target.value as ContentMotion)}>
          {CONTENT_MOTIONS.map(([m, title]) => (
            <option key={m} value={m}>
              {m === DEFAULT_CONTENT_MOTION ? `${title} (the rule)` : `${title} (compare)`}
            </option>
          ))}
        </select>
      </label>
    </details>
  );
}
