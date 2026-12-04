import { useRef, type ReactNode } from "react";
import { P } from "../render/tokens.ts";

export type DeviceButton = "top" | "middle" | "bottom";
export type Press = "short" | "long";

/** Held this long, a press is long (it fires while still held). Lab-only for now. */
export const LONG_PRESS_MS = 500;

/**
 * The device around the screen, quietly: a dark case with the screen inset, three buttons on
 * its right edge. Proportions from the board: the screen is 39 mm wide in a 46 mm case. The
 * Waveshare board has three side buttons (PWR, BOOT, KEY); their exact positions are not
 * documented in text, so top / middle / bottom sit evenly on one edge here (an assumption).
 *
 * Everything is in design units scaled by `unit` (CSS px per unit), so the same markup draws
 * the 480 px panel view and the real-size view.
 */
export function Device({
  unit,
  children,
  pressed,
  onButton,
}: {
  unit: number;
  children: ReactNode;
  /** Buttons shown pressed (held on the keyboard). */
  pressed?: ReadonlySet<DeviceButton>;
  onButton?: (button: DeviceButton, press: Press) => void;
}) {
  const { width, height, cornerRadius } = P.canvas;
  const mm = width / 39; // design units per millimetre
  const bezel = 3.5 * mm;
  const caseW = width + 2 * bezel;
  const caseH = height + 2 * bezel;
  const buttonH = 6 * mm;
  const buttonD = 1.1 * mm;
  const ys: Record<DeviceButton, number> = {
    top: caseH * 0.27,
    middle: caseH * 0.5,
    bottom: caseH * 0.73,
  };
  return (
    <div style={{ width: (caseW + buttonD) * unit, height: caseH * unit, flex: "none" }}>
      <div
        style={{
          position: "relative",
          width: caseW + buttonD,
          height: caseH,
          transform: `scale(${unit})`,
          transformOrigin: "0 0",
        }}
      >
        {(Object.keys(ys) as DeviceButton[]).map((b) => (
          <SideButton
            key={b}
            button={b}
            x={caseW - buttonD * 0.6}
            y={ys[b] - buttonH / 2}
            w={buttonD * 1.6}
            h={buttonH}
            down={pressed?.has(b) ?? false}
            onButton={onButton}
          />
        ))}
        <div
          className="device-case"
          style={{
            position: "absolute",
            inset: `0 ${buttonD}px 0 0`,
            borderRadius: cornerRadius + bezel,
          }}
        />
        <div style={{ position: "absolute", left: bezel, top: bezel }}>{children}</div>
      </div>
    </div>
  );
}

function SideButton({
  button,
  x,
  y,
  w,
  h,
  down,
  onButton,
}: {
  button: DeviceButton;
  x: number;
  y: number;
  w: number;
  h: number;
  down: boolean;
  onButton?: (button: DeviceButton, press: Press) => void;
}) {
  // A press is long once held for LONG_PRESS_MS: it fires then, and the release does nothing.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const release = (cancel: boolean) => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    if (!cancel && !fired.current) onButton?.(button, "short");
  };
  return (
    <button
      type="button"
      className={`device-button${down ? " down" : ""}`}
      title={`${button} button (hold for a long press)`}
      aria-label={`${button} button`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        fired.current = false;
        timer.current = setTimeout(() => {
          fired.current = true;
          onButton?.(button, "long");
        }, LONG_PRESS_MS);
      }}
      onPointerUp={() => release(false)}
      onPointerCancel={() => release(true)}
      style={{ position: "absolute", left: x, top: y, width: w, height: h, borderRadius: w / 2 }}
    />
  );
}
