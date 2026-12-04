import {
  Board,
  Cell,
  DeviceFocus,
  DeviceStack,
  Missing,
  scenario,
  useElapsed,
  widget,
} from "./common.tsx";

/** R4Outcome: success and error. Widgets from the `outcomes` scenario, stacks built here. */
export function R4Outcome() {
  const elapsed = useElapsed();
  const s = scenario("outcomes");
  const now = Date.parse(s.start) + elapsed;
  const timer = scenario("handoff");
  const timerNow = Date.parse(timer.start) + elapsed;
  const pasta = timer.widgets.pasta!;
  const api = widget("notice", [
    ["Value", { text: "done" }],
    ["Result", { mark: "check" }],
    ["Label", { text: "api" }],
  ]);
  const apiHalf = widget("notice", [
    ["Value", { text: "Done" }],
    ["Result", { mark: "check" }],
    ["Label", { text: "API" }],
  ]);
  const web = widget("working", [
    ["Value", { text: "working" }],
    ["Label", { text: "web" }],
  ]);
  const docs = widget("needs-you", [
    ["Value", { text: "failed" }],
    ["Result", { mark: "cross" }],
    ["Label", { text: "docs" }],
  ]);
  const w = (k: string) => s.widgets[k]!;
  return (
    <Board
      width={992}
      eyebrow="ROUND 4 · OUTCOMES"
      title="Success and error"
      lede="No green, no red. The mark says what happened, the surface says how urgent it is, and the shrimp only turns up for the good endings."
      gap={44}
    >
      <div className="grid3" style={{ rowGap: 56 }}>
        <Cell title="Success" text="check, one word, one line" inline gap={24}>
          <DeviceFocus widget={w("sent")} now={now} />
        </Cell>
        <Cell title="Error" text="the cross is the only orange" inline gap={24}>
          <DeviceFocus widget={w("failed")} now={now} />
        </Cell>
        <Cell title="Error that needs you" text="orange surface, a choice" inline gap={24}>
          <DeviceFocus widget={w("deploy-failed")} now={now} />
        </Cell>
        <Cell title="Celebrate" text="happy shrimp, confetti, check" inline gap={24}>
          <DeviceFocus widget={w("merged")} now={now} />
        </Cell>
        <Cell title="Oops" text="optional, the shrimp goes pale" inline gap={24}>
          <Missing text="The pale “oops” shrimp is proposed, not a catalog state yet." />
        </Cell>
        <Cell title="Quiet success" text="news from the background, white" inline gap={24}>
          <DeviceFocus widget={w("quiet-done")} now={now} />
        </Cell>
        <Cell title="In a half" text="the disc sits before the value" inline gap={24}>
          <DeviceStack
            panes={[
              { widget: pasta, now: timerNow },
              { widget: apiHalf, now },
            ]}
          />
        </Cell>
        <Cell title="In strips" text="the disc drops, a bare mark stays" inline gap={24}>
          <DeviceStack
            panes={[
              { widget: pasta, now: timerNow },
              { widget: api, now },
              { widget: web, now },
              { widget: docs, now },
            ]}
          />
        </Cell>
        <Cell title="Steps, finished" text="the bar ends in the mark" inline gap={24}>
          <DeviceFocus widget={w("all-set")} now={now} />
        </Cell>
      </div>
    </Board>
  );
}
