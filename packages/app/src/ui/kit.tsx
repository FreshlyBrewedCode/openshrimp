import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from "react";
import { useHubMaybe, useLive, useNow } from "../hub/react.tsx";
import { restarting } from "../hub/restart.ts";
import type { HubClient, IconKind } from "../hub/types.ts";
import { same } from "../nav/layout.ts";
import { useNav } from "../nav/router.tsx";
import type { Route } from "../nav/routes.ts";
import { useColumn, useOpened, useUnderDrawn } from "./columns.tsx";
import { Icon, KindIcon } from "./icons.tsx";

/**
 * The language as components (round 6, A · Ember refined; `docs/design/README.md#phone`):
 *
 * - `Screen`: a byline (kind icon, whose page, a count or a step), one headline (names for
 *   places, sentences for steps), panes, and the strip.
 * - `Pane`: full width, in the two calm tones; `need` is orange: it waits for you.
 * - `Strip`: back on the left, the screen's one action on the right (the side the device
 *   answers on). The panes scroll under it.
 * - `Seg`: the two-way control (Runs | Asks, On | Off). `Chips`: the filter chips.
 * - `Sheet`: a short flow over the place it came from.
 *
 * On a wide window two places stand side by side (`columns.tsx`): the list's strip has no back
 * (the opened place's back goes up), and its pane that leads to the opened place is marked.
 */

export interface ScreenProps {
  kind: IconKind;
  /** Whose page: the hub, the connection. */
  name: string;
  right?: ReactNode;
  /** The headline; null for none (the first run's bubble is its headline). */
  title: ReactNode | null;
  sub?: ReactNode;
  /** The whole screen takes the orange surface (an ask). */
  need?: boolean;
  /** The strip; `false` for none (the home stack). */
  strip?: ReactNode | false;
  /** Drawn after the strip, over everything: the shrimp's stage. */
  over?: ReactNode;
  children?: ReactNode;
  /** In a sheet: the headline takes the focus, the strip sits at the sheet's bottom. */
  label?: string;
}

export function Screen({
  kind,
  name,
  right,
  title,
  sub,
  need,
  strip,
  over,
  children,
}: ScreenProps) {
  const h = useRef<HTMLHeadingElement>(null);
  const column = useColumn();
  // A new place: the screen reader starts at its headline (the list beside an opened place
  // leaves it to the opened one: `Columns`).
  useEffect(() => {
    if (column !== "list") h.current?.focus({ preventScroll: true });
    // eslint-disable-next-line react/exhaustive-deps
  }, []);
  // One <main>: the opened place's. The list beside it is a plain region.
  const Body = column === "list" ? "div" : "main";
  return (
    <div className={`screen${need ? " need" : ""}${strip === false ? " bare" : ""}`}>
      <header className="top">
        <div className="by">
          <KindIcon kind={kind} size={24} />
          <b>{name}</b>
          {right !== undefined && <span>{right}</span>}
        </div>
        {title !== null && (
          <h1 className="h" ref={h} tabIndex={-1}>
            {title}
          </h1>
        )}
        {sub && <p className="sub">{sub}</p>}
      </header>
      <Body className="body">{children}</Body>
      {strip !== false && strip}
      {over}
    </div>
  );
}

/** The strip: back (unless `back` is false) and the action(s) on the right. */
export function Strip({
  back = true,
  onBack,
  children,
  inline,
}: {
  back?: boolean;
  onBack?: () => void;
  children?: ReactNode;
  inline?: boolean;
}) {
  const nav = useNav();
  // Beside an opened place, the list leaves back and the link's state to it.
  const list = useColumn() === "list";
  return (
    <nav
      className={`strip${inline ? " inline" : ""}`}
      aria-label={list ? "List actions" : "Actions"}
    >
      {back && !list && (
        <button className="key round" type="button" aria-label="Back" onClick={onBack ?? nav.back}>
          <Icon name="back" />
        </button>
      )}
      {list ? <div className="sp" /> : <LinkNote />}
      {children}
    </nav>
  );
}

/** The spacer; while the link is not up, it says so (nothing answerable goes out meanwhile). */
function LinkNote() {
  const hub = useHubMaybe();
  return hub ? <LinkState hub={hub} /> : <div className="sp" />;
}

