import type { AskItem, OwnerResults } from "@openshrimp/protocol";
import type { WidgetSpec } from "@openshrimp/schema";
import { getPointer } from "../compile.ts";
import type { Clock, Hub, Log } from "../hub.ts";
import type { TalkFlow } from "../talk.ts";

/**
 * The asks the phone shows and answers (ADR 0014, sections 3 and 4): three kinds, one list.
 *
 * - **The talk flow's approval** (`talk:<id>`): the brain asks to run a tool, or the hub asks
 *   before an outside action (a connection's tool that asks, a loosening the agent requested).
 *   Answered through `TalkFlow.answer` with the phone as its source, so the one rule of who may
 *   approve (connections/approver.ts) decides, the phone included.
 * - **An app's ask** and **an agent's widget ask** (`widget:<id>`): a widget on the screen with a
 *   question (status needs-you and a Choice), shown by an app (`app:<id>`: its tool that asks,
 *   #139) or by an agent's `ask` tool. Answered through `Hub.chooseAsOwner`, which does what a
 *   shrimp's choice does.
 *
 * **The first answer wins**, phone or shrimp: the answer names the ask; one that comes after the
 * ask settled is not counted, and its reply says who answered first and how. Settled asks stay in
 * the list `SETTLED_KEEP_MS` with `answered`, then leave.
 */

/** How long a settled ask stays in the list (with who answered), for the phone that comes late. */
export const SETTLED_KEEP_MS = 30_000;

type Answered = NonNullable<AskItem["answered"]>;

interface Settled {
  item: AskItem;
  until: number;
}

export interface AskSources {
  hub: Hub;
  talk: TalkFlow | null;
  /** An app's title by id (the apps runtime), for "who asks". */
  appTitle?: (id: string) => string | undefined;
  /** The connected shrimps' names (the ask shows on them too). */
  shrimps: () => string[];
  clock: Clock;
  log: Log;
}

export class OwnerAsks {
  private readonly settled = new Map<string, Settled>();
  /** The last open view of each ask, so a settled one keeps its question. */
  private readonly lastSeen = new Map<string, AskItem>();
  private readonly stops: (() => void)[] = [];

