import { Glyph } from "@openshrimp/lab/src/render/Glyph.tsx";
import type { ReactNode } from "react";
import type { IconKind } from "../hub/types.ts";

/**
 * The icons. Kinds the device has come from `glyphs.json` (drawn by the lab's `Glyph`); the
 * phone's own kinds (home, connection, settings, calendar, list, files) and the line icons are
 * round 6's (`r6-kit.cjs`, `r5b-boards.cjs`), on the same 24 grid. A kind icon is solid in the
 * ink with its cuts in the surface colour.
 */

const SCHEMA: Partial<Record<IconKind, string>> = {
  agent: "kindAgent",
  app: "kindApp",
  device: "kindDevice",
  mail: "kindMail",
  reminder: "kindReminder",
  timer: "kindTimer",
};

type Solid = (cut: string) => ReactNode;
const OWN: Partial<Record<IconKind, Solid>> = {
  home: (k) => (
    <>
      <path
        d="M12 3.4l8.4 7.2v8.6a1.4 1.4 0 0 1-1.4 1.4H5a1.4 1.4 0 0 1-1.4-1.4v-8.6z"
        fill="currentColor"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinejoin="round"
      />
      <rect x={9.6} y={13} width={4.8} height={8.6} rx={1.2} fill={k} />
    </>
  ),
  plug: (k) => (
    <>
      <rect x={7} y={1.4} width={3} height={6.4} rx={1.5} fill="currentColor" />
      <rect x={14} y={1.4} width={3} height={6.4} rx={1.5} fill="currentColor" />
      <path d="M4.6 6.8h14.8v4.6a7.4 7.4 0 0 1-14.8 0z" fill="currentColor" />
      <rect x={10.5} y={17} width={3} height={5.6} rx={1.5} fill="currentColor" />
      <circle cx={12} cy={11.6} r={2} fill={k} />
    </>
  ),
  settings: (k) => (
    <>
      <rect x={2.4} y={4.2} width={19.2} height={5.6} rx={2.8} fill="currentColor" />
      <rect x={2.4} y={14.2} width={19.2} height={5.6} rx={2.8} fill="currentColor" />
      <circle cx={15.6} cy={7} r={4.6} fill="currentColor" />
      <circle cx={8.4} cy={17} r={4.6} fill="currentColor" />
      <circle cx={15.6} cy={7} r={1.9} fill={k} />
      <circle cx={8.4} cy={17} r={1.9} fill={k} />
    </>
  ),
  calendar: (k) => (
    <>
      <rect x={2.8} y={4.2} width={18.4} height={17} rx={3.8} fill="currentColor" />
      <rect x={6.6} y={1.6} width={2.8} height={5.4} rx={1.4} fill="currentColor" />
      <rect x={14.6} y={1.6} width={2.8} height={5.4} rx={1.4} fill="currentColor" />
      <path d="M2.8 10.2h18.4" stroke={k} strokeWidth={2} />
      <rect x={7} y={13.2} width={4.4} height={4.4} rx={1.2} fill={k} />
    </>
  ),
  list: (k) => (
    <>
      <rect x={3.2} y={2.6} width={17.6} height={18.8} rx={3.8} fill="currentColor" />
      <path d="M7 8.2h10M7 12h10M7 15.8h6" stroke={k} strokeWidth={2.2} strokeLinecap="round" />
    </>
  ),
  page: (k) => (
    <>
      <path
        d="M4 4.4A2.8 2.8 0 0 1 6.8 1.6h7.4L20 7.4v12.2a2.8 2.8 0 0 1-2.8 2.8H6.8A2.8 2.8 0 0 1 4 19.6z"
        fill="currentColor"
      />
      <path d="M8 11.4h8M8 16h5" stroke={k} strokeWidth={2.2} strokeLinecap="round" />
    </>
  ),
  files: (k) => (
    <>
      <path
        d="M2.4 6.4a3 3 0 0 1 3-3h4.2l2.4 2.8h6.6a3 3 0 0 1 3 3v8.4a3 3 0 0 1-3 3H5.4a3 3 0 0 1-3-3z"
        fill="currentColor"
      />
      <path d="M6.4 11.4h11.2" stroke={k} strokeWidth={2.2} strokeLinecap="round" />
    </>
  ),
};

/** A kind icon in the current text colour; `cut` is the surface it sits on. */
export function KindIcon({
  kind,
  size,
  cut = "var(--bg)",
}: {
  kind: IconKind;
  size: number;
  cut?: string;
}) {
  const glyph = SCHEMA[kind];
  if (glyph)
    return (
      <Glyph
        name={glyph}
        colors={{ body: "currentColor", cut, eye: cut }}
        width={size}
        height={size}
        style={{ flex: "none", display: "block" }}
      />
    );
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      style={{ flex: "none", display: "block" }}
      aria-hidden="true"
    >
      {OWN[kind]?.(cut)}
    </svg>
  );
}

const LINE = {
  back: <path d="M15 5l-7 7 7 7" />,
  chev: <path d="M9 5l7 7-7 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="M4.5 12.5l5 5 10-11" />,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  refresh: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.8 3.4v4.4h-4.4" />,
  wifi: (
    <path d="M2.8 9.2a13 13 0 0 1 18.4 0M6.2 12.9a8.2 8.2 0 0 1 11.6 0M9.6 16.5a3.4 3.4 0 0 1 4.8 0M12 19.7v.1" />
  ),
  globe: (
    <>
      <circle cx={12} cy={12} r={8.5} />
      <path d="M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" />
      <circle cx={12} cy={12} r={2.8} />
    </>
  ),
  lock: (
    <>
      <rect x={5} y={10.5} width={14} height={10} rx={2.5} />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
    </>
  ),
};
export type LineIcon = keyof typeof LINE;

/** A line icon in the current text colour. */
export function Icon({
  name,
  size = 24,
  stroke = 2.6,
}: {
  name: LineIcon;
  size?: number;
  stroke?: number;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flex: "none", display: "block" }}
      aria-hidden="true"
    >
      {LINE[name]}
    </svg>
  );
}
