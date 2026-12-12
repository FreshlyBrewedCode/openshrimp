import {
  PROTOCOL_VERSION,
  type Define,
  type Lifeline,
  type LifelineImage,
  type Scene,
  type UpdateRequest,
} from "@openshrimp/protocol";

/**
 * Versions and the lifeline, the simulator's side (ADR 0015, section 5; epic #174's task 5): the
 * same rules as the device core (`crates/shrimp-core/src/update/lifeline.rs`) and the same two
 * screens (`shrimp_core::control::older_widget` and `go_back_widget`; a test compares them).
 *
 * - `hello` says the hub's version when it is the simulator's N−1, else its own N
 *   ([`helloVersion`], the core's `hello_version`).
 * - A hub that does not serve that version fully answers with a non-fatal `version` error and a
 *   `lifeline` message: the simulator shows "Your hub is older (x) than this shrimp" (or "This
 *   shrimp is older …"), full screen. Dismissed (a short middle press or a tap), it asks "Go back
 *   to the hub's firmware (x)?" when the hub has an image to offer; only a hold right (or a tap)
 *   on Yes sends `update-request`.
 * - The simulator runs no image: it has no release, no floor and no board, so any image the hub
 *   lists is a way back (a board takes only its own board's, at or above its floor).
 */

/** The screens' ids (`shrimp_core::control::OLDER`, `GO_BACK`). */
export const OLDER_ID = "~older";
export const GO_BACK_ID = "~go-back";

/** The version the simulator says in `hello` to a hub whose `hub` message said `hub`. */
export function helloVersion(hub: number, own: number = PROTOCOL_VERSION): number {
  return hub + 1 === own ? hub : own;
}

/** What the screen says (the core's `Older`). */
export interface OlderView {
  behind: "hub" | "shrimp";
  hub: string;
  /** This shrimp's release; null for one with none (the simulator, a cable image). */
  shrimp: string | null;
  /** The hub's image to go back to, if any. */
  back: LifelineImage | null;
}

/** On screen: the statement, then (with a way back) the question. */
export interface OlderShown {
  view: OlderView;
  page: "older" | "go-back";
}

/** At most this many characters of a version on the screen (`lifeline::VERSION_CHARS`). */
export const VERSION_CHARS = 10;

/** A version for the screen (`lifeline::plain_version`): no build part, plain characters. */
export function plainVersion(v: string): string {
  const s = [...(v.split("+")[0] ?? "")]
    .filter((c) => /[A-Za-z0-9.-]/.test(c))
    .slice(0, VERSION_CHARS)
    .join("");
  return s || "?";
}

/** The screen for a `lifeline` (`lifeline::older`, without a board, a floor or a running image). */
export function olderOf(l: Lifeline, spoken: number, release: string | null): OlderView {
  const behind = l.v < spoken ? "hub" : "shrimp";
  return {
    behind,
    hub: plainVersion(l.hub),
    shrimp: release ? plainVersion(release) : null,
    back: behind === "hub" ? (l.firmware[0] ?? null) : null,
  };
}

/** The headline (`Older::headline`). */
export function olderHeadline(o: OlderView): string {
  const shrimp = o.shrimp ? ` (${o.shrimp})` : "";
  return o.behind === "hub"
    ? `Your hub is older (${o.hub}) than this shrimp${shrimp}`
    : `This shrimp${shrimp} is older than your hub (${o.hub})`;
}

/** The line under it (`Older::detail`). */
export function olderDetail(o: OlderView): string {
  return o.behind === "hub" ? "Update the hub" : "Your hub updates it";
}

/** A press or a tap on the screen (the core's `Control::press` / `answer` on these pages). */
export function answerOlder(
  s: OlderShown | null,
  yes: boolean,
): { next: OlderShown | null; request: UpdateRequest | null } {
  if (!s) return { next: null, request: null };
  if (s.page === "older")
    return { next: s.view.back ? { ...s, page: "go-back" } : null, request: null };
  return {
    next: null,
    request: yes && s.view.back ? { t: "update-request", image: s.view.back.image } : null,
  };
}

const define = (id: string, elements: unknown[]): Define =>
  ({
    t: "define",
    id,
    rev: 1,
    status: "needs-you",
    kind: "device",
    surface: "orange",
    elements: [{ key: "name", type: "Label", props: { text: "ShrimpOS" } }, ...elements],
  }) as Define;

/** "Your hub is older …" (`control::older_widget`). */
export function olderDefine(o: OlderView): Define {
  return define(OLDER_ID, [
    { key: "state", type: "Headline", props: { text: olderHeadline(o) } },
    { key: "why", type: "Detail", props: { text: olderDetail(o) } },
  ]);
}

/** "Go back to the hub's firmware (x)?" (`control::go_back_widget`); null without a way back. */
export function goBackDefine(o: OlderView): Define | null {
  if (!o.back) return null;
  return define(GO_BACK_ID, [
    {
      key: "state",
      type: "Headline",
      props: { text: `Go back to the hub's firmware (${plainVersion(o.back.version)})?` },
    },
    {
      key: "pick",
      type: "Choice",
      props: {
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
      },
    },
  ]);
}

/** The screen full size (`control::confirm_frame_of`). */
export function olderScene(id: string): Scene {
  return {
    profile: "square-240",
    layout: "focus",
    panes: [{ widget: id, size: "full", length: 240, surface: "orange" }],
  } as Scene;
}
