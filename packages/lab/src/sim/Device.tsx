import { useRef, useState, type ReactNode } from "react";
import { P } from "../render/tokens.ts";
import { onRelease, releaseOf, type HoldKind } from "./hold.ts";

export type DeviceButton = "top" | "middle" | "bottom";
export type Press = "short" | "long";

/**
 * Held this long, a press is long (it fires while still held): the device's long left / right
 * (`shrimp_core::press::SIDE_MS`, #69). Lab-only for now.
 */
export const LONG_PRESS_MS = 800;

/** Design units per millimetre: the screen is 39 mm wide. */
const UNITS_PER_MM = P.canvas.width / 39;
const BEZEL = 3.5 * UNITS_PER_MM;
/** How far a button stands out of the case's top edge. */
const LIP = 1.1 * UNITS_PER_MM;
/** The case: the screen plus a bezel all round. */
export const CASE = { w: P.canvas.width + 2 * BEZEL, h: P.canvas.height + 2 * BEZEL };
/** What the device occupies, in design units: the case plus the buttons standing out above it. */
export const DEVICE = { w: CASE.w, h: CASE.h + LIP };
/** A finger needs this much (CSS px) to press a button reliably. */
export const TOUCH_MIN = 44;

/**
 * The three buttons on the top edge, left to right: up (`top`), select, down (`bottom`), as on
 * the board (confirmed 2026-12-07): left is always up, right always down. Centres as a fraction
 * of the case's width, kept clear of the rounded corners.
 */
const BUTTONS: { button: DeviceButton; label: string; at: number }[] = [
  { button: "top", label: "up", at: 0.3 },
  { button: "middle", label: "select", at: 0.5 },
  { button: "bottom", label: "down", at: 0.7 },
];
const NUB_W = 6.4 * UNITS_PER_MM;
/** The press pushes a button this far into the case. */
const TRAVEL = 0.7 * LIP;
/** The touch target reaches this far down the bezel (never onto the screen). */
const REACH = 0.75 * BEZEL;

/** How much empty room the touch targets need above the case at this `unit` (CSS px). */
export function extraTop(unit: number): number {
  return Math.max(0, TOUCH_MIN - (LIP + REACH) * unit);
}

/**
 * The largest scale at which the device, with the room its touch targets need above it, fits a
 * box of `w` × `h` CSS px.
 */
export function unitFor(w: number, h: number): number {
  const k = LIP + REACH;
  // Height used is `DEVICE.h * u + max(0, TOUCH_MIN - k * u)`: the larger of two lines.
  return Math.min(w / DEVICE.w, h / DEVICE.h, (h - TOUCH_MIN) / (DEVICE.h - k));
}

/**
 * The device around the screen, quietly: a dark case with the screen inset and three hardware
 * buttons standing out of its top edge, seen from the front. Proportions from the board: the
 * screen is 39 mm wide in a 46 mm case. The Waveshare board's three buttons sit on the top
 * edge; the case's design is ours.
 *
 * Everything is in design units scaled by `unit` (CSS px per unit), so the same markup draws
 * the 480 px panel view, the real-size view and whatever fits a phone. A button's touch target
 * is at least 44 px: it reaches up into the room the device keeps above itself and down onto
 * the bezel, never onto the screen.
 */
