import {
  KINDS,
  resolveWidget,
  type ElementType,
  type Kind,
  type Mark,
  type PaneName,
  type Status,
  type SurfaceName,
  type WidgetSpec,
} from "@openshrimp/schema";
import type { ReactNode } from "react";
import { withAnswer } from "../render/answered.ts";
import { Glyph } from "../render/Glyph.tsx";
import { layoutWidget, type Layout } from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { surfaceColors } from "../render/tokens.ts";
import { WidgetPane } from "../render/WidgetPane.tsx";
import { Board, Cell, DeviceFocus, DeviceStack, widget, type RootProps } from "./common.tsx";

/**
 * The refined round-5 boards (`docs/design/rounds/r5b-boards.cjs`, png/R5b*) as live pages:
 * the same widgets drawn by the lab's layout, to put next to the boards (`scripts/r5-shots.sh`).
 * Only the refined frames: the boards' "today" column is the old design.
 */

const T0 = Date.parse("2026-12-04T18:00:00Z");

// ---- the agents of the boards ----------------------------------------------------------------

type Look = "working" | "ask" | "done" | "failed" | "warning" | "info";

interface Agent {
  look: Look;
  name: string;
  head: string;
  since?: string;
  detail?: string;
  choice?: [string, string];
  kind?: Kind;
}

const NAMES = ["api", "shrimp-firmware", "customer-portal-frontend"];
const HEADS: Record<Look, string[]> = {
  working: ["Running tests", "Fixing the login redirect", "Migrating the session store to SQLite"],
  ask: ["Delete dist?", "Delete the dist folder?", "Run the migration on the staging server?"],
  done: ["Tests pass", "Login redirect fixed", "Session store migrated to SQLite"],
  failed: [
    "3 tests fail",
    "Build broke in the auth module",
    "Migration stopped at the users table",
  ],
  warning: ["Rate limited", "Rate limit hit, retrying", "Disk almost full, builds may fail soon"],
  info: ["PR approved", "Review comments arrived", "Two review comments arrived on the PR"],
};
const DETAILS: Record<Look, string[]> = {
  working: ["bun test", "Edit · auth/redirect.ts", "Bash · bun run migrate"],
  ask: ["", "", ""],
  done: ["12 files changed", "4 files · tests pass", "31 files · tests pass"],
  failed: ["auth.test.ts", "tsc · 2 errors", "exit code 1"],
  warning: ["Retries in 5 min", "Retries in 5 min", "2 GB left"],
  info: ["#482", "#482 · 2 comments", "#482"],
};
const SINCE: Record<Look, string> = {
  working: "2m 14s",
  ask: "1m 05s",
  done: "now",
  failed: "now",
  warning: "3m",
  info: "8m",
};
const CHOICES: [string, string][] = [
  ["No", "Yes"],
  ["Keep", "Delete"],
  ["Not now", "Run it"],
];

const agent = (look: Look, i: number, over: Partial<Agent> = {}): Agent => ({
  look,
  name: NAMES[i]!,
  head: HEADS[look][i]!,
  since: SINCE[look],
  detail: DETAILS[look][i] || undefined,
  ...(look === "ask" ? { choice: CHOICES[i] } : {}),
  ...over,
});

const LOOK: Record<Look, { status: Status; mark?: Mark; surface?: "black" }> = {
  working: { status: "working" },
  ask: { status: "needs-you" },
  done: { status: "notice", mark: "check" },
  failed: { status: "notice", mark: "cross", surface: "black" },
  warning: { status: "notice", mark: "warning" },
  info: { status: "notice", mark: "info" },
};

/** An agent as a version-2 widget: headline, name, then a detail or the choice. */
function specOf(a: Agent): WidgetSpec {
  const look = LOOK[a.look];
  const els: [ElementType, Record<string, unknown>][] = [
    ["Headline", { text: a.head }],
    ["Label", { text: a.name }],
  ];
  if (a.choice)
    els.push([
      "Choice",
      {
        options: a.choice.map((label) => ({
          label,
          value: label.toLowerCase().replace(/ /g, "-"),
        })),
      },
    ]);
  if (a.detail) els.push(["Detail", { text: a.detail }]);
  const root: RootProps = { kind: a.kind ?? "agent", ...(look.mark ? { mark: look.mark } : {}) };
  if (a.since) root.since = a.since;
  return widget(look.status, els, look.surface, root);
}

