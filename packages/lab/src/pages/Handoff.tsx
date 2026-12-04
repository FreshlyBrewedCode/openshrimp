import { Board, Cell, DeviceFocus, DeviceStack, scenario, useElapsed, widget } from "./common.tsx";

/** R4Handoff: pairing and handing a step to the phone, from the `pairing` and `handoff` scenarios. */
export function R4Handoff() {
  const elapsed = useElapsed();
  const pairing = scenario("pairing");
  const handoff = scenario("handoff");
  const temp = scenario("ladder-temperature");
  const pNow = Date.parse(pairing.start) + elapsed;
  const hNow = Date.parse(handoff.start) + elapsed;
  const tNow = Date.parse(temp.start) + elapsed;
  const p = (k: string) => pairing.widgets[k]!;
  const h = (k: string) => handoff.widgets[k]!;
  const link = widget(
    "calm",
    [
      ["ScanCode", { data: "OPENSHRIMP://PR/482" }],
      ["Value", { text: "PR 482" }],
      ["Label", { text: "Scan to open" }],
    ],
    "white",
  );
  return (
    <Board
      width={992}
      eyebrow="ROUND 4 · HANDOFF"
      title="Hand off to the phone"
      lede="Pair once with a code. After that, anything too fiddly for a square inch moves to the companion app and the answer comes back here."
      gap={44}
    >
      <div className="grid3" style={{ rowGap: 56 }}>
        <Cell title="Pair 1" text="the screen turns white for the code" inline gap={24}>
          <DeviceFocus widget={p("pair-scan")} now={pNow} />
        </Cell>
        <Cell title="Pair 2" text="a short code to compare" inline gap={24}>
          <DeviceFocus widget={p("pair-compare")} now={pNow} />
        </Cell>
        <Cell title="Pair 3" text="the flow ends in the celebration" inline gap={24}>
          <DeviceFocus widget={p("paired")} now={pNow} />
        </Cell>
        <Cell title="Offer" text="one of the two buttons is the phone" inline gap={24}>
          <DeviceFocus widget={h("offer")} now={hNow} />
        </Cell>
        <Cell title="Handed off" text="calm and black while you are away" inline gap={24}>
          <DeviceFocus widget={h("handed-off")} now={hNow} />
        </Cell>
        <Cell title="Back" text="the answer returns as a result" inline gap={24}>
          <DeviceFocus widget={h("approved")} now={hNow} />
        </Cell>
        <Cell title="In a stack" text="the phone mark replaces the glyph" inline gap={24}>
          <DeviceStack
            panes={[
              { widget: h("pasta"), now: hNow },
              { widget: h("handed-off"), now: hNow, surface: "calm2" },
              { widget: temp.widgets["living-room"]!, now: tNow },
            ]}
          />
        </Cell>
        <Cell title="Peek" text="a handoff can arrive as a strip" inline gap={24}>
          <DeviceStack
            gap={0}
            panes={[
              { widget: h("pasta"), now: hNow, h: 190 },
              { widget: h("handed-off"), now: hNow, h: 50, surface: "orange" },
            ]}
          />
        </Cell>
        <Cell title="Link" text="a code for any phone, paired or not" inline gap={24}>
          <DeviceFocus widget={link} now={hNow} />
        </Cell>
      </div>
    </Board>
  );
}
