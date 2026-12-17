import { Page } from "@openshrimp/schema";
import type { Hub } from "./hub.ts";

// The isolated experiment installs exactly one binding. No ambient widget lookup.
export class LivePage {
  private readonly sent = Date.now();
  private time: { $countdown: string } | null;
  private list: { rev: number; rows: { id: string; text: string; done: boolean }[] } | null = {
    rev: 1,
    rows: [
      { id: "cheese", text: "Mozzarella", done: false },
      { id: "tomato", text: "Tomatoes", done: false },
      { id: "basil", text: "Basil", done: false },
    ],
  };

  constructor(
    private hub: Hub,
    duration = 20 * 60_000,
  ) {
    this.time = { $countdown: new Date(this.sent + duration).toISOString() };
    const timer = hub.show(
      {
        schemaVersion: 2,
        root: "root",
        elements: {
          root: {
            type: "Widget",
            props: { status: "calm", kind: "timer" },
            children: ["remaining", "label"],
          },
          remaining: { type: "Value", props: { text: this.time } },
          label: { type: "Label", props: { text: "First rise" } },
        },
      },
      { id: "rise", alive: true },
    );
    if (!timer.ok) throw Error(timer.error);
    this.draw();
  }

  private draw() {
    const { rev, rows } = this.list!;
    // A fresh element key makes each revision a define. A touch on an older
    // drawing cannot possibly pick a row in a newer list.
    const key = "ticks" + rev;
    const first = rows.find((r) => !r.done);
    const result = this.hub.show(
      {
        schemaVersion: 2,
        root: "root",
        elements: {
          root: {
            type: "Widget",
            props: { status: "calm", kind: "app" },
            children: [key, "count", "label"],
          },
          [key]: {
            type: "List",
            props: {
              rows: rows.map((r) => ({
                text: r.text,
                state: r.done ? "done" : r === first ? "current" : "todo",
              })),
            },
          },
          count: {
            type: "Value",
            props: { text: rows.filter((r) => r.done).length + " of " + rows.length + " done" },
          },
          label: { type: "Label", props: { text: "Shopping" } },
        },
      },
      { id: "shopping", alive: true },
    );
    if (!result.ok) throw Error(result.error);
  }

  snapshot() {
    return Page.parse({
      version: 1,
      title: "Pizza for four",
      sent: this.sent,
      parts: [
        { type: "Markdown", text: "**Let the dough rise.** Pick up the toppings while it rests." },
        { type: "Value", label: "First rise", time: this.time },
        { type: "List", label: "Shopping", source: this.list },
        {
          type: "Bars",
          title: "Time in the oven",
          unit: "min",
          points: [
            { label: "280 °C", value: 6 },
            { label: "250 °C", value: 9 },
            { label: "220 °C", value: 14 },
          ],
          caption: "For one thin pizza on a hot stone.",
        },
        {
          type: "Markdown",
          text: "## Once it’s risen\n- Divide the dough into four balls.\n- Heat the stone for **45 minutes**.\n- Add the basil after baking.",
        },
        {
          type: "Trend",
          title: "Last bake",
          unit: "°C",
          points: [
            { label: "15 min", value: 155 },
            { label: "30 min", value: 220 },
            { label: "45 min", value: 250 },
            { label: "60 min", value: 250 },
          ],
          caption: "The stone reached 250 °C after 45 minutes.",
        },
      ],
    });
  }

  check(rev: number, id: string, done: boolean) {
    const list = this.list;
    if (!list || list.rev !== rev) return false;
    const row = list.rows.find((r) => r.id === id);
    if (!row || row.done === done) return false;
    this.list = { rev: rev + 1, rows: list.rows.map((r) => (r === row ? { ...r, done } : r)) };
    this.draw();
    return true;
  }

  fromDevice(element: string, index: number, done: boolean) {
    const list = this.list;
    const row = list?.rows[index];
    return !!(list && row && element === "ticks" + list.rev && this.check(list.rev, row.id, done));
  }

  removeSources() {
    this.time = null;
    this.list = null;
    this.hub.dismiss("shopping");
    this.hub.dismiss("rise");
  }
}
