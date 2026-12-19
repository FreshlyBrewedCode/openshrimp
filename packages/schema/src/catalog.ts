import { defineCatalog, defineSchema } from "@json-render/core";
import { z } from "zod";
import { devicePrompt } from "./prompt.ts";
import { Elapsed } from "./time.ts";
import { Status, SurfaceName, smallestPane, type PaneName } from "./tokens.ts";

/**
 * The device catalog: the 18 elements a widget may use, plus the `Widget` root. Each element has
 * Zod props (plain values only; which props take bindings is in `dynamic`), a description for
 * the LLM, the element it falls back to on a profile that lacks it, and the events it reports.
 * Where an element drops out comes from the profile's drop table in `tokens.json`.
 */

/** The version of the widget format and this catalog; stored in each widget as `schemaVersion`. */
export const SCHEMA_VERSION = 2;

/** Most elements one widget may hold. The fullest boards use four or five. */
export const MAX_ELEMENTS = 8;

/** What a prop accepts besides a plain value. Every top-level prop also accepts `$state`. */
export type Dynamic = "text" | "fraction";

export interface ElementDef {
  props: z.ZodObject;
  description: string;
  /** Element to substitute on a profile or device that lacks this one; null = drop it. */
  fallback: ElementType | null;
  /** Events the device reports for it. */
  events: string[];
  /** Props that take time bindings: `text` = $countdown/$elapsed, `fraction` = $progress. */
  dynamic: Record<string, Dynamic>;
  /** How many a widget may hold. */
  max: number;
  /** One sentence appended to every error about this element: what to do instead. */
  hint?: string;
}

const text = (max: number) => z.string().min(1).max(max);

export const LIST_ROWS_MAX = 8;
export const LIST_TEXT_MAX = 20;

const ListRow = z.strictObject({
  text: text(LIST_TEXT_MAX),
  state: z.enum(["done", "current", "todo"]),
});

const ChoiceOption = z.strictObject({
  label: text(10),
  /** Sent back in the `choose` event. */
  value: text(32),
});

const PhoneChoiceOption = ChoiceOption.extend({ phone: z.boolean().optional() });

export const ELEMENT_TYPES = [
  "Label",
  "Headline",
  "Value",
  "Unit",
  "Detail",
  "Bar",
  "EdgeGauge",
  "Steps",
  "List",
  "Toggle",
  "Choice",
  "Trend",
  "Celebrate",
  "ScanCode",
  "ShortCode",
  "Handoff",
  "PhoneOption",
  "Entities",
] as const;
export type ElementType = (typeof ELEMENT_TYPES)[number];

/**
 * The kind icons (`glyphs.json`, `kind*`): what kind of thing a widget is. The OS draws the icon
 * first in every pane; `app` is the fallback. More kinds come as their icons are drawn.
 */
export const KINDS = ["agent", "timer", "reminder", "mail", "battery", "device", "app"] as const;
export const Kind = z.enum(KINDS);
export type Kind = z.infer<typeof Kind>;

/**
 * State badges a widget may set (`Widget.mark`). The OS adds `question` itself (see
 * `questionBadge` in the lab's layout): a widget cannot set it.
 */
export const MARKS = ["check", "cross", "warning", "info"] as const;
export const Mark = z.enum(MARKS);
export type Mark = z.infer<typeof Mark>;

/**
 * Which mark may go with which status (round 5's table). A notice the OS lets go quiet keeps its
 * mark on the calm surface, but a widget cannot ask for calm with a check, cross or warning.
 */
export const MARK_STATUSES: Record<Mark, readonly Status[]> = {
  check: ["notice"],
  cross: ["notice", "needs-you"],
  warning: ["notice", "needs-you"],
  info: ["calm", "notice"],
};

/** Most characters of a Headline: a short phrase in plain words. */
export const HEADLINE_MAX = 40;

/** The byline's time: an `$elapsed` binding (it ticks) or a short text such as `now`. */
export const Since = z.union([text(8), Elapsed]);

