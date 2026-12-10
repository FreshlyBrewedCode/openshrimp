import type { CSSProperties } from "react";
import { color } from "@openshrimp/schema";
import type { PairingView } from "../device/state.ts";
import { P } from "../render/tokens.ts";

/**
 * The simulator's pairing screens (#125; ADR 0010, "What each side shows"): plain, in the
 * device's language: black, warm white, the dim grey for the line under it, Space Grotesk, one
 * hero. The six digits are the hero of the code screen. The real look (the QR code, the
 * celebration) belongs to the splash-screen round; the board's screens come with the firmware
 * task. Drawn over the screen in design units, like the overlay.
 */

const W = color("warmWhite");
const DIM = color("dim");
const K = color("black");
const PAD = P.padding.x;

/** `481516` → `481 516`, as the device shows it (ADR 0010). */
export const spaced = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

/** What one pairing step shows: a small line above, the hero, a line below. */
export function pairingLines(
  p: PairingView,
  now: number,
): { above?: string; hero: string; heroSize: number; below?: string; code?: boolean } {
  switch (p.step) {
    case "looking":
      return {
        hero: "Looking for a hub",
        heroSize: 28,
        below: "On your hub, run\nopenshrimp device pair",
      };
    case "code":
      return {
        above: p.hub,
        hero: spaced(p.code),
        heroSize: 44,
        below: "Type this on your hub",
        code: true,
      };
    case "checking":
      return { above: p.hub, hero: "Checking…", heroSize: 28 };
    case "paired":
      return { above: p.hub, hero: "Paired", heroSize: 44, below: `as ${p.name}` };
    case "failed": {
      const s = Math.max(1, Math.ceil((p.until - now) / 1000));
      return { hero: "Pairing failed", heroSize: 28, below: `A new code in ${s} s` };
    }
    case "stopped":
      return { hero: "Pairing failed", heroSize: 28, below: "Press to try again" };
    case "cant-verify":
      return {
        above: p.hub,
        hero: "Can't verify the hub",
        heroSize: 28,
        below: "Forget hub to pair again",
      };
  }
}

export function PairingScreen({ pairing, now }: { pairing: PairingView; now: number }) {
  const { width, height, cornerRadius } = P.canvas;
  const l = pairingLines(pairing, now);
  const line: CSSProperties = {
    font: `600 15px/1.25 "Space Grotesk", sans-serif`,
    color: DIM,
    textAlign: "center",
    whiteSpace: "pre-line",
  };
  return (
    <div
      className="pairing-screen"
      data-step={pairing.step}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height,
        borderRadius: cornerRadius,
        overflow: "hidden",
        background: K,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
        padding: `0 ${PAD}px`,
        boxSizing: "border-box",
        pointerEvents: "none",
      }}
    >
      {l.above && <div style={line}>{l.above}</div>}
      <div
        style={{
          font: `700 ${l.heroSize}px/1.05 "Space Grotesk", sans-serif`,
          letterSpacing: l.code ? "0.02em" : "-0.03em",
          fontVariantNumeric: "tabular-nums",
          color: W,
          textAlign: "center",
          whiteSpace: l.code ? "pre" : "normal",
        }}
      >
        {l.hero}
      </div>
      {l.below && <div style={line}>{l.below}</div>}
    </div>
  );
}