/** A value widget of the boards: a timer, a reminder at a time, an unread count. */
function valueSpec(
  kind: Kind,
  name: string,
  value: string,
  unit?: string,
  bar?: number,
): WidgetSpec {
  const els: [ElementType, Record<string, unknown>][] = [
    ["Value", { text: value }],
    ...(unit ? [["Unit", { text: unit }] as [ElementType, Record<string, unknown>]] : []),
    ["Label", { text: name }],
    ...(bar !== undefined
      ? [["Bar", { value: bar }] as [ElementType, Record<string, unknown>]]
      : []),
  ];
  return widget("calm", els, undefined, { kind });
}

const pasta = () => valueSpec("timer", "Pasta", "12:40", undefined, 0.38);
const trash = () => valueSpec("reminder", "Trash out", "19:00");
const mail = () => valueSpec("mail", "Mail", "3", "unread");
const apiFull = () =>
  specOf(agent("working", 0, { head: "Fixing the login redirect", detail: "bun test" }));
const firmware = () =>
  specOf(agent("done", 1, { head: "Display driver ported", since: "4m", detail: undefined }));
const docsAsk = () =>
  specOf(
    agent("ask", 1, { name: "docs", head: "Delete the dist folder?", since: "40s", detail: "" }),
  );
const reminderCard = () =>
  specOf({
    look: "ask",
    kind: "reminder",
    name: "Reminders",
    head: "Take the trash out",
    since: "now",
    choice: ["Later", "Done"],
  });

// ---- what gave way ----------------------------------------------------------------------------

/** The specimen sizes of the boards (a third and a quarter of the stack, gaps included). */
const HEIGHT: Record<PaneName, number> = {
  full: 240,
  half: 119,
  third: 79,
  quarter: 59,
  strip: 34,
};
const SIZES = Object.keys(HEIGHT) as PaneName[];

/** What the rules did to a widget at a size, as the boards note it under each pane. */
function gaveWay(spec: WidgetSpec, h: number): string {
  const w = resolveWidget(spec, T0);
  const l: Layout = layoutWidget(w, { w: 240, h }, { measure: canvasMeasure });
  const notes: string[] = [];
  const text = (key: string) =>
    l.draws.find((d) => d.key === key && d.kind === "text") as
      | Extract<Layout["draws"][number], { kind: "text" }>
      | undefined;
  const head = text("headline");
  const cut = (t?: string) => !!t && t.includes("…");
  const line = (d?: ReturnType<typeof text>) => d?.lines.map((r) => r.map((x) => x.text).join(""));
  if (l.arrangement === "outcome") notes.push(`icon 56, headline ${head?.lines[0]?.[0]?.size}`);
  else if (l.arrangement === "ask")
    notes.push(
      `${l.ask} form, question ${head?.lines[0]?.[0]?.size}${line(head)?.some(cut) ? ", cut" : ""}`,
    );
  else if (head)
    notes.push(`headline ${head.lines[0]?.[0]?.size}${line(head)?.some(cut) ? ", cut" : ""}`);
  else if (l.step === "strip" && spec.elements.headline)
    notes.push(l.badge ? "headline → badge" : "headline dropped");
  const since = (spec.elements.widget?.props as { since?: string } | undefined)?.since;
  const time = text("byline/time");
  const timeText = line(time)?.[0];
  if (since && !time && l.arrangement !== "ask") notes.push("time dropped");
  else if (since && timeText && timeText !== since) notes.push("time in minutes");
  if (l.step === "strip" && time && spec.elements.headline && !head) notes.push("time");
  if (cut(line(text("name"))?.[0])) notes.push("name cut");
  if (spec.elements.e3 || Object.values(spec.elements).some((e) => e.type === "Detail"))
    if (!l.shown.some((s) => s.type === "Detail") && l.step === "full")
      notes.push("detail dropped");
  return notes.join(" · ");
}

function Specimen({ spec, size }: { spec: WidgetSpec; size: PaneName }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 7, width: 240 }}>
      <WidgetPane
        widget={spec}
        now={T0}
        size={{ w: 240, h: HEIGHT[size] }}
        corners={size === "full" ? 46 : 12}
      />
      <div className="note">{gaveWay(spec, HEIGHT[size])}</div>
    </div>
  );
}

