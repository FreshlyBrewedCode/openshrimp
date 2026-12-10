import { Glyph } from "@openshrimp/lab/src/render/Glyph.tsx";
import { SceneView } from "@openshrimp/lab/src/sim/SceneView.tsx";
import { color } from "@openshrimp/schema";
import { useEffect, useState, type ReactNode } from "react";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import type { ShrimpScreen } from "../hub/types.ts";

/**
 * The shrimp's screen on the phone, drawn by the lab's renderer (the OS simulator's `SceneView`,
 * the same seam the simulator and Hub mode use), never a screenshot. At thumbnail size only on
 * Shrimps and the home stack, where it is the status (the user's change to round 6); the first
 * run's pictures of what a shrimp shows are drawings of the same kind.
 */

/** The device's 240 units in a `px` box, with the boards' bezel (`r6-kit.cjs` `mini`). */
function Bezel({ px, children }: { px: number; children: (scale: number) => ReactNode }) {
  const s = (px * 240) / 268;
  const z = s / 240;
  return (
    <div
      style={{
        width: px,
        height: px,
        flex: "none",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          width: s,
          height: s,
          borderRadius: 46 * z,
          overflow: "hidden",
          background: color("black"),
          boxShadow: `0 0 0 ${9 * z}px #0a0a0b, 0 0 0 ${13 * z}px #fbfbfb, 0 0 0 ${14 * z}px #bdbdbd`,
        }}
      >
        {children(z)}
      </div>
    </div>
  );
}

/** A screen (a scene and its widgets) at `px`, cut rather than moved (it is small). */
export function ScreenPicture({ screen, px }: { screen: ShrimpScreen | null; px: number }) {
  const now = useNow();
  return (
    <Bezel px={px}>
      {(z) =>
        screen ? (
          <SceneView
            scene={screen.scene}
            widgets={screen.widgets}
            now={now}
            time={now}
            reducedMotion
            scale={z}
          />
        ) : null
      }
    </Bezel>
  );
}

/** A shrimp's screen, live. */
export function Thumb({ shrimp, px, label }: { shrimp: string; px: number; label: string }) {
  const hub = useHub();
  const screen = useLive(hub.screen(shrimp));
  return (
    <figure aria-label={label} style={{ flex: "none" }}>
      <ScreenPicture screen={screen} px={px} />
    </figure>
  );
}

/** Something drawn in the device's units (the pairing screen of round 7), at `px`. */
export function DevicePicture({ px, children }: { px: number; children: ReactNode }) {
  return (
    <Bezel px={px}>
      {(z) => (
        <div
          style={{
            width: 240,
            height: 240,
            position: "relative",
            transform: `scale(${z})`,
            transformOrigin: "0 0",
          }}
        >
          {children}
        </div>
      )}
    </Bezel>
  );
}

/**
 * The shrimp rising at the bottom edge (round 5's stage), only in the first run and the
 * hand-over. `rise`: how much of it shows (0.6 up, 0 gone below the edge); a change moves it
 * in 640 ms (the device's rise), or cuts with reduced motion. `say`: its bubble, the screen's
 * headline in those frames.
 */
export function Stage({
  size,
  rise,
  say,
  small,
  headline,
}: {
  size: number;
  rise: number;
  say?: ReactNode;
  small?: boolean;
  /** The bubble is the screen's headline (the first run has no other). */
  headline?: boolean;
}) {
  // Rise from below the edge on arrival (a frame later, so the move shows); later changes of
  // `rise` move it the same way.
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const t = requestAnimationFrame(() => setArrived(true));
    return () => cancelAnimationFrame(t);
  }, []);
  const visible = arrived ? rise : 0;
  const box = Math.round(size * 0.6);
  const Bubble = headline ? "h1" : "p";
  return (
    <div className="stage" style={{ height: box + 200 }}>
      {say && (
        <Bubble
          className={`bubble${small ? " small" : ""}`}
          style={{ bottom: Math.round(size * rise) + 20 }}
          tabIndex={headline ? -1 : undefined}
        >
          {say}
        </Bubble>
      )}
      <div
        className="rise"
        style={{ width: size, height: box, marginLeft: -size / 2 }}
        aria-hidden="true"
      >
        <ShrimpGlyph size={size} offset={Math.round(size * (0.6 - visible))} />
      </div>
    </div>
  );
}

/** The shrimp of `glyphs.json`: orange, its eye black, as it rises on the device. */
function ShrimpGlyph({ size, offset }: { size: number; offset: number }) {
  const style = {
    position: "absolute" as const,
    left: 0,
    top: 0,
    transform: `translateY(${offset}px)`,
    transition: "transform 640ms cubic-bezier(0.65, 0, 0.2, 1)",
  };
  return (
    <div className="glyph" style={style}>
      <div style={{ position: "relative", width: size, height: size }}>
        <Glyph
          name="shrimp"
          colors={{ body: color("orange") }}
          width={size}
          height={size}
          style={{ position: "absolute" }}
        />
        <Glyph
          name="shrimpEyeOpen"
          colors={{ eye: color("black") }}
          width={size}
          height={size}
          style={{ position: "absolute" }}
        />
      </div>
    </div>
  );
}