export function Device({
  unit,
  children,
  pressed,
  onButton,
  onButtonDown,
  onButtonUp,
  holdOf,
}: {
  unit: number;
  children: ReactNode;
  /** Buttons shown pressed (held on the keyboard). */
  pressed?: ReadonlySet<DeviceButton>;
  onButton?: (button: DeviceButton, press: Press) => void;
  /** A button went down (before its press is short or long). */
  onButtonDown?: (button: DeviceButton) => void;
  /** A button went up (after its press, if any). */
  onButtonUp?: (button: DeviceButton) => void;
  /**
   * What a hold of this button means now (`sim/hold.ts`), asked as it goes down: `release` (the
   * put-away of round 9) is armed at 0.8 s and is long on its release; otherwise long at 0.8 s.
   */
  holdOf?: (button: DeviceButton) => HoldKind;
}) {
  const extra = extraTop(unit);
  const [held, setHeld] = useState<ReadonlySet<DeviceButton>>(new Set());
  const mark = (b: DeviceButton, on: boolean) =>
    setHeld((h) => {
      if (h.has(b) === on) return h;
      const n = new Set(h);
      if (on) n.add(b);
      else n.delete(b);
      return n;
    });
  const spacing = (BUTTONS[1]!.at - BUTTONS[0]!.at) * CASE.w * unit;
  const hitW = Math.min(spacing, Math.max(TOUCH_MIN, NUB_W * unit));
  return (
    <div
      className="device"
      style={{ width: CASE.w * unit, height: DEVICE.h * unit + extra, flex: "none" }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          top: extra,
          width: CASE.w,
          height: DEVICE.h,
          transform: `scale(${unit})`,
          transformOrigin: "0 0",
        }}
      >
        {BUTTONS.map(({ button, at }) => (
          <div
            key={button}
            className={`device-nub${pressed?.has(button) || held.has(button) ? " down" : ""}`}
            style={{
              position: "absolute",
              left: at * CASE.w - NUB_W / 2,
              top: 0,
              width: NUB_W,
              height: LIP + 2 * TRAVEL,
              borderRadius: `${LIP * 0.6}px ${LIP * 0.6}px 0 0`,
              ["--travel" as string]: `${TRAVEL}px`,
            }}
          />
        ))}
        <div
          className="device-case"
          style={{
            position: "absolute",
            left: 0,
            top: LIP,
            width: CASE.w,
            height: CASE.h,
            borderRadius: P.canvas.cornerRadius + BEZEL,
          }}
        />
        <div style={{ position: "absolute", left: BEZEL, top: LIP + BEZEL }}>{children}</div>
      </div>
      {BUTTONS.map(({ button, label, at }) => (
        <HitArea
          key={button}
          button={button}
          label={label}
          left={at * CASE.w * unit - hitW / 2}
          width={hitW}
          height={extra + (LIP + REACH) * unit}
          onHeld={mark}
          onButton={onButton}
          onDown={onButtonDown}
          onUp={onButtonUp}
          holdOf={holdOf}
        />
      ))}
    </div>
  );
}

/**
 * A button's touch target: transparent, over the button and the bezel below it. A press is
 * long once held for LONG_PRESS_MS: it fires then, and the release does nothing; a put-away hold
 * (`holdOf` says `release`) fires on its release instead (`releaseOf`).
 */
function HitArea({
  button,
  label,
  left,
  width,
  height,
  onHeld,
  onButton,
  onDown,
  onUp,
  holdOf,
}: {
  button: DeviceButton;
  label: string;
  left: number;
  width: number;
  height: number;
  onHeld: (button: DeviceButton, on: boolean) => void;
  onButton?: (button: DeviceButton, press: Press) => void;
  onDown?: (button: DeviceButton) => void;
  onUp?: (button: DeviceButton) => void;
  holdOf?: (button: DeviceButton) => HoldKind;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const down = useRef({ at: 0, kind: "now" as HoldKind });
  const release = (cancel: boolean) => {
    onHeld(button, false);
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    if (!cancel && onRelease(down.current.kind)) {
      const r = releaseOf({ button, ...down.current }, performance.now());
      if (r) onButton?.(button, r);
    } else if (!cancel && !fired.current) onButton?.(button, "short");
    onUp?.(button);
  };
  return (
    <button
      type="button"
      className="device-hit"
      title={`${label} button (hold for a long press)`}
      aria-label={`${label} button`}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        e.currentTarget.setPointerCapture(e.pointerId);
        fired.current = false;
        onHeld(button, true);
        down.current = { at: performance.now(), kind: holdOf?.(button) ?? "now" };
        onDown?.(button);
        timer.current = setTimeout(() => {
          fired.current = true;
          // A put-away hold is armed here and acts on its release.
          if (!onRelease(down.current.kind)) onButton?.(button, "long");
        }, LONG_PRESS_MS);
      }}
      onPointerUp={() => release(false)}
      onPointerCancel={() => release(true)}
      onContextMenu={(e) => e.preventDefault()}
      style={{ position: "absolute", left, top: 0, width, height }}
    />
  );
}
