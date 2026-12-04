import { STEPS } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Board, scenario, useElapsed } from "./common.tsx";

/** R3Ladder: the four ladder scenarios' widgets at the five pane sizes. */
const COLUMNS = [
  { id: "ladder-timer", key: "pasta", title: "Timer", keeps: "Keeps value, label, bar, detail" },
  {
    id: "ladder-agent",
    key: "fix-auth",
    title: "Agent",
    keeps: "Keeps state, name, shrimp, detail",
  },
  {
    id: "ladder-checklist",
    key: "packing",
    title: "Checklist",
    keeps: "Keeps next item, count, label, rest",
  },
  {
    id: "ladder-temperature",
    key: "living-room",
    title: "Temperature",
    keeps: "Keeps value, label, detail",
  },
];

const ROW_LABEL: Record<string, string> = {
  full: "Full",
  half: "Half",
  third: "Third",
  quarter: "Quarter",
  strip: "Strip",
};

export function R3Ladder() {
  const elapsed = useElapsed();
  const cols = COLUMNS.map((c) => {
    const s = scenario(c.id);
    return { ...c, widget: s.widgets[c.key]!, start: Date.parse(s.start) };
  });
  return (
    <Board
      width={1340}
      eyebrow="ROUND 3 · WIDGET"
      title="Collapse ladder"
      lede="A widget is designed once. It declares what to keep, in order; the system shrinks the value and drops the rest."
      gap={36}
    >
      <div className="ladder">
        <div />
        {cols.map((c) => (
          <div key={c.id} className="ch">
            {c.title}
            <span className="block">{c.keeps}</span>
          </div>
        ))}
        {STEPS.map((step) => (
          <Row key={step.name} name={step.name} size={step.size} cols={cols} elapsed={elapsed} />
        ))}
      </div>
    </Board>
  );
}

function Row({
  name,
  size,
  cols,
  elapsed,
}: {
  name: string;
  size: number;
  cols: { id: string; widget: Parameters<typeof WidgetPane>[0]["widget"]; start: number }[];
  elapsed: number;
}) {
  return (
    <>
      <div className="rl">
        {ROW_LABEL[name]}
        <span className="block">{size} px</span>
      </div>
      {cols.map((c) => (
        <WidgetPane
          key={c.id}
          widget={c.widget}
          now={c.start + elapsed}
          size={{ w: 240, h: size }}
          corners={name === "strip" ? 12 : 18}
        />
      ))}
    </>
  );
}
