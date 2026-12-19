import type { RowLink, RowPage, RowPress } from "../device/rows.ts";
import { rowSlot } from "../render/checklist.ts";
import { LIVE_MS, TAP_TRAVEL, type Touch } from "./touch.ts";

/** Own a tap through release even if a different pane takes the screen. Flicks still navigate. */
export class RowTouch {
  private presented: RowPage | null = null;
  private since = 0;
  private pressed: (RowPress & { x: number; y: number }) | null = null;
  private reserved = false;

  present(page: RowPage | null, now: number) {
    if (this.presented === page) return;
    this.pressed = null;
    this.presented = page;
    this.since = now;
  }

  move(x: number, y: number) {
    const p = this.pressed;
    if (p && (Math.hypot(x - p.x, y - p.y) >= TAP_TRAVEL || rowSlot(x, y) !== p.row - p.page.first))
      this.pressed = null;
  }

  /** False passes to the ordinary gesture rules. True consumes without sending. */
  feed(t: Touch, link: RowLink | null, now: number): boolean | RowPress {
    const page = link?.page;
    if (t.kind === "down") {
      this.pressed = null;
      const slot = rowSlot(t.x, t.y);
      this.reserved = false;
      if (!page || slot === null) return false;
      const row = page.first + slot;
      const entry = page.rows[row];
      const ready = this.presented === page && !!page.offer && !link.pending;
      this.reserved = !ready || !!entry;
      if (ready && entry && now - this.since >= LIVE_MS)
        this.pressed = { page, row, done: entry.state !== "done", x: t.x, y: t.y };
      return this.reserved;
    }
    const p = this.pressed;
    const reserved = this.reserved;
    this.pressed = null;
    this.reserved = false;
    if (t.kind !== "tap") return false;
    if (p && page === p.page && page === this.presented && !link?.pending) return p;
    const slot = rowSlot(t.x, t.y);
    return reserved || !!(page && slot !== null && page.rows[page.first + slot]);
  }
}
