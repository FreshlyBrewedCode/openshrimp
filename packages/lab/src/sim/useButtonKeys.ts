import { useEffect, useRef, useState } from "react";
import { LONG_PRESS_MS, type DeviceButton, type Press } from "./Device.tsx";

/** Keyboard stand-ins for the three buttons; hold for a long press. */
const KEYS: Record<string, DeviceButton> = {
  ArrowUp: "top",
  Enter: "middle",
  ArrowRight: "middle",
  ArrowDown: "bottom",
};

/**
 * ↑ Enter ↓ press the device's three buttons; a press held for `LONG_PRESS_MS` fires as long,
 * while still held. Returns the buttons held now, for drawing them pressed. `other` gets every
 * other key. Keys held live in a ref: the listeners are renewed on every render.
 */
export function useButtonKeys(
  onButton: (button: DeviceButton, press: Press) => void,
  other?: (e: KeyboardEvent) => void,
  onDown?: (button: DeviceButton) => void,
): ReadonlySet<DeviceButton> {
  const [pressed, setPressed] = useState<ReadonlySet<DeviceButton>>(new Set());
  const held = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; fired: boolean }>());
  useEffect(() => {
    const keys = held.current;
    const down = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest("input, select, textarea")) return;
      const b = KEYS[e.key];
      if (!b) return other?.(e);
      e.preventDefault();
      if (e.repeat || keys.has(e.key)) return;
      const h = {
        fired: false,
        timer: setTimeout(() => {
          h.fired = true;
          onButton(b, "long");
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
      if (!h.fired) onButton(b, "short");
      setPressed((p) => {
        const n = new Set(p);
        n.delete(b);
        return n;
      });
    };
    addEventListener("keydown", down);
    addEventListener("keyup", up);
    return () => {
      removeEventListener("keydown", down);
      removeEventListener("keyup", up);
    };
  });
  return pressed;
}
