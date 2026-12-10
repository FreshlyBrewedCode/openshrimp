import type { CSSProperties, ReactNode } from "react";
import { color } from "@openshrimp/schema";
import { Glyph } from "../render/Glyph.tsx";
import { P } from "../render/tokens.ts";
import { canvasMeasure } from "../render/measure.ts";
import {
  CONFETTI,
  EMPTY_SIZE,
  MARK,
  MARK_TOP,
  QR_AT,
  QR_LARGE_AT,
  QR_PANE_H,
  dotsOf,
  emptyCentre,
  linesOf,
  qrModules,
  spaced,
  yours,
  type Card,
  type PairScreen,
} from "./splash.ts";

/**
 * The device's own moments in the simulator (#147), drawn from `splash.ts` at the positions of
 * `shrimp_core::splash` (`R7Build`): the title card, the pairing screens, the celebration, the
 * empty state's shrimp and the "Reconnecting" strip. In design units, inside the device's scaled
 * screen, like the overlay.
 */

const W = color("warmWhite");
const K = color("black");
const O = color("orange");
const DIM = color("dim");
const OFF = color("dimOnWhite");
const HALF = color("orangeHalf");

const screen: CSSProperties = {
  position: "absolute",
  left: 0,
  top: 0,
  width: P.canvas.width,
  height: P.canvas.height,
  borderRadius: P.canvas.cornerRadius,
  overflow: "hidden",
  pointerEvents: "none",
};

const font = (size: number, lh: number, weight: number) =>
  `${weight} ${size}px/${lh}px "Space Grotesk", sans-serif`;

/** A line of text, its box's top at `y`: left from `x`, right-aligned to `x`, or centred. */
function Text({
  children,
  x,
  y,
  size,
  lh,
  weight,
  fill,
  align = "left",
}: {
  children: string;
  x?: number;
  y: number;
  size: number;
  lh: number;
  weight: number;
  fill: string;
  align?: "left" | "right" | "center";
}) {
  if (!children) return null;
  const style: CSSProperties = {
    position: "absolute",
    top: y,
    font: font(size, lh, weight),
    letterSpacing: weight >= 700 && size >= 28 ? "-0.03em" : undefined,
    color: fill,
    whiteSpace: "pre",
  };
  if (align === "center") Object.assign(style, { left: 0, right: 0, textAlign: "center" });
  else if (align === "right")
    Object.assign(style, { right: P.canvas.width - x!, textAlign: "right" });
  else style.left = x;
  return <div style={style}>{children}</div>;
}

