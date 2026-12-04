import type { Define, Scene } from "@openshrimp/protocol";

/** Compiled widgets and scenes as the hub sends them, for the device tests. */

export const agentDefine = (id = "w1", rev = 0, over: Partial<Define> = {}): Define => ({
  t: "define",
  id,
  rev,
  status: "working",
  elements: [
    { key: "state", type: "Value", props: { text: "Working" } },
    { key: "name", type: "Label", props: { text: "fix-auth" } },
    { key: "shrimp", type: "Shrimp", props: { state: "working" } },
    {
      key: "detail",
      type: "Detail",
      props: { text: ["npm test", { $elapsed: "2026-12-04T09:00:00Z" }] },
    },
  ],
  ...over,
});

export const askDefine = (id = "ask1"): Define => ({
  t: "define",
  id,
  rev: 0,
  status: "needs-you",
  elements: [
    { key: "question", type: "Value", props: { text: "Push to main?", short: "asks" } },
    { key: "name", type: "Label", props: { text: "openshrimp" } },
    {
      key: "choice",
      type: "Choice",
      props: {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      },
    },
  ],
});

export const toggleDefine = (id = "t1"): Define => ({
  t: "define",
  id,
  rev: 0,
  status: "calm",
  elements: [
    { key: "name", type: "Label", props: { text: "Lights" } },
    { key: "switch", type: "Toggle", props: { on: false } },
  ],
});

export const focusScene = (widget: string, surface: "grey" | "orange" = "grey"): Scene => ({
  profile: "square-240",
  layout: "focus",
  panes: [{ widget, size: "full", length: 240, surface }],
});