function LinkState({ hub }: { hub: HubClient }) {
  const info = useLive(hub.hub);
  const updates = useLive(hub.updates);
  const now = useNow();
  const link = info.link;
  if (link.kind === "connected") return <div className="sp" />;
  // The hub restarting into its update: part of the update, said so (round 10, #270), for as
  // long as a restart may take (then the ordinary words: `hub/restart.ts`).
  const text = restarting(updates, info, now)
    ? "Hub restarting…"
    : link.kind === "connecting"
      ? "Connecting…"
      : link.kind === "lost"
        ? "Reconnecting…"
        : "Not connected";
  return (
    <output className="state">
      <span>{text}</span>
    </output>
  );
}

export function Key({
  children,
  onClick,
  variant = "fill",
  disabled,
  label,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "fill" | "line" | "dim";
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={`key ${variant}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
    >
      {children}
    </button>
  );
}

/**
 * A pane; with `to` (the place it opens) or `onClick` the whole pane is one button. A pane with
 * `to` is marked while its place (or `marks`, when it opens a sheet for that place) is open beside
 * it (a wide window).
 */
export function Pane({
  alt,
  need,
  minHeight,
  to,
  marks,
  onClick,
  label,
  children,
  style,
}: {
  alt?: boolean;
  need?: boolean;
  minHeight?: number;
  to?: Route;
  marks?: Route;
  onClick?: () => void;
  label?: string;
  children: ReactNode;
  style?: CSSProperties;
}) {
  const nav = useNav();
  const opened = useOpened();
  const className = `pane${alt ? " alt" : ""}${need ? " need" : ""}`;
  const s = { minHeight, ...style };
  const go = to ? () => nav.push(to) : onClick;
  return go ? (
    <button
      type="button"
      className={className}
      style={s}
      onClick={go}
      aria-label={label}
      aria-current={to && same(marks ?? to, opened) ? "page" : undefined}
    >
      {children}
    </button>
  ) : (
    <div className={className} style={s}>
      {children}
    </div>
  );
}

/**
 * The two-way control: two choices, one on. Real radio buttons (hidden, their labels drawn), so
 * it reads and steps as one choice and the arrow keys move it.
 */
export function Seg<T extends string>({
  options,
  value,
  onChange,
  disabled,
  label,
}: {
  options: [{ value: T; label: string }, { value: T; label: string }];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
  label: string;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="seg" aria-label={label}>
      {options.map((o) => (
        <label key={o.value} className={o.value === value ? "on" : undefined}>
          <input
            type="radio"
            className="sr-only"
            name={name}
            value={o.value}
            checked={o.value === value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/** The filter chips: one on, as toggle buttons in a group. */
export function Chips<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <fieldset className="chips" aria-label={label}>
      {items.map((i) => (
        <button
          key={i.value}
          type="button"
          className="chip"
          aria-pressed={i.value === value}
          onClick={() => onChange(i.value)}
        >
          {i.label}
        </button>
      ))}
    </fieldset>
  );
}

/** A sheet over the place it came from: that place stays drawn, inert, under a scrim. */
export function Sheet({
  under,
  children,
  short,
}: {
  under: ReactNode;
  children: ReactNode;
  short?: boolean;
}) {
  const nav = useNav();
  // On a wide window the columns under it are drawn already (`columns.tsx`).
  const drawn = useUnderDrawn();
  // What opened it gets the focus back when it closes (if it is still there: on a phone the
  // place under it is drawn anew and its headline takes the focus).
  const opener = useRef(typeof document === "undefined" ? null : document.activeElement);
  useEffect(() => {
    const o = opener.current;
    return () => {
      if (o instanceof HTMLElement && o.isConnected && o !== document.body)
        o.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && nav.back();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [nav]);
  return (
    <>
      {!drawn && <div inert>{under}</div>}
      <div className="scrim" onClick={nav.back} aria-hidden="true" />
      <dialog open className={`sheet${short ? " short" : ""}`} aria-modal="true">
        {children}
      </dialog>
    </>
  );
}

/** "now", "2 min ago". */
export function ago(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return `${h} h ago`;
}

/**
 * Text that may carry a long name (a tool's `calendar_create_event`): a line may break after an
 * underscore or a dot, so it never breaks inside a word elsewhere.
 */
export const breakable = (text: string): string => text.replace(/([_.])(?=\w)/g, "$1\u200B");
