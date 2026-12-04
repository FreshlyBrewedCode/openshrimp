import { glyphs, type GlyphPart } from "@openshrimp/schema";
import type { CSSProperties } from "react";

/** Paints one glyph of `glyphs.json`, mapping its colour roles to the given colours. */
export function Glyph({
  name,
  colors,
  width,
  height,
  style,
}: {
  name: string;
  colors: Record<string, string>;
  width: number;
  height: number;
  style?: CSSProperties;
}) {
  const g = glyphs.glyphs[name];
  if (!g) return null;
  return (
    <svg
      viewBox={g.viewBox.join(" ")}
      width={width}
      height={height}
      style={style}
      aria-hidden="true"
      overflow="visible"
    >
      {g.parts.map((p, i) => (
        <Part key={i} part={p} colors={colors} />
      ))}
    </svg>
  );
}

function Part({ part, colors }: { part: GlyphPart; colors: Record<string, string> }) {
  const paint = {
    fill: part.fill ? (colors[part.fill] ?? "currentColor") : "none",
    stroke: part.stroke ? (colors[part.stroke] ?? "currentColor") : undefined,
    strokeWidth: part.width,
    strokeLinecap: part.cap,
    strokeLinejoin: part.join,
  };
  if ("arc" in part) {
    const [cx, cy, r, start, sweep] = part.arc;
    return (
      <circle
        cx={cx}
        cy={cy}
        r={r}
        pathLength={360}
        strokeDasharray={`${sweep} ${360 - sweep}`}
        transform={`rotate(${start} ${cx} ${cy})`}
        {...paint}
      />
    );
  }
  if ("circle" in part) {
    const [cx, cy, r] = part.circle;
    return <circle cx={cx} cy={cy} r={r} {...paint} />;
  }
  if ("rect" in part) {
    const [x, y, w, h, rx] = part.rect;
    return <rect x={x} y={y} width={w} height={h} rx={rx} {...paint} />;
  }
  return <path d={part.path} {...paint} />;
}
