import { describe, expect, test } from "bun:test";
import { resolveWidget, validateWidget } from "@openshrimp/schema";
import { agentDefine, askDefine, toggleDefine } from "./fixtures.ts";
import { renderable } from "./renderable.ts";

describe("compiled → renderable", () => {
  test("is a valid widget spec for every kind of widget", () => {
    for (const d of [agentDefine(), askDefine(), toggleDefine()]) {
      const r = validateWidget(renderable(d));
      expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(r.ok).toBe(true);
    }
  });

  test("the root lists the elements in keep-order, with the widget's root props", () => {
    const spec = renderable(agentDefine("a", 0, { surface: "white" }));
    expect(spec.elements[spec.root]).toEqual({
      type: "Widget",
      props: {
        status: "working",
        surface: "white",
        kind: "agent",
        since: { $elapsed: "2026-12-04T09:00:00Z" },
      },
      children: ["state", "name", "detail"],
    });
    expect(spec.elements.state).toEqual({
      type: "Headline",
      props: { text: "Fixing the login redirect" },
    });
  });

  test("an element called `widget` doesn't collide with the root", () => {
    const d = agentDefine("a", 0, {
      elements: [{ key: "widget", type: "Value", props: { text: "Hi" } }],
    });
    const spec = renderable(d);
    expect(spec.root).not.toBe("widget");
    expect(spec.elements.widget).toEqual({ type: "Value", props: { text: "Hi" } });
    expect(validateWidget(spec).ok).toBe(true);
  });

  test("time bindings stay and tick on the clock the view passes (the device's, corrected)", () => {
    const spec = renderable(agentDefine());
    const at = (iso: string) => resolveWidget(spec, Date.parse(iso)).elements.detail!.props;
    expect(at("2026-12-04T09:00:30Z")).toEqual({ text: "npm test · 30s" });
    expect(at("2026-12-04T09:03:12Z")).toEqual({ text: "npm test · 3m 12s" });
  });
});
