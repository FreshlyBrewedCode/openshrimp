import { resolveWidget, type WidgetSpec } from "@openshrimp/schema";
import { useEffect, useRef, useState } from "react";
import type { TextDraw } from "../render/draw.ts";
import { FONT_FAMILY } from "../render/fonts.ts";
import { Glyph } from "../render/Glyph.tsx";
import { layoutWidget } from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { P, surfaceColors } from "../render/tokens.ts";
import type { Frame } from "./frame.ts";
import type { DeviceButton } from "./Device.tsx";
import {
  markGlyphOf,
  markWordOf,
  HOLD_WORDS,
  holdView,
  shelfAt,
  type Hold,
  type HoldKind,
  type PutAway,
} from "./hold.ts";

/**
 * The hold of left on a simulator page (round 9, #251, #252): `find` says, as left goes down,
 * what it would put away (the widget looked at and how) and what the hold is (`leftHold`: the
 * ladder where the shelf opens; `shelf` where nothing is looked at); null: nothing, the hold then
 * acts as before. `onShelf` opens the shelf when the hold reaches its step, while held. `holdOf`
 * and `onUp` go to the buttons (`Screens`, `useButtonKeys`); `hold` to `HoldMark`; `take` gives
 * the hold whose release is the `long` press now arriving (once).
 */
export function usePutAwayHold(
  find: () => { widget?: string; how?: PutAway; kind: HoldKind } | null,
  onShelf: () => void = () => {},
) {
  const ref = useRef<Hold | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const set = (h: Hold | null) => {
    ref.current = h;
    setHold(h);
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const at = h ? shelfAt(h.kind) : null;
    if (h && at !== null)
      timer.current = setTimeout(() => {
        timer.current = null;
        if (ref.current === h) onShelf();
      }, at);
  };
  return {
    hold,
    holdOf: (b: DeviceButton): HoldKind => {
      const t = b === "top" ? find() : null;
      set(t && t.kind !== "no" ? { button: b, at: performance.now(), ...t } : null);
      return t && t.kind !== "no" ? t.kind : "now";
    },
    onUp: () => set(null),
    take: (): Hold | null => {
      const h = ref.current;
      set(null);
      return h;
    },
  };
}

/** Where the mark sits under each button (`control::BUTTON_X`), and its colours. */
const BUTTON_X = { top: 60, middle: 120, bottom: 180 } as const;
const W = "#F4EFE8";
const QUIET = "#5A5652";
/** The mark's ring and glyph (`control::push_mark`): a disc of 30, a ring of 3 at 12, a glyph of 14. */
const CY = 17;

/**
 * The hold on the widget you look at, drawn over the screen as the device does
 * (`control::push_mark_glyph`, `control::push_hold_word`; round 9, #251): from 0.3 s the mark
 * under the held button with its glyph (the check for "Dismiss", the arrow down for "Hide"), its
 * ring closing to 0.8 s and then staying whole until the release, and the word in the byline's
 * time slot. Where the hold goes on to the shelf (#252) the ring runs a second time to 1.6 s with
 * the shelf's glyph (the left edge, an arrow out of it); on an even split it runs once to 0.8 s,
 * the mark with the word "Shelf" beside it. In design units, inside the device's screen. Redraws itself on animation frames while
 * a hold is under way.
 */