/**
 * Most items of an Entities element. The roster shows 18 places at full screen (17 icons and
 * "+N" in the last); the items past them are reached by stepping right through the hero, one by
 * one, so the list must hold more than it shows. 32 keeps that walk short enough to be worth
 * taking; past it, one grid per project is the better form (the integration's setting, round 5's
 * "What each grid needs"). The size: a full grid's define, every text at its limit in three-byte
 * characters (CJK), measured 10,538 bytes (an item about 330 bytes), well under the link's
 * message (65,518 bytes of body, the Noise limit; `maxBody` in shrimp-link), so the item count
 * is the bound, not the bytes
 * (checked in the hub's agents-grid.test.ts).
 */
export const ENTITIES_MAX = 32;

/**
 * An item's id: stable for the life of the entity (an agent's session, a device), unique in its
 * element. The OS keys an icon's morph by it (icons move when the roster re-sorts or grows) and
 * finds by it which item changed last (the pointer starts there). Long enough for a UUID.
 */
export const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/;

/**
 * One entity of the grid: a widget folded to its fields. The same words as the Widget root
 * (`status`, `mark`, `since`, `kind`) and a Label (`name`) and a Headline (`headline`), so the OS
 * opens it full screen as the ordinary single-entity widget without a round trip, and the hub
 * ranks items by the rule it ranks widgets by (`attentionTier`). The five states of the order
 * (round 5): asks = `needs-you` (the OS adds the question badge), failed = `notice` with `cross`,
 * done = `notice` with `check`, at work = `working`, quiet = `calm`.
 */
export const EntityItem = z.strictObject({
  id: z.string().regex(ENTITY_ID, "an id is 1 to 36 letters, digits, dashes or underscores"),
  name: text(24),
  headline: text(HEADLINE_MAX),
  status: Status,
  mark: Mark.optional(),
  since: Since.optional(),
  kind: Kind.optional(),
});
export type EntityItem = z.infer<typeof EntityItem>;

export const EntityCount = z.strictObject({
  n: z.number().int().min(1).max(65535),
  question: z.number().int().min(0).max(65535).optional(),
  cross: z.number().int().min(0).max(65535).optional(),
  check: z.number().int().min(0).max(65535).optional(),
});
export type EntityCount = z.infer<typeof EntityCount>;

