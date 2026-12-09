import type { PaneName, WidgetSpec } from "@openshrimp/schema";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Board, Cell, scenarioWidget, useElapsed, widget } from "./common.tsx";

/** The catalog boards (R3Elements, R4Elements): each element alone in a 240 × 104 card. */

interface Item {
  title: string;
  text: string;
  widget: WidgetSpec;
  /** The step whose rules the card shows (a 104-unit card sits between third and half). */
  step: PaneName;
  now?: number;
}

const CARD = { w: 240, h: 104 };
/** Clock for the cards without time values. */
const T0 = Date.parse("2026-12-04T18:00:00Z");

function Catalog({ items, now }: { items: Item[]; now: number }) {
  return (
    <div className="grid3" style={{ rowGap: 36 }}>
      {items.map((it) => (
        <Cell key={it.title} title={it.title} text={it.text}>
          <WidgetPane
            widget={it.widget}
            size={CARD}
            now={it.now ?? now}
            step={it.step}
            corners={18}
          />
        </Cell>
      ))}
    </div>
  );
}

export function R3Elements() {
  const elapsed = useElapsed();
  const timer = scenarioWidget("ladder-timer", "pasta");
  const items: Item[] = [
    {
      title: "Label",
      text: "The byline's name beside the kind icon, cut last",
      step: "full",
      widget: widget("calm", [["Label", { text: "Pasta" }]], undefined, { kind: "timer" }),
    },
    {
      title: "Headline",
      text: "A phrase in plain words. Steps down, cut last, never drops",
      step: "half",
      widget: widget(
        "working",
        [
          ["Headline", { text: "Fixing the login redirect" }],
          ["Label", { text: "api" }],
        ],
        undefined,
        { kind: "agent", since: "2m" },
      ),
    },
    {
      title: "Value",
      text: "Number, time or one word. Never drops, only scales",
      step: "half",
      widget: widget("calm", [["Value", { text: { $countdown: "2026-12-04T18:12:40Z" } }]]),
      now: timer.start + elapsed,
    },
    {
      title: "Unit",
      text: "Rides on the value, drops at the strip",
      step: "half",
      widget: widget("calm", [
        ["Value", { text: "18" }],
        ["Unit", { text: "min" }],
      ]),
    },
    {
      title: "Detail",
      text: "One dim line. Full screen only",
      step: "full",
      widget: widget("calm", [
        ["Detail", { text: "Heating to 22°" }],
        ["Detail", { text: ["10:30", "Room 4"] }],
      ]),
    },
    {
      title: "Bar",
      text: "Thins at a third, becomes the bottom edge below",
      step: "half",
      widget: widget("calm", [["Bar", { value: 0.62 }]]),
    },
    {
      title: "Edge gauge",
      text: "The screen border. Full screen only",
      step: "full",
      widget: widget("calm", [["EdgeGauge", { value: 0.62 }]]),
    },
    {
      title: "Steps",
      text: "Up to seven segments. Drops below a third",
      step: "half",
      widget: widget("calm", [["Steps", { count: 5, done: 3 }]]),
    },
    {
      title: "List row",
      text: "Four at full, two at half, the next one below",
      step: "half",
      widget: widget("calm", [
        [
          "List",
          {
            rows: [
              { text: "Passport", state: "done" },
              { text: "Keys", state: "current" },
            ],
          },
        ],
      ]),
    },
    {
      title: "Toggle",
      text: "Becomes the words on or off below a half",
      step: "half",
      widget: widget("calm", [["Toggle", { on: true }]]),
    },
    {
      title: "Choice",
      text: "Two buttons. Down to a third; a long press of left or right answers",
      step: "half",
      widget: widget("calm", [
        [
          "Choice",
          {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        ],
      ]),
    },
    {
      title: "Trend",
      text: "Up to twelve bars. Full and half only",
      step: "half",
      widget: widget("calm", [
        ["Trend", { values: [20, 26, 18, 34, 52, 40, 28, 24, 30], highlight: 4 }],
      ]),
    },
  ];
  return (
    <Board
      width={992}
      eyebrow="ROUND 3 · CATALOG"
      title="Element catalog"
      lede="The twelve parts a generated widget may use, each with the size at which it drops out."
    >
      <Catalog items={items} now={T0} />
    </Board>
  );
}

export function R4Elements() {
  const items: Item[] = [
    {
      title: "Mark",
      text: "A badge on the kind icon (on the root, not an element)",
      step: "half",
      widget: widget(
        "notice",
        [
          ["Headline", { text: "Tests pass" }],
          ["Label", { text: "api" }],
        ],
        undefined,
        { kind: "agent", mark: "check", since: "now" },
      ),
    },
    {
      title: "Celebrate",
      text: "Happy shrimp and confetti. Full screen only, to end a flow",
      step: "full",
      widget: widget("calm", [["Celebrate", {}]], undefined, { kind: "agent" }),
    },
    {
      title: "Code to scan",
      text: "Always black on white. Full screen only",
      step: "full",
      widget: widget(
        "calm",
        [
          ["ScanCode", { data: "OPENSHRIMP://PR/482" }],
          ["Label", { text: "Scan to open" }],
        ],
        "white",
      ),
    },
    {
      title: "Short code",
      text: "Up to six characters to compare. Full and half only",
      step: "half",
      widget: widget("calm", [["ShortCode", { code: "4815" }]]),
    },
    {
      title: "Handoff",
      text: "The step lives on the phone. A phone mark below a half",
      step: "half",
      widget: widget("calm", [["Handoff", {}]]),
    },
    {
      title: "Phone option",
      text: "Either choice button can send the step to the phone",
      step: "half",
      widget: widget("calm", [
        [
          "PhoneOption",
          {
            options: [
              { label: "Later", value: "later" },
              { label: "Phone", value: "phone", phone: true },
            ],
          },
        ],
      ]),
    },
  ];
  return (
    <Board
      width={992}
      eyebrow="ROUND 4 · CATALOG"
      title="Catalog additions"
      lede="Six parts on top of the twelve from round 3, each with the size at which it drops out."
    >
      <Catalog items={items} now={T0} />
    </Board>
  );
}
