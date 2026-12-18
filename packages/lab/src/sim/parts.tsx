import type { Scene } from "@openshrimp/os";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { ContentMotion } from "../render/interpolate.ts";
import { P } from "../render/tokens.ts";
import type { Frame } from "./frame.ts";
import type { HoldKind } from "./hold.ts";
import { DEVICE, Device, unitFor, type DeviceButton, type Press } from "./Device.tsx";
import type { ContentLayer } from "./motion.ts";
import type { DotDraw } from "./dots.ts";
import { FrameView, type WidgetInput } from "./SceneView.tsx";
import { Recogniser, type Sample, type Touch } from "./touch.ts";
import type { ClearTile } from "./clear.ts";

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
  onButtonUp,
  holdOf,
  onTouch,
  onGesture,
  onContact,
  onMove,
  contentMotion = "morph",
  captions = true,
  bare = false,
  overlay,
  hold,
  under,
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
  /** A button went up. */
  onButtonUp?: (button: DeviceButton) => void;
  /** What a hold means as a button goes down (`Device`'s `holdOf`, `sim/hold.ts`). */
  holdOf?: (button: DeviceButton) => HoldKind;
  onTouch: (input: WidgetInput) => void;
  /**
   * Touch on the screen (#145): the recogniser's output for the mouse and touch events over
   * the screen (`down`, a gesture, `cancel`). Without it, a click on a Choice's button answers it
   * directly (the older stand-in).
   */
  onGesture?: (touch: Touch) => void;
  /** A finger came down on the glass (`true`) or the last one left it (a resting finger holds a reply). */
  onContact?: (down: boolean) => void;
  onMove?: (x: number, y: number) => void;
  captions?: boolean;
  /** Only the 480 px screen, no captions (`?bare`, for screenshots). */
  bare?: boolean;
  /** Drawn over the screen, in design units (the shrimp overlay). */
  overlay?: ReactNode;
  /** The hold's mark and word, over everything (`HoldMark`). */
  hold?: ReactNode;
  /** Drawn under the panes, in design units (the splash, the empty state; #147). */
  under?: ReactNode;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const real = useMedia(REAL_SIZE_QUERY);
  const coarse = useMedia(COARSE);
  const showCaption = captions && !coarse;
  const unit = useFit(ref, real ? DEVICE.w * REAL_UNIT + GAP : 0, showCaption ? CAPTION_H : 0);
  // Both sizes show the same device. Contacts on either glass belong to one recogniser.
  const surface = useTouchSurface({ onTouch: onGesture, onContact, onMove, real, bare });
  const screen = (u: number) => (
    <Device
      unit={u}
      pressed={pressed}
      onButton={onButton}
      onButtonDown={onButtonDown}
      onButtonUp={onButtonUp}
      holdOf={holdOf}
    >
      <FrameView
        frame={frame}
        dots={dots}
        layers={layers}
        now={now}
        scale={1}
        contentMotion={contentMotion}
        onInput={onTouch}
        under={under}
      />
      {overlay}
      {hold}
      {onGesture && surface}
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

/**
 * The screen as a touch panel (#145): pointer events (the mouse, a finger, a pen) over the 240
 * square become the samples the device's touch controller reports (how many contacts, where the
 * first one is), fed to the device's recogniser (`touch.ts`). Nothing follows the finger: the
 * gesture is decided on release or on crossing a flick's distance, then the page acts on it.
 * In design units, inside the device's scaled screen, over everything drawn there.
 */
function useTouchSurface({
  real,
  bare,
  onTouch,
  onContact,
  onMove,
}: {
  real: boolean;
  bare: boolean;
  onTouch?: (touch: Touch) => void;
  /** The first finger came down (`true`), the last one left (after the gesture it made). */
  onContact?: (down: boolean) => void;
  onMove?: (x: number, y: number) => void;
}) {
  const rec = useRef(new Recogniser());
  const contacts = useRef(new Map<number, { x: number; y: number }>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emit = (t: Touch | null) => {
    if (t) onTouch?.(t);
  };
  const reset = useEffectEvent(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    emit(rec.current.cancel());
    rec.current = new Recogniser();
    if (contacts.current.size) {
      contacts.current.clear();
      onContact?.(false);
    }
  });
  const enabled = !!onTouch;
  useLayoutEffect(() => {
    const blur = () => reset();
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", blur);
    return () => {
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", blur);
      reset();
    };
  }, [real, bare, enabled]);
  // A resting finger becomes a grip by the clock alone (the device polls the same way).
  const schedule = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    const at = rec.current.nextAt();
    if (at === null) return;
    timer.current = setTimeout(
      () => {
        timer.current = null;
        emit(rec.current.poll(performance.now()));
      },
      Math.max(0, at - performance.now()),
    );
  };
  const sample = (): Sample => {
    const first = contacts.current.values().next().value;
    return { contacts: contacts.current.size, x: first?.x ?? 0, y: first?.y ?? 0 };
  };
  const at = (e: ReactPointerEvent<HTMLDivElement>, point = e.nativeEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = P.canvas.width / r.width;
    return { x: (point.clientX - r.left) * k, y: (point.clientY - r.top) * k };
  };
  const feed = () => {
    emit(rec.current.feed(sample(), performance.now()));
    schedule();
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!contacts.current.has(e.pointerId)) return;
    // A brief trip outside a row still cancels it, even within a single browser frame.
    if (onMove)
      for (const sample of e.nativeEvent.getCoalescedEvents?.() ?? []) {
        const p = at(e, sample);
        onMove(p.x, p.y);
      }
    const point = at(e);
    contacts.current.set(e.pointerId, point);
    onMove?.(point.x, point.y);
    feed();
  };
  const cancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!contacts.current.has(e.pointerId)) return;
    emit(rec.current.cancel());
    lift(e);
  };
  const lift = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!contacts.current.delete(e.pointerId)) return;
    feed();
    if (contacts.current.size === 0) onContact?.(false);
  };
  return (
    <div
      className="touch-surface"
      data-touch="on"
      onPointerDown={(e) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const first = contacts.current.size === 0;
        contacts.current.set(e.pointerId, at(e));
        if (first) onContact?.(true);
        feed();
      }}
      onPointerMove={move}
      onPointerUp={(e) => {
        // The last point can differ from both down and the last pointermove.
        move(e);
        lift(e);
      }}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onContextMenu={(e) => e.preventDefault()}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: P.canvas.width,
        height: P.canvas.height,
        borderRadius: P.canvas.cornerRadius,
        touchAction: "none",
        cursor: "pointer",
      }}
    />
  );
}

/**
 * The control centre's tile "Clear" (#255), which the simulator has no tiles for: a button and
 * the line the device shows under the tiles ("5 of 6", or muted: "nothing to clear").
 */
export function ClearRow({ tile, onClear }: { tile: ClearTile; onClear: () => void }) {
  return (
    <div className="controls sim-clear">
      <button type="button" disabled={tile.takes === 0} onClick={onClear}>
        Clear
      </button>
      <span className="desc">the tile in the control centre: {tile.line}</span>
    </div>
  );
}

/** How touch works on the screen, and what the last gesture did. */
export function TouchHelp({ note }: { note: string }) {
  return (
    <p className="desc touch-help" data-touch-note={note}>
      Touch the screen as the device's glass: a tap opens a pane (again: full screen, again: back)
      and answers an option at once; flick up for the next, down for the previous; flick to the side
      to put away what you look at (a question stays); flick down from the top edge for the tiles.
      {note ? (
        <>
          {" "}
          <b>Last: {note}.</b>
        </>
      ) : null}
    </p>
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
