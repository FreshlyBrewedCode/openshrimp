import { PaneName, PROFILE_IDS, Status, SurfaceName } from "@openshrimp/schema";
import { z } from "zod";

/**
 * A scene: what is on screen, as plain JSON. A renderer (the lab's simulator, the device) draws
 * it without knowing the policy that made it, and animates from one scene to the next by
 * matching panes (and the peek) by widget id. It is the body of the protocol's `scene` message.
 * The policy that makes scenes is `@openshrimp/os` (FSL); the schema lives here so the wire
 * format stays Apache-2.0 (ADR 0003, amendment 1).
 */

/** A widget instance id, as the hub and the protocol name it. */
export const WidgetId = z.string().min(1).max(64);

export const Layout = z.enum(["focus", "stack", "accordion"]);
export type Layout = z.infer<typeof Layout>;

export const Direction = z.enum(["vertical", "horizontal"]);
export type Direction = z.infer<typeof Direction>;

export const Edge = z.enum(["bottom", "top", "left", "right"]);
export type Edge = z.infer<typeof Edge>;

export const ScenePane = z.strictObject({
  widget: WidgetId,
  /** The size class the widget collapses to (drop table, type scale). */
  size: PaneName,
  /** Exact extent along the stack axis in design units (the other axis is the whole canvas). */
  length: z.number().int().positive(),
  surface: SurfaceName,
  /** The open pane of an accordion. */
  open: z.literal(true).optional(),
});
export type ScenePane = z.infer<typeof ScenePane>;

export const ScenePeek = z.strictObject({
  widget: WidgetId,
  /** The edge it rises from; it is drawn over the focused pane, which keeps its size. */
  edge: Edge,
  size: PaneName,
  length: z.number().int().positive(),
  surface: SurfaceName,
});
export type ScenePeek = z.infer<typeof ScenePeek>;

/**
 * The position dots (#81, `docs/design/rounds/control-centre.md`): in focus, what the one pane
 * hides. The widgets left (up) and right (down) step through, in that order, by status (a quiet
 * notice counts as calm), and which one is in view. The device draws the dots and times them
 * itself (all of them for a moment after a move or a wake, then only the asks), so no timer
 * crosses the wire.
 */
export const SceneDots = z
  .strictObject({
    /** Index into `statuses` of the widget in view (the long mark). */
    at: z.number().int().nonnegative(),
    statuses: z.array(Status).min(2).max(6),
  })
  .refine((d) => d.at < d.statuses.length, "dots.at is one of the statuses");
export type SceneDots = z.infer<typeof SceneDots>;

export const Scene = z
  .strictObject({
    profile: z.enum(PROFILE_IDS),
    /**
     * focus: one pane, full screen. stack: up to four equal panes. accordion: one open pane
     * and the rest folded to strips. No panes at all is the empty screen (the OS's own state).
     */
    layout: Layout,
    /** Stack axis, for stack and accordion only (panes are listed top→bottom or left→right). */
    direction: Direction.optional(),
    panes: z.array(ScenePane).max(6),
    peek: ScenePeek.optional(),
    /** Widgets that are live but have no room on screen (more than six). */
    overflow: z.number().int().positive().optional(),
    /**
     * Widgets on the shelf (ADR 0017): put away while alive, off screen until they want you or
     * are brought back. Absent at 0. The device draws the hint for it (and for `overflow`).
     */
    shelf: z.number().int().positive().optional(),
    /**
     * What the control centre's tile "Clear" takes (design round 9, point 3; #255): the widgets
     * on screen or waiting for room that a `clear` puts away (all but the open questions).
     * Absent at 0, and from an older hub: the tile is muted and the device sends no `clear`.
     */
    clearable: z.number().int().positive().optional(),
    /** Focus with two or more widgets: the position dots. Absent everywhere else. */
    dots: SceneDots.optional(),
  })
  .superRefine((scene, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    const n = scene.panes.length;
    if (scene.layout === "focus" && n > 1) issue("a focus scene has at most one pane");
    if (scene.layout !== "focus" && n < 2) issue(`a ${scene.layout} scene has two or more panes`);
    if (scene.layout === "stack" && n > 4) issue("a stack has at most four equal panes");
    if ((scene.layout === "focus") === (scene.direction !== undefined))
      issue("direction is set for stack and accordion, and only for them");
    const opens = scene.panes.filter((p) => p.open).length;
    if (scene.layout === "accordion" ? opens !== 1 : opens !== 0)
      issue("an accordion has exactly one open pane; other layouts none");
    if (scene.peek && scene.layout !== "focus") issue("a peek only rises over a focused pane");
    if (scene.dots && (scene.layout !== "focus" || n !== 1))
      issue("dots only show in focus, over its one pane");
    const ids = [...scene.panes.map((p) => p.widget), ...(scene.peek ? [scene.peek.widget] : [])];
    if (new Set(ids).size !== ids.length) issue("a widget appears once per scene");
  });
export type Scene = z.infer<typeof Scene>;