function At({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return <div style={{ position: "absolute", left: x, top: y, lineHeight: 0 }}>{children}</div>;
}

const width = (s: string, size: number, weight: number) => canvasMeasure(s, size, weight, 0);

/** The title card on its grid: the mark (88) at (76, 32), the word at 126, lines at 168 / 190. */
export function CardView({ card }: { card: Card }) {
  const turn = yours(card);
  const [fg, eye] = turn ? [K, O] : [O, K];
  const [a, b] = linesOf(card, (s) => width(s, 16, 500));
  const mx = 120 - MARK / 2;
  let mark: ReactNode;
  if (card.kind === "asleep") {
    // The sleeping shrimp in the dim grey, its eye a line, "z z" up to the right.
    mark = (
      <>
        <At x={mx} y={MARK_TOP}>
          <Glyph name="shrimp" colors={{ body: DIM }} width={MARK} height={MARK} />
        </At>
        <At x={mx} y={MARK_TOP}>
          <Glyph name="shrimpEyeAsleep" colors={{ eye: K }} width={MARK} height={MARK} />
        </At>
        <svg
          style={{ position: "absolute", left: mx, top: MARK_TOP, overflow: "visible" }}
          width={MARK}
          height={MARK}
          viewBox="0 0 100 100"
          aria-hidden="true"
        >
          <path
            d="M80 2h12l-12 13h12M99 -13h8l-8 9h8"
            fill="none"
            stroke={DIM}
            strokeWidth={3.2}
            strokeLinecap="square"
            strokeLinejoin="miter"
          />
        </svg>
      </>
    );
  } else if (card.kind === "low-battery") {
    const k = MARK / 24;
    mark = (
      <>
        <At x={mx} y={MARK_TOP}>
          <Glyph name="battery" colors={{ battery: W }} width={MARK} height={MARK} />
        </At>
        <div
          style={{
            position: "absolute",
            left: mx + 5 * k,
            top: MARK_TOP + 9.2 * k,
            width: 1.6 * k,
            height: 5.6 * k,
            borderRadius: 0.9 * k,
            background: W,
          }}
        />
      </>
    );
  } else {
    const b = 49;
    mark = (
      <>
        <At x={mx} y={MARK_TOP}>
          <Glyph name="shrimp" colors={{ body: fg }} width={MARK} height={MARK} />
        </At>
        <At x={mx} y={MARK_TOP}>
          <Glyph name="shrimpEyeOpen" colors={{ eye }} width={MARK} height={MARK} />
        </At>
        {card.kind === "too-old" && (
          <At x={mx + MARK + 19 - b} y={MARK_TOP + MARK + 3 - b}>
            <Glyph
              name="badgeWarning"
              colors={{ ring: K, badge: W, ink: K }}
              width={b}
              height={b}
            />
          </At>
        )}
      </>
    );
  }
  const dots = dotsOf(card);
  const turnOrNote = turn || card.kind === "too-old" || card.kind === "low-battery";
  return (
    <div style={{ ...screen, background: turn ? O : K }} data-splash={card.kind}>
      {mark}
      <Text y={126} size={36} lh={38} weight={700} fill={turn ? K : W} align="center">
        ShrimpOS
      </Text>
      {turnOrNote ? (
        <>
          <Text y={168} size={17} lh={22} weight={600} fill={turn ? K : W} align="center">
            {a}
          </Text>
          <Text
            y={190}
            size={14}
            lh={18}
            weight={turn ? 600 : 500}
            fill={turn ? K : DIM}
            align="center"
          >
            {b}
          </Text>
        </>
      ) : (
        <Text
          y={168}
          size={16}
          lh={22}
          weight={500}
          fill={card.kind === "connected" ? W : DIM}
          align="center"
        >
          {a}
        </Text>
      )}
      {dots > 0 &&
        [0, 1, 2].map((i) => (
          <div
            key={i}
            style={{
              position: "absolute",
              left: 100 + i * 16,
              top: 200,
              width: 8,
              height: 8,
              borderRadius: 4,
              background: i < dots ? W : OFF,
            }}
          />
        ))}
    </div>
  );
}

/** The QR code as crisp modules (`R7Build`: version 6, level M, whole pixels a module). */
function QrView({
  address,
  at,
}: {
  address: string;
  at: { x: number; y: number; module: number };
}) {
  const rows = qrModules(address);
  const n = rows.length;
  let d = "";
  rows.forEach((row, y) => {
    let x = 0;
    while (x < n) {
      if (!row[x]) {
        x++;
        continue;
      }
      let end = x;
      while (end < n && row[end]) end++;
      d += `M${x} ${y}h${end - x}v1h-${end - x}z`;
      x = end;
    }
  });
  const size = n * at.module;
  return (
    <svg
      data-qr={address}
      viewBox={`0 0 ${n} ${n}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      style={{ position: "absolute", left: at.x, top: at.y }}
      aria-label="The pairing QR code"
    >
      <path d={d} fill={K} />
    </svg>
  );
}

/** The device's icon (22) in a byline, "Pair", and the right side (dim). */
function Byline({ y, right }: { y: number; right: string }) {
  const room = 210 - 61 - width("Pair", 15, 600) - 8;
  const r = width(right, 14, 500) <= room ? right : "your hub";
  return (
    <>
      <At x={30} y={y}>
        <Glyph name="kindDevice" colors={{ body: W, cut: K }} width={22} height={22} />
      </At>
      <Text x={61} y={y + 1.5} size={15} lh={19} weight={600} fill={W}>
        Pair
      </Text>
      <Text x={210} y={y + 2} size={14} lh={18} weight={500} fill={DIM} align="right">
        {r}
      </Text>
    </>
  );
}

/** The outcome form's icon: the device at 56 from (30, `top`), the large badge at its lower right. */
function OutcomeIcon({ top, badge }: { top: number; badge: "cross" | "warning" }) {
  const core = 25;
  const ring = (core * 60) / 48;
  const d = (ring - core) / 2;
  const [x, y] = [30 + 56 + 9 - core - d, top + 56 + 7 - core - d];
  return (
    <>
      <At x={30} y={top}>
        <Glyph
          name="kindDevice"
          colors={{ body: badge === "cross" ? DIM : W, cut: K }}
          width={56}
          height={56}
        />
      </At>
      <At x={x} y={y}>
        <Glyph
          name={badge === "cross" ? "badgeCross" : "badgeWarning"}
          colors={{ ring: K, badge: badge === "cross" ? O : W, ink: K }}
          width={ring}
          height={ring}
        />
      </At>
    </>
  );
}

/** "Paired": seven confetti, the warm white disc with a check, the word, "with <hub>". */
export function Celebration({ hub }: { hub: string }) {
  const line = width(`with ${hub}`, 16, 500) <= 184 ? `with ${hub}` : "with your hub";
  return (
    <div style={{ ...screen, background: K }} data-splash="paired">
      {CONFETTI.map(([x, y, s, c, deg], i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: x,
            top: y,
            width: s,
            height: s,
            background: color(c),
            transform: `rotate(${deg}deg)`,
          }}
        />
      ))}
      <div
        style={{
          position: "absolute",
          left: 88,
          top: 52,
          width: 64,
          height: 64,
          borderRadius: 32,
          background: W,
        }}
      />
      <At x={120 - 40.5 / 2} y={84 - 40.5 / 2 + 1}>
        <Glyph name="markCheck" colors={{ mark: K }} width={40.5} height={40.5} />
      </At>
      <Text y={126} size={36} lh={38} weight={700} fill={W} align="center">
        Paired
      </Text>
      <Text y={164} size={16} lh={22} weight={500} fill={DIM} align="center">
        {line}
      </Text>
    </div>
  );
}

/** A pairing screen (`R7Pair`, P2 and the flow around it). */
export function PairView({ screen: s }: { screen: PairScreen }) {
  switch (s.kind) {
    case "code":
      return (
        <div style={{ ...screen, background: K }} data-splash="code">
          <div
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: 240,
              height: QR_PANE_H,
              background: W,
            }}
          />
          <QrView address={s.address} at={QR_AT} />
          <Byline y={159} right={s.right} />
          <Text x={30} y={183} size={40} lh={42} weight={700} fill={W}>
            {spaced(s.code)}
          </Text>
        </div>
      );
    case "large":
      return (
        <div style={{ ...screen, background: W }} data-splash="code-larger">
          <QrView address={s.address} at={QR_LARGE_AT} />
        </div>
      );
    case "checking":
      return (
        <div style={{ ...screen, background: K }} data-splash="checking">
          <Byline y={54} right={s.hub} />
          <Text x={30} y={86} size={36} lh={38} weight={700} fill={W}>
            Checking
          </Text>
          <Text x={30} y={124} size={36} lh={38} weight={700} fill={W}>
            the code
          </Text>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                left: 30 + i * 19,
                top: 176,
                width: 10,
                height: 10,
                borderRadius: 5,
                background: i === 1 ? W : OFF,
              }}
            />
          ))}
        </div>
      );
    case "wrong": {
      const n = Math.min(3, Math.max(1, s.n));
      return (
        <div style={{ ...screen, background: K }} data-splash="wrong">
          <OutcomeIcon top={44} badge="cross" />
          <Text x={30} y={111} size={15} lh={19} weight={600} fill={W}>
            Pair
          </Text>
          <Text x={210} y={111.5} size={14} lh={18} weight={500} fill={DIM} align="right">
            {`${n} of 3`}
          </Text>
          <Text x={30} y={133} size={36} lh={38} weight={700} fill={W}>
            Wrong code
          </Text>
          <Text x={30} y={174} size={16} lh={22} weight={500} fill={DIM}>
            {n < 3 ? "A new code follows" : "That was the third"}
          </Text>
        </div>
      );
    }
    case "paused":
      return (
        <div style={{ ...screen, background: K }} data-splash="paused">
          <OutcomeIcon top={30} badge="cross" />
          <Text x={30} y={97} size={15} lh={19} weight={600} fill={W}>
            Pair
          </Text>
          <Text x={210} y={97.5} size={14} lh={18} weight={500} fill={DIM} align="right">
            3 of 3
          </Text>
          <Text x={30} y={119} size={28} lh={29} weight={700} fill={W}>
            Pairing
          </Text>
          <Text x={30} y={148} size={28} lh={29} weight={700} fill={W}>
            paused
          </Text>
          <Text x={30} y={180} size={16} lh={22} weight={500} fill={DIM}>
            Press or tap to retry
          </Text>
        </div>
      );
    case "cant-verify": {
      const room = 180 - width("retrying", 14, 500) - 8;
      const alone = width(s.hub, 15, 600) > room;
      const hub = alone && width(s.hub, 15, 600) > 180 ? "Your hub" : s.hub;
      return (
        <div style={{ ...screen, background: K }} data-splash="cant-verify">
          <OutcomeIcon top={30} badge="warning" />
          <Text x={30} y={97} size={15} lh={19} weight={600} fill={W}>
            {hub}
          </Text>
          {(!alone || hub === "Your hub") && (
            <Text x={210} y={97.5} size={14} lh={18} weight={500} fill={DIM} align="right">
              retrying
            </Text>
          )}
          <Text x={30} y={119} size={28} lh={29} weight={700} fill={W}>
            Can’t verify
          </Text>
          <Text x={30} y={148} size={28} lh={29} weight={700} fill={W}>
            the hub
          </Text>
          {[OFF, W, OFF].map((c, i) => (
            <div
              key={i}
              style={{
                position: "absolute",
                left: 30 + i * 7,
                top: 191,
                width: 5,
                height: 5,
                borderRadius: 2.5,
                background: c,
              }}
            />
          ))}
          <Text x={56} y={185} size={14} lh={18} weight={600} fill={W}>
            This shrimp
          </Text>
        </div>
      );
    }
    case "paired":
      return <Celebration hub={s.hub} />;
  }
}

/** The empty state's shrimp (E1): 36 in the orange at half strength, its eye black. */
export function EmptyMark({ step }: { step: number }) {
  const [cx, cy] = emptyCentre(step);
  return (
    <div
      data-empty={step}
      style={{
        position: "absolute",
        left: cx - EMPTY_SIZE / 2,
        top: cy - EMPTY_SIZE / 2,
        lineHeight: 0,
      }}
    >
      <Glyph
        name="kindAgent"
        colors={{ body: HALF, cut: K }}
        width={EMPTY_SIZE}
        height={EMPTY_SIZE}
      />
    </div>
  );
}

/** The "Reconnecting" strip over the last scene while the hub is away (34 at the bottom edge). */
export function Strip({ hub }: { hub: string | null }) {
  return (
    <div style={{ ...screen }} data-strip="reconnecting">
      <div
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 34, background: K }}
      />
      <At x={30} y={240 - 34 + 6}>
        <Glyph name="kindDevice" colors={{ body: W, cut: K }} width={22} height={22} />
      </At>
      <Text x={61} y={240 - 34 + 7.5} size={15} lh={19} weight={600} fill={W}>
        Reconnecting
      </Text>
      {hub && (
        <Text x={210} y={240 - 34 + 8} size={14} lh={18} weight={500} fill={DIM} align="right">
          {hub}
        </Text>
      )}
    </div>
  );
}
