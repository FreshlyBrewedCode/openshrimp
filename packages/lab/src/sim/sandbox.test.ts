import { expect, test } from "bun:test";
import { advance, put, sceneNow, send, startPlayback } from "./playback.ts";
import { agentWidget, SANDBOX, settledAsk } from "./sandbox.ts";

test("a hand-made ask, answered, settles as the hub settles an agent's (#94)", () => {
  const ask = agentWidget("openshrimp", "needs-you", 0);
  const spec = settledAsk(ask, "yes");
  const el = spec.elements as Record<string, { props: Record<string, unknown> }>;
  expect(el.widget!.props).toMatchObject({ status: "notice", mark: "check", kind: "agent" });
  expect(el.headline!.props.text).toBe("Yes");
  expect(el.detail!.props.text).toBe(
    (ask.elements as Record<string, { props: { text?: string } }>).headline!.props.text,
  );
  // Put with `quiet`: calm at once over the focused widget, no peek; a long left marks it seen.
  let pb = advance(startPlayback(SANDBOX), 0);
  pb = put(pb, "api", agentWidget("api", "working", 0));
  pb = put(pb, "openshrimp", spec, true);
  expect(pb.state.peek).toBeNull();
  expect(sceneNow(pb).panes.map((p) => p.surface)).toEqual(["grey", "black"]);
  pb = send(pb, { type: "button", button: "bottom", press: "short" });
  pb = send(pb, { type: "button", button: "top", press: "long" });
  expect(Object.keys(pb.widgets)).toEqual(["api"]);
});