  constructor(private readonly s: AskSources) {
    this.stops.push(
      s.hub.onWidgetEvent((e) => {
        if (e.kind !== "choose") return;
        const id = `widget:${e.id}`;
        this.settle(id, {
          value: e.value,
          label: e.label,
          by: e.phone ? "phone" : "shrimp",
          ...(e.name ? { name: e.name } : {}),
        });
      }),
    );
    if (s.talk)
      this.stops.push(
        s.talk.onApprovalSettled((a) => {
          // Who: the phone (`phone "<name>"`), a shrimp (`device <name> (fp)`), the hub's CLI,
          // or nobody (`time-out`, the end of the turn).
          const m = /^(phone|device) "?([^"(]+?)"?(?: \(.*\))?$/.exec(a.by);
          const by: Answered["by"] = m?.[1] === "phone" ? "phone" : m ? "shrimp" : "hub";
          this.settle(`talk:${a.id}`, {
            value: a.yes ? "yes" : "no",
            label: a.yes ? "Yes" : "No",
            by,
            ...(m ? { name: m[2]!.trim() } : { name: a.by }),
          });
        }),
      );
  }

  close() {
    for (const stop of this.stops.splice(0)) stop();
  }

  private settle(id: string, answered: Answered) {
    const item = this.lastSeen.get(id);
    if (!item || this.settled.has(id)) return;
    this.settled.set(id, {
      item: { ...item, answered },
      until: this.s.clock.now() + SETTLED_KEEP_MS,
    });
  }

  /** The open asks (newest first), then the settled ones still kept. */
  list(): AskItem[] {
    const now = this.s.clock.now();
    for (const [id, s] of this.settled) if (s.until <= now) this.settled.delete(id);
    const all = this.open();
    // An answer that did not count (a Yes without a revision to an app's connection call, #163)
    // shows the card again under the same id with the next revision: a new question, open again.
    for (const a of all) {
      const s = this.settled.get(a.id)?.item;
      if (s && s.rev !== undefined && a.rev !== undefined && s.rev !== a.rev)
        this.settled.delete(a.id);
    }
    const open = all.filter((a) => !this.settled.has(a.id));
    for (const a of open) this.lastSeen.set(a.id, a);
    // Forget views of asks that are neither open nor settled (gone unanswered: dismissed).
    const keep = new Set([...open.map((a) => a.id), ...this.settled.keys()]);
    for (const id of this.lastSeen.keys()) if (!keep.has(id)) this.lastSeen.delete(id);
    open.sort((a, b) => b.at - a.at);
    return [...open, ...[...this.settled.values()].map((s) => s.item)];
  }

  private open(): AskItem[] {
    const on = this.s.shrimps();
    const out: AskItem[] = [];
    const a = this.s.talk?.openApproval();
    if (a)
      out.push({
        id: `talk:${a.id}`,
        source: "talk",
        from: a.outside ? outsideFrom(a.tool) : "Your assistant",
        kind: a.outside ? "plug" : "agent",
        question: a.question,
        // The hub's composed question (#171): the headline alone and the labelled lines, as
        // text; `question` stays the bubble's text (an older app shows that).
        headline: a.headline,
        ...(a.detail.length ? { detail: { fields: a.detail } } : {}),
        // Not on a shrimp that said it cannot show it now (safe mode, an update under way).
        on: a.unshownOn ? on.filter((n) => !a.unshownOn!.includes(n)) : on,
        at: a.at,
        options: [
          { label: "No", value: "no" },
          { label: "Yes", value: "yes" },
        ],
        ...(a.loosen ? { loosening: a.loosen } : {}),
        // What the shrimps show it at: the phone's answer names it, like a shrimp's (#100).
        rev: this.s.hub.talkRev().now,
      });
    for (const w of this.s.hub.snapshot().widgets) {
      const item = this.widgetAsk(w.id, w.owner, w.spec, w.state, on);
      if (item) out.push(item);
    }
    return out;
  }

  /** A widget that asks: status needs-you and a Choice (or PhoneOption) with options. */
  private widgetAsk(
    id: string,
    owner: string,
    spec: WidgetSpec,
    state: Record<string, unknown>,
    on: string[],
  ): AskItem | null {
    const root = spec.elements[spec.root];
    if (root?.type !== "Widget" || root.props.status !== "needs-you") return null;
    const els = Object.values(spec.elements);
    const choice = els.find((e) => e.type === "Choice" || e.type === "PhoneOption");
    if (!choice) return null;
    const options = resolve((choice.props as { options?: unknown }).options, state);
    if (!Array.isArray(options) || options.length < 2) return null;
    const text = (type: string) =>
      els
        .filter((e) => e.type === type)
        .map((e) => resolve((e.props as { text?: unknown }).text, state))
        .filter((t): t is string => typeof t === "string" && t.length > 0);
    const app = owner.startsWith("app:") ? owner.slice(4) : null;
    const label = text("Label")[0];
    const details = text("Detail");
    const since = (root.props as { since?: unknown }).since;
    // The widget's revision as the shrimps have it (`define`/`patch`): an ask's card is defined
    // anew at every change (#163), so an answer naming it never answers a replaced question.
    const rev = this.s.hub.get(id)?.rev;
    return {
      id: `widget:${id}`,
      source: app ? "app" : "agent",
      from: (app ? this.s.appTitle?.(app) : undefined) ?? label ?? app ?? "An agent",
      kind: typeof root.props.kind === "string" ? root.props.kind : app ? "app" : "agent",
      question: text("Headline")[0] ?? "A question",
      // The card's headline (an app's is composed by the hub, #171): the phone's title.
      ...(text("Headline")[0] ? { headline: text("Headline")[0] } : {}),
      on,
      at: typeof since === "number" ? since : this.firstSeen(`widget:${id}`),
      options: (options as { label: unknown; value: unknown }[]).map((o) => ({
        label: String(o.label),
        value: String(o.value),
      })),
      ...(details.length ? { detail: { body: details.join("\n") } } : {}),
      ...(rev !== undefined ? { rev } : {}),
    };
  }

  private readonly seenAt = new Map<string, number>();
  private firstSeen(id: string): number {
    let t = this.seenAt.get(id);
    if (t === undefined) {
      t = this.s.clock.now();
      this.seenAt.set(id, t);
      if (this.seenAt.size > 256) this.seenAt.delete(this.seenAt.keys().next().value!);
    }
    return t;
  }

  /**
   * The phone answers. The first answer counts: an ask settled already says who answered; one
   * that is not there (never was, or left unanswered) is `not-found`.
   *
   * `rev` is the ask's revision as the phone showed it (`AskItem.rev`), checked like a shrimp's
   * (talk ownership, #100): a stale one is refused (`conflict`) and the ask stays open; a Yes
   * without it never approves an outside action (an app from before it sends none).
   */
  answer(
    askId: string,
    value: string,
    phone: { name: string; fingerprint: string; trusted: boolean },
    rev?: number,
  ):
    | { ok: true; result: OwnerResults["answer"] }
    | {
        ok: false;
        code: "not-found" | "invalid" | "refused" | "conflict";
        message: string;
        fix: string;
      } {
    const late = this.settled.get(askId);
    if (late?.item.answered) return { ok: true, result: lost(late.item.answered) };
    // Make sure the view is current (the ask may have just arrived).
    const open = this.list().find((a) => a.id === askId && !a.answered);
    if (!open) {
      const now = this.settled.get(askId)?.item.answered;
      if (now) return { ok: true, result: lost(now) };
      return {
        ok: false,
        code: "not-found",
        message: `no open ask "${askId}"`,
        fix: "This question is gone: it was withdrawn or ran out.",
      };
    }
    if (!open.options.some((o) => o.value === value))
      return {
        ok: false,
        code: "invalid",
        message: `"${value}" is not an option`,
        fix: "That is not one of the answers.",
      };
    const by = `phone "${phone.name}"`;
    if (askId.startsWith("talk:")) {
      const r = this.s.talk!.answer(
        value === "yes",
        by,
        askId.slice(5),
        { kind: "phone", name: phone.name, trusted: phone.trusted },
        // No party: the phone answers what it sees but never owns the exchange (no microphone).
        rev !== undefined ? { rev } : {},
      );
      if (!r.ok) {
        const won = this.settled.get(askId)?.item.answered;
        if (won) return { ok: true, result: lost(won) };
        if (r.code === "stale")
          return { ok: false, code: "conflict", message: r.error, fix: STALE_FIX };
        if (r.code === "unnamed")
          return { ok: false, code: "refused", message: r.error, fix: UNNAMED_FIX };
        return {
          ok: false,
          code: r.status === 403 ? "refused" : "not-found",
          message: r.error,
          fix:
            r.status === 403
              ? "This phone is set to not trusted for loosening (openshrimp device trust <name> on)."
              : "This question is gone.",
        };
      }
      return { ok: true, result: { counted: true } };
    }
    const r = this.s.hub.chooseAsOwner(askId.slice(7), value, phone, rev);
    if (!r.ok) {
      const won = this.settled.get(askId)?.item.answered;
      if (won) return { ok: true, result: lost(won) };
      if (r.error === "stale")
        return {
          ok: false,
          code: "conflict",
          message: "the ask changed meanwhile",
          fix: STALE_FIX,
        };
      return { ok: false, code: "not-found", message: r.error, fix: "This question is gone." };
    }
    return { ok: true, result: { counted: true } };
  }
}

/** For the person: their answer named a version of the ask that changed meanwhile. */
const STALE_FIX = "That changed. Look again.";
/** For the person: an app that names no revision may not say Yes to an outside action. */
const UNNAMED_FIX = "Update the app to say Yes to this here.";

/** The answer did not count: who answered first, and how. */
function lost(a: Answered): OwnerResults["answer"] {
  const who =
    a.by === "phone"
      ? `the phone ${a.name ?? ""}`.trim()
      : a.by === "shrimp"
        ? (a.name ?? "a shrimp")
        : (a.name ?? "the hub");
  return { counted: false, by: who, value: a.value, label: a.label };
}

/** `mail/send_mail` → "Mail"; `mail/send (setting)` → "Mail". */
function outsideFrom(tool: string): string {
  const c = tool.split("/")[0] ?? tool;
  return c.charAt(0).toUpperCase() + c.slice(1);
}

function resolve(value: unknown, state: unknown): unknown {
  if (typeof value === "object" && value !== null && "$state" in value)
    return getPointer(state, (value as { $state: string }).$state).value;
  return value;
}
