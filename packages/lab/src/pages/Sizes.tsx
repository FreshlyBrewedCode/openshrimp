import type { ElementType, WidgetSpec } from "@openshrimp/schema";
import { STEPS } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { widget } from "./common.tsx";

/**
 * Every element at the five pane sizes, each in a small widget that gives it context. Not a
 * board: the lab's own check that every element collapses as the drop table says.
 */
const T0 = Date.parse("2026-12-04T18:00:00Z");

const ROWS: { type: ElementType | "Mark"; name?: string; widget: WidgetSpec }[] = [
  {
    type: "Label",
    widget: widget("calm", [
      ["Value", { text: "21.5" }],
      ["Label", { text: "Living room" }],
    ]),
  },
  {
    type: "Headline",
    widget: widget(
      "working",
      [
        ["Headline", { text: "Fixing the login redirect" }],
        ["Label", { text: "shrimp-firmware" }],
        ["Detail", { text: "Edit · auth/redirect.ts" }],
      ],
      undefined,
      { kind: "agent", since: { $elapsed: "2026-12-04T17:57:46Z" } },
    ),
  },
  {
    type: "Value",
    widget: widget("calm", [["Value", { text: { $countdown: "2026-12-04T18:12:40Z" } }]]),
  },
  {
    type: "Unit",
    widget: widget("calm", [
      ["Value", { text: "18" }],
      ["Unit", { text: "min" }],
      ["Label", { text: "Bus" }],
    ]),
  },
  {
    type: "Detail",
    widget: widget("calm", [
      ["Value", { text: "21.5" }],
      ["Label", { text: "Living room" }],
      ["Detail", { text: "Heating to 22°" }],
    ]),
  },
  {
    type: "Bar",
    widget: widget("calm", [
      ["Value", { text: { $countdown: "2026-12-04T18:12:40Z" } }],
      ["Label", { text: "Pasta" }],
      [
        "Bar",
        {
          value: { $progress: "2026-12-04T17:52:40Z", to: "2026-12-04T18:12:40Z", remaining: true },
        },
      ],
    ]),
  },
  {
    type: "EdgeGauge",
    widget: widget("calm", [
      ["Value", { text: "62%" }],
      ["Label", { text: "Battery" }],
      ["EdgeGauge", { value: 0.62 }],
    ]),
  },
  {
    type: "Steps",
    widget: widget("calm", [
      ["Value", { text: "Deploy" }],
      ["Steps", { count: 5, done: 3 }],
      ["Label", { text: "Release" }],
    ]),
  },
  {
    type: "List",
    widget: widget("calm", [
      [
        "List",
        {
          rows: [
            { text: "Passport", state: "done" },
            { text: "Charger", state: "done" },
            { text: "Keys", state: "current" },
            { text: "Tickets", state: "todo" },
          ],
        },
      ],
      ["Value", { text: "2/4" }],
      ["Label", { text: "Packing" }],
    ]),
  },
  {
    // An assistant's todo list (#95): the headline first, as the guide says, the list after it.
    type: "List",
    name: "List + Headline",
    widget: widget("calm", [
      ["Headline", { text: "1 of 3 done" }],
      [
        "List",
        {
          rows: [
            { text: "Book the dentist", state: "done" },
            { text: "Pay the rent", state: "todo" },
            { text: "Water the plants", state: "todo" },
          ],
        },
      ],
      ["Label", { text: "Todo" }],
    ]),
  },
  {
    type: "Toggle",
    widget: widget("calm", [
      ["Toggle", { on: true }],
      ["Label", { text: "Desk lamp" }],
    ]),
  },
  {
    type: "Choice",
    widget: widget(
      "needs-you",
      [
        ["Headline", { text: "Push to main?" }],
        [
          "Choice",
          {
            options: [
              { label: "No", value: "no" },
              { label: "Yes", value: "yes" },
            ],
          },
        ],
        ["Label", { text: "fix-auth" }],
      ],
      undefined,
      { kind: "agent", since: "1m" },
    ),
  },
  {
    type: "Trend",
    widget: widget("calm", [
      ["Value", { text: "42" }],
      ["Label", { text: "Load" }],
      ["Trend", { values: [20, 26, 18, 34, 52, 40, 28, 24, 30], highlight: 4 }],
    ]),
  },
  {
    type: "Mark",
    widget: widget(
      "notice",
      [
        ["Headline", { text: "Tests pass" }],
        ["Label", { text: "api" }],
        ["Detail", { text: "12 files changed" }],
      ],
      undefined,
      { kind: "agent", mark: "check", since: "now" },
    ),
  },
  {
    type: "Celebrate",
    widget: widget("calm", [
      ["Headline", { text: "Merged" }],
      ["Celebrate", {}],
      ["Detail", { text: "#482 fix auth" }],
    ]),
  },
  {
    type: "ScanCode",
    widget: widget(
      "calm",
      [
        ["ScanCode", { data: "openshrimp://pair/7K2-94Q" }],
        ["Label", { text: "Scan to pair" }],
      ],
      "white",
    ),
  },
  {
    type: "ShortCode",
    widget: widget("calm", [
      ["ShortCode", { code: "4815" }],
      ["Label", { text: "Same on your phone?" }],
    ]),
  },
  {
    type: "Handoff",
    widget: widget("calm", [
      ["Headline", { text: "Reviewing on your phone" }],
      ["Handoff", {}],
      ["Label", { text: "docs" }],
    ]),
  },
  {
    type: "PhoneOption",
    widget: widget("needs-you", [
      ["Headline", { text: "Review 12 changed files?" }],
      [
        "PhoneOption",
        {
          options: [
            { label: "Later", value: "later" },
            { label: "Phone", value: "phone", phone: true },
          ],
        },
      ],
      ["Label", { text: "docs" }],
    ]),
  },
];

export function Sizes() {
  return (
    <div className="board" style={{ maxWidth: 1500, gap: 28 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="eyebrow">LAB · COLLAPSE</div>
        <h1>Every element, five sizes</h1>
        <p>
          Each element in a small widget, at full, half, third, quarter and strip. The drop table
          and the space left decide.
        </p>
      </div>
      {ROWS.map((r) => (
        <div key={r.name ?? r.type} className="sizes-row">
          <div className="rl">{r.name ?? r.type}</div>
          {STEPS.map((s) => (
            <WidgetPane
              key={s.name}
              widget={r.widget}
              now={T0}
              size={{ w: 240, h: s.size }}
              corners={s.name === "strip" ? 12 : 18}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