function Matrix({ cols }: { cols: { label: string; sub?: string; spec: WidgetSpec }[] }) {
  return (
    <div className="r5-matrix">
      <div className="r5-row">
        <div className="r5-rowlab" />
        {cols.map((c) => (
          <div key={c.label} className="r5-colh">
            {c.label}
            {c.sub && <span>{c.sub}</span>}
          </div>
        ))}
      </div>
      {SIZES.map((size) => (
        <div key={size} className="r5-row">
          <div className="r5-rowlab">
            {size.toUpperCase()}
            <span>{Math.round(HEIGHT[size])} high</span>
          </div>
          {cols.map((c) => (
            <Specimen key={c.label} spec={c.spec} size={size} />
          ))}
        </div>
      ))}
    </div>
  );
}

function Strips({ label, specs }: { label: ReactNode; specs: WidgetSpec[] }) {
  return (
    <div className="r5-row">
      <div className="r5-rowlab">{label}</div>
      {specs.map((s, i) => (
        <Specimen key={i} spec={s} size="strip" />
      ))}
    </div>
  );
}

// ---- the pages --------------------------------------------------------------------------------

export function R5Sizes() {
  const col = (look: Look, label: string) => ({ label, spec: specOf(agent(look, 1)) });
  return (
    <Board
      width={1016}
      eyebrow="ROUND 5 · REFINED · THE SINGLE-AGENT WIDGET"
      title="Every size, every status"
      lede="The lab's layout on the board's widgets: a byline the OS draws (kind icon with a state badge, the project, since when) and a headline in plain words. Under each pane: what gave way."
    >
      <Matrix
        cols={[
          col("working", "WORKING"),
          col("ask", "NEEDS YOU (A QUESTION)"),
          col("done", "DONE"),
        ]}
      />
      <Matrix cols={[col("failed", "FAILED"), col("warning", "WARNING"), col("info", "INFO")]} />
    </Board>
  );
}

const LOOK_TITLE: Record<Look, string> = {
  working: "Working",
  ask: "Needs you (a question)",
  done: "Done",
  failed: "Failed",
  warning: "Warning",
  info: "Info",
};

/** `#/r5-lengths?status=working` (or ask, done, failed, warning, info). */
export function R5Lengths() {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const look = (q.get("status") ?? "working") as Look;
  const cols = [0, 1, 2].map((i) => {
    const a = agent(look, i);
    return {
      label: ["SHORT", "MEDIUM", "LONG"][i]!,
      sub: `${a.name.length} + ${a.head.length} characters`,
      spec: specOf(a),
    };
  });
  const crossed = [
    agent(look, 0, { head: HEADS[look][2]! }),
    agent(look, 2, { head: HEADS[look][0]! }),
    agent(look, 1, { head: HEADS[look][0]! }),
  ].map(specOf);
  return (
    <Board
      width={1016}
      eyebrow="ROUND 5 · REFINED · LENGTHS"
      title={`${LOOK_TITLE[look]}: short, medium, long`}
      lede="The same widget with a short, a medium and a long project name and headline, laid out by the lab with the real font."
    >
      <div className="r5-matrix">
        <Matrix cols={cols} />
        {(look === "working" || look === "ask" || look === "done") && (
          <Strips
            label={
              <>
                STRIP<span>crossed</span>
              </>
            }
            specs={crossed}
          />
        )}
      </div>
    </Board>
  );
}

export function R5Compare() {
  return (
    <Board
      width={720}
      eyebrow="ROUND 5 · REFINED · SCREENS 1 TO 4 OF 5"
      title="Refined, in the lab"
      lede="The board's refined column at the same pane sizes, drawn by the lab's layout."
    >
      <div className="grid2" style={{ rowGap: 44 }}>
        <Cell title="One agent" text="the headline says what it does; the byline signs it" inline>
          <DeviceFocus widget={apiFull()} now={T0} />
        </Cell>
        <Cell title="Two agents" text="same icon, same place; the badge says done" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0 },
              { widget: firmware(), now: T0 },
            ]}
          />
        </Cell>
        <Cell title="Three panes" text="shrimp, shrimp with a question, bell" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0, h: 34 },
              { widget: docsAsk(), now: T0, h: 168 },
              { widget: trash(), now: T0, h: 34 },
            ]}
          />
        </Cell>
        <Cell title="Accordion of six" text="a column of 22-unit icons" inline>
          <Six ask={34} />
        </Cell>
      </div>
    </Board>
  );
}

function Six({ ask }: { ask: 34 | 80 }) {
  const strip = ask === 80 ? 30 : 34;
  return (
    <DeviceStack
      gapColor="#000"
      panes={[
        { widget: apiFull(), now: T0, h: strip },
        { widget: firmware(), now: T0, h: strip },
        { widget: docsAsk(), now: T0, h: ask },
        { widget: pasta(), now: T0, h: ask === 80 ? strip : 60 },
        { widget: trash(), now: T0, h: strip, surface: "calm2" },
        { widget: mail(), now: T0, h: strip },
      ]}
    />
  );
}

