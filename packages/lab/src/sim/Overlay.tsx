import { Glyph } from "../render/Glyph.tsx";
import { P } from "../render/tokens.ts";
import { O, OVERLAY_COLORS, overlayDraws, shows, type OverlayState } from "./overlay.ts";

/**
 * The shrimp overlay over the simulator's screen (#118), drawn from `overlayDraws`: the same
 * draws, in the same order, as the device's `shrimp_core::overlay::push`. The dim is a black
 * layer at half: over opaque pixels that is every colour at half, what the device does by
 * changing the scene's colours (no blending there).
 *
 * In design units, inside the device's scaled screen.
 */
export function Overlay({ overlay, now }: { overlay: OverlayState; now: number }) {
  if (!shows(overlay, now)) return null;
  const { width, height, cornerRadius } = P.canvas;
  const { K, W, ORANGE } = OVERLAY_COLORS;
  return (
    <div
      className="shrimp-overlay"
      data-talk={overlay.talk.state}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height,
        borderRadius: cornerRadius,
        overflow: "hidden",
        pointerEvents: "none",
      }}
    >
      <div style={{ position: "absolute", inset: 0, background: K, opacity: 1 - O.dim }} />
      {overlayDraws(overlay, now).map((d, i) => {
        switch (d.kind) {
          case "glyph":
            return (
              <Glyph
                key={i}
                name={d.glyph}
                colors={
                  d.glyph === "assistant"
                    ? { body: ORANGE }
                    : d.glyph === "mic"
                      ? { mic: d.color ?? K }
                      : d.glyph === "markCheck"
                        ? { mark: K }
                        : d.glyph === "holdBack"
                          ? { back: d.color ?? K }
                          : { ring: K, fill: d.color ?? W }
                }
                width={d.size}
                height={d.size}
                style={{ position: "absolute", left: d.x, top: d.y }}
              />
            );
          case "rect":
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: d.x,
                  top: d.y,
                  width: d.w,
                  height: d.h,
                  borderRadius: d.r,
                  background: d.fill,
                }}
              />
            );
          case "stroke":
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: d.x,
                  top: d.y,
                  width: d.w,
                  height: d.h,
                  borderRadius: d.r,
                  boxSizing: "border-box",
                  border: `${d.width}px solid ${d.color ?? W}`,
                }}
              />
            );
          case "text":
            return (
              <div
                key={i}
                style={{
                  position: "absolute",
                  left: d.x,
                  top: d.y,
                  height: d.lineHeight,
                  font: `600 ${d.size}px/${d.lineHeight}px "Space Grotesk", sans-serif`,
                  color: d.color,
                  whiteSpace: "pre",
                }}
              >
                {d.text}
              </div>
            );
        }
      })}
    </div>
  );
}