export const ELEMENTS: Record<ElementType, ElementDef> = {
  Label: {
    props: z.strictObject({ text: text(24) }),
    description:
      "Whose or what it is: a name such as a project (no branch), a room, a timer or an app. The OS draws it in the byline beside the kind icon at every size, and cuts it last.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
    hint: "A Label is one name (a project, a room, an app); the OS cuts it if it must.",
  },
  Headline: {
    props: z.strictObject({ text: text(HEADLINE_MAX) }),
    description:
      "The hero of a widget without a Value: what is happening, a short phrase in plain words (e.g. 'Fixing the login redirect', 'Tests pass'), never a state word like 'Working' or 'Done' (the surface and the badge say that). An ask's question is its Headline. Never drops: it steps down its sizes and is cut last.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
    hint: "A Headline is a phrase of at most 40 characters; put the rest in a Detail.",
  },
  Value: {
    props: z.strictObject({ text: z.union([text(12), z.number()]) }),
    description:
      "The hero of a widget that measures something: a number, a time or a one-word measurement ('12:40', 3, 'open'). Never a question or a state word (use a Headline). Never drops, only scales.",
    fallback: null,
    events: [],
    dynamic: { text: "text" },
    max: 1,
    hint: "A Value is a number, a time or one word; a phrase or a question goes in a Headline.",
  },
  Unit: {
    props: z.strictObject({ text: text(4) }),
    description: "A unit that rides on the Value (min, °, %). Needs a Value.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
  },
  Detail: {
    props: z.strictObject({
      text: z.union([text(40), z.array(text(32)).min(1).max(3)]),
    }),
    description:
      "One dim line of context at full screen only. A list of parts is joined with ' · ' (e.g. the last tool and a count).",
    fallback: null,
    events: [],
    dynamic: { text: "text" },
    max: 2,
    hint: "Keep a Detail to one short line; move anything longer to the phone.",
  },
  Bar: {
    props: z.strictObject({ value: z.number().min(0).max(1) }),
    description:
      "A progress bar, value 0 to 1. Thins in small panes and becomes the pane's bottom edge.",
    fallback: null,
    events: [],
    dynamic: { value: "fraction" },
    max: 1,
  },
  EdgeGauge: {
    props: z.strictObject({ value: z.number().min(0).max(1) }),
    description:
      "The screen border as a gauge, value 0 to 1. An occasional touch, not a theme; prefer Bar.",
    fallback: "Bar",
    events: [],
    dynamic: { value: "fraction" },
    max: 1,
  },
  Steps: {
    props: z.strictObject({
      count: z.number().int().min(2).max(7),
      done: z.number().int().min(0).max(7),
    }),
    description:
      "Up to seven segments; `done` of `count` are filled, the next one is highlighted, all done ends in a check.",
    fallback: "Bar",
    events: [],
    dynamic: {},
    max: 1,
    hint: "Steps has at most 7 segments; for more, use a Bar.",
  },
  List: {
    props: z.strictObject({ rows: z.array(ListRow).min(1).max(LIST_ROWS_MAX) }),
    description:
      "Checklist rows, each done, current or todo; keep each row short (about 14 characters show whole). The List is the widget's content: its rows fill the pane from the first not done (up to four at full; at half two, one beside a caption), the next one below a half. A Headline or Value beside it is a small caption, e.g. '1 of 3 done'.",
    fallback: "Detail",
    events: [],
    dynamic: {},
    max: 1,
    hint: "A List holds at most 8 short rows with at most one current row.",
  },
  Toggle: {
    props: z.strictObject({ on: z.boolean() }),
    description: "An on/off switch the user can flip; name it with a Label. Reports `toggle`.",
    fallback: "Value",
    events: ["toggle"],
    dynamic: {},
    max: 1,
  },
  Choice: {
    props: z.strictObject({
      options: z.tuple([ChoiceOption, ChoiceOption]),
      primary: z.union([z.literal(0), z.literal(1)]).optional(),
    }),
    description:
      "Two buttons, e.g. No / Yes; `primary` (default 1) is the filled one. Shows down to a third of the screen; the device's left and right buttons answer it with a long press. Reports `choose` with the option's value.",
    fallback: null,
    events: ["choose"],
    dynamic: {},
    max: 1,
    hint: "A Choice has exactly two short options (up to 10 characters each).",
  },
  Trend: {
    props: z.strictObject({
      values: z.array(z.number()).min(2).max(12),
      highlight: z.number().int().min(0).max(11).optional(),
    }),
    description:
      "Up to twelve bars, oldest first; the last is drawn bright, `highlight` (an index) in the accent.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
    hint: "A Trend shows the last 12 samples at most; send only those.",
  },
  Celebrate: {
    props: z.strictObject({}),
    description:
      "Happy shrimp with confetti. It ends a flow (merged, paired); a background task finishing gets a quiet notice instead.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
  },
  ScanCode: {
    props: z.strictObject({ data: z.string().min(1).max(256) }),
    description:
      "A QR code (always black on white) encoding `data`, usually a link; the Label is its caption.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
  },
  ShortCode: {
    props: z.strictObject({
      code: z.string().regex(/^[0-9A-Z]{1,6}$/, "a short code is 1 to 6 digits or capital letters"),
    }),
    description: "Up to six characters to compare with another screen, e.g. 4815.",
    fallback: "Value",
    events: [],
    dynamic: {},
    max: 1,
  },
  Handoff: {
    props: z.strictObject({}),
    description:
      "Device-to-phone glyph: this step is happening on the phone. Becomes a phone mark in small panes.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
  },
  PhoneOption: {
    props: z.strictObject({ options: z.tuple([PhoneChoiceOption, PhoneChoiceOption]) }),
    description:
      "Like Choice, but the option with `phone: true` sends the step to the phone, e.g. Later / Phone. Reports `choose`.",
    fallback: "Choice",
    events: ["choose"],
    dynamic: {},
    max: 1,
    hint: "A PhoneOption has two options and exactly one of them has phone: true.",
  },
  Entities: {
    props: z.strictObject({
      items: z.array(EntityItem).min(1).max(ENTITIES_MAX),
      /**
       * The hero and the roster from the first item, never text rows (the shelf, design round 9
       * point 5: the bar is always there to step). The hub's own, for `os:shelf` (ADR 0017).
       */
      roster: z.literal(true).optional(),
      /** A caption over the hero (the shelf's "Shelf"); the hub's own, as `roster`. */
      title: text(24).optional(),
      /**
       * Which grid it is, in its one-line form below a half ("webapp 2", #316: the name cut
       * first, the count never). The hub's own (a project's grid: its project). A device from
       * before #316 ignores it.
       */
      name: text(24).optional(),
      /**
       * What the grid stands for, for that line (#316's review): `n` entities, of which
       * `question` ask, `cross` failed and `check` are done (absent: 0). The hub's own: its
       * shared cap may send fewer items than the project has. Absent: the items are counted.
       */
      count: EntityCount.optional(),
    }),
    description:
      "Several entities of a kind in one widget (agents, devices): up to 32 items { id, name, headline, status, mark?, since?, kind? }, each a widget folded to its fields (id: stable and unique; name: as a Label; headline: as a Headline; status, mark, since, kind: as on the Widget root, kind defaulting to the root's). Asks: needs-you; failed: notice with cross; done: notice with check; at work: working; quiet: calm. The sender orders the items (most urgent first); the OS shows one as the hero and all as a roster of icons. It is the widget's only element.",
    fallback: null,
    events: [],
    dynamic: {},
    max: 1,
    hint: "Entities holds up to 32 items, each { id, name, headline, status, mark?, since?, kind? }, and is the widget's only element.",
  },
};