export function HoldMark({
  hold,
  frame,
  widgets,
  now,
}: {
  hold: Hold | null;
  frame: Frame;
  widgets: Record<string, WidgetSpec>;
  now: number;
}) {
  // The animation frame's time (the same clock as `performance.now`, which a render must not call).
  const [t, setTick] = useState(0);
  useEffect(() => {
    if (!hold) return;
    let raf = requestAnimationFrame(function frame(t) {
      setTick(t);
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [hold]);
  if (!hold || (hold.kind !== "release" && hold.kind !== "ladder" && hold.kind !== "shelf"))
    return null;
  const v = holdView(hold, t);
  if (v.mark === null) return null;
  const cx = BUTTON_X[hold.button];
  const glyph = markGlyphOf(v.shelf, hold.how);
  // Where nothing is looked at, the disc grows into a pill with "Shelf" (`control::push_mark_word`).
  const word = markWordOf(v.shelf, hold.how);
  const ww = word ? canvasMeasure(word, 15, 600, 0) : 0;
  return (
    <div
      style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
      data-hold={hold.how ?? hold.kind}
    >
      {hold.how && <Word hold={hold} frame={frame} widgets={widgets} now={now} />}
      {word && (
        <div
          style={{
            position: "absolute",
            left: cx - 15,
            top: CY - 15,
            width: 30 + 4 + ww + 12,
            height: 30,
            borderRadius: 15,
            background: "#000",
          }}
        >
          <div
            style={{
              position: "absolute",
              left: 34,
              top: 15 - 9,
              height: 18,
              lineHeight: "18px",
              font: `600 15px "${FONT_FAMILY}", sans-serif`,
              color: W,
              whiteSpace: "nowrap",
            }}
          >
            {word}
          </div>
        </div>
      )}
      <svg
        style={{ position: "absolute", left: cx - 15, top: CY - 15 }}
        width={30}
        height={30}
        viewBox="-15 -15 30 30"
        aria-hidden="true"
      >
        <circle r={15} fill="#000" />
        <circle r={12} fill="none" stroke={QUIET} strokeWidth={3} />
        {v.mark > 0 && (
          <circle
            r={12}
            fill="none"
            stroke={W}
            strokeWidth={3}
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${v.mark} 1`}
            transform="rotate(-90)"
          />
        )}
      </svg>
      {glyph && (
        <Glyph
          name={glyph}
          colors={{ mark: W, hide: W, shelf: W }}
          width={14}
          height={14}
          style={{ position: "absolute", left: cx - 7, top: CY - 7 }}
        />
      )}
    </div>
  );
}

/** The word over the byline's time (or at the byline's right end), on the pane's surface. */
function Word({
  hold,
  frame,
  widgets,
  now,
}: {
  hold: Hold;
  frame: Frame;
  widgets: Record<string, WidgetSpec>;
  now: number;
}) {
  const pane = frame.panes.find((p) => p.widget === hold.widget);
  const spec = hold.widget ? widgets[hold.widget] : undefined;
  if (!pane || !spec || !hold.how) return null;
  const size = pane.layout ?? { w: pane.rect.w, h: pane.rect.h };
  const lay = layoutWidget(resolveWidget(spec, now), size, {
    measure: canvasMeasure,
    surface: pane.surface,
  });
  const time = lay.draws.find((d): d is TextDraw => d.kind === "text" && d.key === "byline/time");
  const icon = lay.draws.find((d) => d.kind === "glyph" && d.key === "byline/icon");
  const word = HOLD_WORDS[hold.how];
  const ww = canvasMeasure(word, 15, 600, 0);
  const lb = 15 * 1.2;
  // The word stands at the byline's right end (`control::push_hold_word`): a time at the right
  // ends there; a time right after the name (the outcome form) is covered where it is.
  const end = size.w - P.padding.x;
  let right: number, top: number, lh: number;
  let inline: TextDraw | null = null;
  if (time && time.x + time.w >= end - 0.5)
    [right, top, lh] = [time.x + time.w, time.y, time.lineHeight];
  else if (time) [right, top, lh, inline] = [end + 1, time.y, time.lineHeight, time];
  else if (icon && icon.kind === "glyph") [right, top, lh] = [end + 1, icon.y, icon.h];
  else return null;
  const dx = pane.rect.x + (pane.rect.w - size.w) / 2;
  const dy = pane.rect.y + (pane.rect.h - size.h) / 2;
  const y = top + (lh - lb) / 2;
  const cover = Math.max(time && !inline ? time.w : 0, ww + 2);
  const colors = surfaceColors(pane.surface);
  return (
    <>
      {inline && (
        <div
          style={{
            position: "absolute",
            left: dx + inline.x,
            top: dy + Math.min(top, y),
            width: inline.w,
            height: Math.max(lh, lb),
            background: colors.background,
          }}
        />
      )}
      <div
        style={{
          position: "absolute",
          left: dx + right - cover,
          top: dy + Math.min(top, y),
          width: cover,
          height: Math.max(lh, lb),
          background: colors.background,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: dx + right - 1 - ww,
          top: dy + y,
          width: ww + 1,
          height: lb,
          lineHeight: `${lb}px`,
          font: `600 15px "${FONT_FAMILY}", sans-serif`,
          color: colors.text,
          whiteSpace: "nowrap",
        }}
      >
        {word}
      </div>
    </>
  );
}
