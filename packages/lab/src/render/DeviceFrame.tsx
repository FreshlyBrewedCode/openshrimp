import type { ReactNode } from "react";
import { P } from "./tokens.ts";

/**
 * The device's screen: the profile's canvas (240 × 240 design units, 46-unit corner radius),
 * scaled, with the bezel the boards draw around it. Children are placed in design units.
 */
export function DeviceFrame({
  children,
  scale = 1,
  bezel = true,
  background = "#000000",
}: {
  children: ReactNode;
  scale?: number;
  bezel?: boolean;
  background?: string;
}) {
  const { width, height, cornerRadius } = P.canvas;
  return (
    <div style={{ width: width * scale, height: height * scale, flex: "none" }}>
      <div
        style={{
          width,
          height,
          position: "relative",
          overflow: "hidden",
          borderRadius: cornerRadius,
          background,
          transform: scale === 1 ? undefined : `scale(${scale})`,
          transformOrigin: "0 0",
          boxShadow: bezel
            ? "0 0 0 9px #0a0a0b, 0 0 0 13px #fbfbfb, 0 0 0 14px #bdbdbd"
            : undefined,
        }}
      >
        {children}
      </div>
    </div>
  );
}