export function R5Outcomes() {
  const done = specOf(agent("done", 0, { detail: "12 files changed" }));
  const failed = specOf(agent("failed", 0));
  const warning = specOf({
    look: "warning",
    kind: "battery",
    name: "ShrimpOS",
    head: "Battery at 12%",
    since: "now",
    detail: "Plug me in",
  });
  const info = specOf({
    look: "info",
    kind: "device",
    name: "ShrimpOS",
    head: "Update ready",
    since: "now",
    detail: "Version 0.3 · installs tonight",
  });
  return (
    <Board
      width={720}
      eyebrow="ROUND 5 · REFINED · SCREEN 5 OF 5"
      title="Outcomes and notices"
      lede="Done, failed, a warning and an info at full screen: a big kind icon with the state badge, then the headline. Below a full screen the ordinary byline with the 12-unit badge."
    >
      <div className="grid2" style={{ rowGap: 44 }}>
        <Cell title="Done" text="the agent with a check" inline>
          <DeviceFocus widget={done} now={T0} />
        </Cell>
        <Cell title="Failed" text="on black; the shrimp pales, the cross is the only orange" inline>
          <DeviceFocus widget={failed} now={T0} />
        </Cell>
        <Cell title="Warning" text="the battery with a triangle" inline>
          <DeviceFocus widget={warning} now={T0} />
        </Cell>
        <Cell title="Info" text="the device with a ring" inline>
          <DeviceFocus widget={info} now={T0} />
        </Cell>
        <Cell title="In a half" text="the ordinary byline; the badge is 12" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: specOf(agent("done", 1, { since: "4m" })), now: T0 },
              { widget: failed, now: T0 },
            ]}
          />
        </Cell>
        <Cell title="In thirds" text="check, triangle, ring: told apart by shape" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: specOf(agent("done", 1, { since: "4m" })), now: T0 },
              { widget: specOf(agent("warning", 0, { since: "3m" })), now: T0 },
              { widget: specOf(agent("info", 1, { name: "docs" })), now: T0 },
            ]}
          />
        </Cell>
      </div>
    </Board>
  );
}

export function R5Mixed() {
  return (
    <Board
      width={720}
      eyebrow="ROUND 5 · REFINED · MIXED SCREENS"
      title="Kinds told apart by icon"
      lede="Agents, a timer, a reminder and an unread count on one screen, drawn by the lab."
    >
      <div className="grid2" style={{ rowGap: 44 }}>
        <Cell title="Accordion of six" text="the timer open" inline>
          <Six ask={34} />
        </Cell>
        <Cell title="The ask opens to a third" text="the five strips give 4 units each (30)" inline>
          <Six ask={80} />
        </Cell>
        <Cell title="Three equal panes" text="an agent, a timer, a count" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0 },
              { widget: pasta(), now: T0 },
              { widget: mail(), now: T0, surface: "calm2" },
            ]}
          />
        </Cell>
        <Cell title="A reminder card" text="Later / Done; a bell, no badge" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0, h: 34 },
              { widget: reminderCard(), now: T0, h: 168 },
              { widget: mail(), now: T0, h: 34 },
            ]}
          />
        </Cell>
        <Cell title="A half and two quarters" text="the open agent keeps two lines" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              {
                widget: specOf(
                  agent("working", 1, { head: "Fixing the login redirect", since: "2m" }),
                ),
                now: T0,
                h: 119,
              },
              { widget: pasta(), now: T0, h: 58.5 },
              { widget: mail(), now: T0, h: 58.5, surface: "calm2" },
            ]}
          />
        </Cell>
        <Cell title="A timer and the card in a half" text="the card in the compact ask form" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: pasta(), now: T0 },
              { widget: reminderCard(), now: T0 },
            ]}
          />
        </Cell>
      </div>
    </Board>
  );
}

