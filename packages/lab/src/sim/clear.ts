import type { Scene } from "@openshrimp/protocol";
import { SHELF_WIDGET } from "@openshrimp/protocol";

/**
 * The control centre's tile "Clear" (design round 9, point 3; #255), the twin of the core's
 * `Status::of_scene` and `control::line`: the widgets on screen (those a focus's dots step
 * through, else the panes and a peek, never the open shelf's own widget, plus those waiting for
 * room) and what Clear takes of them (the scene's `clearable`, absent from an older hub). With
 * nothing to clear the tile is muted and a press does nothing.
 */
export interface ClearTile {
  shown: number;
  takes: number;
  /** The line under the tiles: "5 of 6", or "nothing to clear". */
  line: string;
}

export function clearOf(scene: Scene | null | undefined): ClearTile {
  if (!scene) return { shown: 0, takes: 0, line: "nothing to clear" };
  const panes = scene.panes.filter((p) => p.widget !== SHELF_WIDGET);
  const peek = scene.peek && !scene.panes.some((p) => p.widget === scene.peek!.widget) ? 1 : 0;
  const drawn = scene.dots ? scene.dots.statuses.length : panes.length + peek;
  const shown = drawn + (scene.overflow ?? 0);
  const takes = Math.min(scene.clearable ?? 0, shown);
  return { shown, takes, line: takes > 0 ? `${takes} of ${shown}` : "nothing to clear" };
}
