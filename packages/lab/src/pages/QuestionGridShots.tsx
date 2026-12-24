// Standalone capture entry for the synthetic examples. Never mounted by the simulator.
import { createRoot } from "react-dom/client";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { LayoutPane, WidgetPane } from "../render/WidgetPane.tsx";
import { loadFonts } from "../render/fonts.ts";
import { layoutQuestionGrid, type GridAgent } from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { P } from "../render/tokens.ts";
import { cornersOf } from "../sim/frame.ts";
import examples from "./question-grid.json";

const agents = examples.agents as Record<string, GridAgent>;
type Example = (typeof examples.screens)[number][number];

function pane(p: Example, y: number) {
  const size = { w: P.canvas.width, h: p.h };
  const corners = cornersOf({ ...size, x: 0, y });
  if ("timer" in p) {
    return (
      <WidgetPane
        key={y}
        size={size}
        corners={corners}
        now={0}
        surface={p.timer === "calm2" ? "calm2" : "black"}
        widget={{
          schemaVersion: 2,
          root: "timer",
          elements: {
            timer: {
              type: "Widget",
              props: { kind: "timer", status: "calm" },
              children: ["value", "name"],
            },
            value: { type: "Value", props: { text: "12:40" } },
            name: { type: "Label", props: { text: "Pasta" } },
          },
        }}
      />
    );
  }
  const layout = layoutQuestionGrid(
    {
      project: p.project,
      agents: p.agents.map((id) => agents[id]!),
      pointer: "pointer" in p ? p.pointer : undefined,
    },
    size,
    { measure: canvasMeasure, corners },
  )!;
  return <LayoutPane key={y} layout={layout} size={size} corners={corners} />;
}

void loadFonts().then(() => {
  createRoot(document.getElementById("shots")!).render(
    <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 480px)", gap: 16, padding: 8 }}>
      {examples.screens.map((screen, i) => {
        let y = 0;
        return (
          <DeviceFrame key={i} scale={P.canvas.pixelScale} bezel={false}>
            <div style={{ display: "flex", flexDirection: "column", gap: P.paneGap }}>
              {screen.map((p) => {
                const element = pane(p, y);
                y += p.h + P.paneGap;
                return element;
              })}
            </div>
          </DeviceFrame>
        );
      })}
    </div>,
  );
});