export function R5Moments() {
  const migrate = specOf({
    look: "ask",
    name: "shrimp-firmware",
    head: "Run the migration on staging?",
    choice: ["Not now", "Run it"],
  });
  const third = specOf({
    look: "ask",
    name: "shrimp-firmware",
    head: "Run the migration on staging?",
    choice: ["Not now", "Run it"],
  });
  const answered = (s: WidgetSpec, value: string) => withAnswer(s, { element: "choice", value });
  const ask = docsAsk();
  return (
    <Board
      width={720}
      eyebrow="ROUND 5 · REFINED · MOMENTS"
      title="Asking, answering"
      lede="An ask keeps its buttons down to a third. A long press of left or right answers the first or second option; the chosen one shows a check for a second."
    >
      <div className="grid2" style={{ rowGap: 44 }}>
        <Cell title="An ask in a half" text="the question beside the icon, buttons of 40" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0 },
              { widget: ask, now: T0 },
            ]}
          />
        </Cell>
        <Cell
          title="Answered"
          text="the chosen button filled with a check, the other dimmed"
          inline
        >
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: apiFull(), now: T0 },
              { widget: answered(ask, "delete"), now: T0 },
            ]}
          />
        </Cell>
        <Cell title="An ask at full screen" text="byline, the question, buttons of 46" inline>
          <DeviceFocus widget={migrate} now={T0} />
        </Cell>
        <Cell
          title="Answered with the left button"
          text="a label too long gives way to the check"
          inline
        >
          <DeviceFocus widget={answered(migrate, "not-now")} now={T0} />
        </Cell>
        <Cell title="An ask in a third" text="one line of question, buttons of 34" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: pasta(), now: T0 },
              { widget: third, now: T0 },
              { widget: apiFull(), now: T0 },
            ]}
          />
        </Cell>
        <Cell title="Answered in a third" text="the same check" inline>
          <DeviceStack
            gapColor="#000"
            panes={[
              { widget: pasta(), now: T0 },
              { widget: answered(third, "run-it"), now: T0 },
              { widget: apiFull(), now: T0 },
            ]}
          />
        </Cell>
      </div>
    </Board>
  );
}

/** The kind icons large and at 22 on black and white, and the badge on every surface. */
export function R5Icons() {
  const surfaces: SurfaceName[] = ["black", "calm2", "grey", "white", "orange"];
  const marks: (Mark | "question")[] = ["check", "cross", "warning", "info", "question"];
  const glyphOf = (k: Kind, size: number) =>
    k === "agent"
      ? size < 40
        ? "kindAgent"
        : "kindAgentLarge"
      : `kind${k[0]!.toUpperCase()}${k.slice(1)}`;
  return (
    <Board
      width={1016}
      eyebrow="ROUND 5 · REFINED · ICONS AND BADGES"
      title="A kind icon with a state badge"
      lede="The base set of kind icons (glyphs.json), large and at the byline's 22 units, and the five badges on every surface, as the lab draws them."
    >
      <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
        {KINDS.map((k) => (
          <div key={k} className="r5-kind">
            <div className="r5-tile">
              <Glyph
                name={glyphOf(k, 60)}
                width={60}
                height={60}
                colors={{ body: "#F4EFE8", cut: "#000" }}
              />
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {(["black", "white"] as const).map((s) => {
                const c = surfaceColors(s);
                return (
                  <div key={s} className="r5-chip" style={{ background: c.background }}>
                    <Glyph
                      name={glyphOf(k, 22)}
                      width={22}
                      height={22}
                      colors={{ body: c.text, cut: c.background }}
                    />
                  </div>
                );
              })}
            </div>
            <b>{k}</b>
          </div>
        ))}
      </div>
      <table className="r5-badges">
        <tbody>
          {marks.map((m) => (
            <tr key={m}>
              <th>{m}</th>
              {surfaces.map((s) => {
                const status: Status =
                  s === "orange"
                    ? "needs-you"
                    : s === "grey"
                      ? "working"
                      : s === "white"
                        ? "notice"
                        : "calm";
                const spec = widget(
                  status,
                  [
                    ["Headline", { text: m === "question" ? "Delete it?" : "Something" }],
                    ["Label", { text: "api" }],
                    ...(m === "question"
                      ? [
                          [
                            "Choice",
                            {
                              options: [
                                { label: "No", value: "no" },
                                { label: "Yes", value: "yes" },
                              ],
                            },
                          ] as [ElementType, Record<string, unknown>],
                        ]
                      : []),
                  ],
                  s === "calm2" ? undefined : (s as "black" | "grey" | "white" | "orange"),
                  { kind: "agent", ...(m === "question" ? {} : { mark: m }) },
                );
                return (
                  <td key={s}>
                    <WidgetPane
                      widget={spec}
                      now={T0}
                      size={{ w: 116, h: 34 }}
                      step="strip"
                      surface={s}
                      corners={8}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </Board>
  );
}