/** Surfaces a widget may ask for; calm2 is only the OS's alternation for calm panes. */
export const WidgetSurface = SurfaceName.exclude(["calm2"]);

export const WidgetProps = z.strictObject({
  status: Status,
  surface: WidgetSurface.optional(),
  kind: Kind.optional(),
  mark: Mark.optional(),
  since: Since.optional(),
});

export const WIDGET_DESCRIPTION =
  "The root. `status` picks the surface: calm (black), working (dark grey), notice (white, news), needs-you (orange). `surface` overrides it only for a reason, e.g. white behind a ScanCode or black for a failure. `kind` picks the icon the OS draws first (default app). `mark` is the state badge on it: check (done), cross (failed), warning, info. `since` is the byline's time: an $elapsed or a short text such as 'now'. Its children are the elements, most important first.";

/** The smallest pane each element shows in (profile `square-240`). */
export const DROPS_BELOW: Record<ElementType, PaneName | null> = Object.fromEntries(
  ELEMENT_TYPES.map((t) => [t, smallestPane(t)]),
) as Record<ElementType, PaneName | null>;

/** json-render schema for device widgets: the flat spec plus `schemaVersion`. */
export const deviceSchema = defineSchema(
  (s) => ({
    spec: s.object({
      schemaVersion: s.number(),
      root: s.string(),
      elements: s.record(
        s.object({
          type: s.ref("catalog.components"),
          props: s.propsOf("catalog.components"),
          children: { ...s.array(s.string()), optional: true },
        }),
      ),
      state: { ...s.record(s.any()), optional: true },
    }),
    catalog: s.object({
      components: s.map({
        props: s.zod(),
        description: s.string(),
        events: s.array(s.string()),
      }),
    }),
  }),
  { promptTemplate: devicePrompt },
);

/** The json-render catalog: use it for `catalog.prompt()`. Validate with `validateWidget()`. */
export const catalog = defineCatalog(deviceSchema, {
  components: {
    Widget: { props: WidgetProps, description: WIDGET_DESCRIPTION, events: [] },
    ...(Object.fromEntries(
      ELEMENT_TYPES.map((t) => [
        t,
        {
          props: ELEMENTS[t].props,
          description: ELEMENTS[t].description,
          events: ELEMENTS[t].events,
        },
      ]),
    ) as Record<ElementType, { props: z.ZodObject; description: string; events: string[] }>),
  },
});
