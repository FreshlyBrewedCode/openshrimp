import { useEffect, useRef, useState } from "react";
import { LONG_PRESS_MS, type DeviceButton, type Press } from "./Device.tsx";
import { onRelease, releaseOf, type HoldKind } from "./hold.ts";

/** Keyboard stand-ins for the three buttons; hold for a long press. */
const KEYS: Record<string, DeviceButton> = {
  ArrowUp: "top",
  Enter: "middle",
  ArrowRight: "middle",
  ArrowDown: "bottom",
};

/**
 * ↑ Enter ↓ press the device's three buttons; a press held for `LONG_PRESS_MS` fires as long,
 * while still held, except a put-away hold (`holdOf` says `release`, round 9), which is long on
 * its release after that. Returns the buttons held now, for drawing them pressed. `other` gets
 * every other key. Keys held live in a ref: the listeners are renewed on every render.
 */
export function useButtonKeys(
  onButton: (button: DeviceButton, press: Press) => void,
  other?: (e: KeyboardEvent) => void,
  onDown?: (button: DeviceButton) => void,
  onUp?: (button: DeviceButton) => void,
  holdOf?: (button: DeviceButton) => HoldKind,
): ReadonlySet<DeviceButton> {
  const [pressed, setPressed] = useState<ReadonlySet<DeviceButton>>(new Set());
  const held = useRef(
    new Map<
      string,
      { timer: ReturnType<typeof setTimeout>; fired: boolean; at: number; kind: HoldKind }
    >(),
  );
  useEffect(() => {
    const keys = held.current;
    return () => {
      for (const h of keys.values()) clearTimeout(h.timer);
      keys.clear();
    };
  }, []);
  useEffect(() => {
    const keys = held.current;
    // A key released outside the window may never send keyup. Cancel without acting.
    const cancel = () => {
      if (!keys.size) return;
      for (const [key, h] of keys) {
        clearTimeout(h.timer);
        onUp?.(KEYS[key]!);
      }
      keys.clear();
      setPressed(new Set());
    };
    const visibility = () => {
      if (document.hidden) cancel();
    };
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
      const b = KEYS[e.key];
      if (!b) return other?.(e);
      e.preventDefault();
      if (e.repeat || keys.has(e.key)) return;
      const h = {
        fired: false,
        at: performance.now(),
        kind: holdOf?.(b) ?? ("now" as HoldKind),
        timer: setTimeout(() => {
          h.fired = true;
          if (!onRelease(h.kind)) onButton(b, "long");
        }, LONG_PRESS_MS),
      };
      keys.set(e.key, h);
      onDown?.(b);
      setPressed((p) => new Set(p).add(b));
    };
    const up = (e: KeyboardEvent) => {
      const b = KEYS[e.key];
      const h = keys.get(e.key);
      if (!b || !h) return;
      clearTimeout(h.timer);
      keys.delete(e.key);
      if (onRelease(h.kind)) {
        const r = releaseOf({ button: b, at: h.at, kind: h.kind }, performance.now());
        if (r) onButton(b, r);
      } else if (!h.fired) onButton(b, "short");
      onUp?.(b);
      setPressed((p) => {
        const n = new Set(p);
        n.delete(b);
        return n;
      });
    };
    addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", visibility);
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => {
      removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", visibility);
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
    };
  });
  return pressed;
}
