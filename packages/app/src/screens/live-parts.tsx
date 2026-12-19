import type { PageReading, PageView } from "@openshrimp/protocol";
import { evaluateTime, parsePageMarkdown } from "@openshrimp/schema";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import { HubError, type PageSession } from "../hub/types.ts";
import { Icon, KindIcon } from "../ui/icons.tsx";

export type Readings = {
  view: PageView;
  offsetMs: number;
  stale: boolean;
};

/** The route owns the watch. Only a fresh inbox on this connection can start it. */
export function usePageWatch(id: string, ready: boolean, unavailable: boolean) {
  const hub = useHub();
  const session = ready ? hub.pageSession : null;
  const current = useLive(hub.livePage);
  const [opened, setOpened] = useState<{ session: PageSession; watchId: string | null }>();
  const [last, setLast] = useState<Readings>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!session) return;
    let active = true;
    let watch: string | undefined;
    hub.watchPage(id).then(
      ({ watchId }) => {
        if (!active) return hub.unwatchPage(id, watchId);
        watch = watchId;
        setOpened({ session, watchId });
      },
      () => {
        if (active) setOpened({ session, watchId: null });
      },
    );
    return () => {
      active = false;
      if (watch) hub.unwatchPage(id, watch);
    };
  }, [hub, id, session, attempt]);

  // An old welcome, an unverified reply or a different watch can never enable controls.
  const settled = session && opened?.session === session;
  const view =
    settled && current?.pageId === id && current.watchId === opened.watchId ? current : null;
  const failed = settled && !view;
  const staticOnly = unavailable || (ready && !session);

  // Keep exactly what this reader saw when the owner link drops its view.
  if (!session && opened) setOpened(undefined);
  if (view && session && view !== last?.view)
    setLast({ view, offsetMs: session.offsetMs, stale: true });
  if (last && (failed || staticOnly)) setLast(undefined);

  const fresh = useMemo(
    () => view && session && { view, offsetMs: session.offsetMs, stale: false },
    [view, session],
  );
  return {
    readings: failed || staticOnly ? undefined : (fresh ?? last),
    failed,
    retry: () => {
      setOpened(undefined);
      setAttempt((n) => n + 1);
    },
  };
}

type List = Extract<PageReading, { kind: "list" }>;
type Timer = Extract<PageReading, { kind: "countdown" }>;

export function LivePart({
  markdown,
  part,
  readings,
}: {
  markdown: string;
  part: PageReading;
  readings: Readings;
}) {
  // A leading heading names the reading. The rest describes it to static readers.
  const first = parsePageMarkdown(markdown)?.[0];
  const title = first?.type === "heading" ? first.spans.map((s) => s.text).join("") : null;
  switch (part.kind) {
    case "unavailable":
      return (
        <>
          {title && <h2>{title}</h2>}
          <output>The source for this section is no longer available.</output>
        </>
      );
    case "countdown":
      return <Countdown timer={part} title={title ?? "Time left"} readings={readings} />;
    case "list":
      return (
        <Checklist
          key={readings.view.watchId}
          list={part}
          title={title ?? "Checklist"}
          readings={readings}
        />
      );
  }
}

function Countdown({
  timer,
  title,
  readings,
}: {
  timer: Timer;
  title: string;
  readings: Readings;
}) {
  const now = useNow();
  const { offsetMs, stale } = readings;
  const running = timer.status === "running";
  const clock = evaluateTime({ $countdown: timer.deadline }, now + offsetMs);
  const label = useId();
  return (
    <section className="letter-clock" aria-labelledby={label}>
      <div className="reading-title">
        <h2 id={label}>
          <KindIcon kind="timer" size={24} cut="var(--bg2)" />
          {title}
        </h2>
        {running && (
          <strong role="timer" aria-labelledby={label}>
            {clock}
          </strong>
        )}
      </div>
      <output>
        {!running
          ? timer.status === "completed"
            ? "Completed"
            : "Cancelled"
          : clock === "0:00"
            ? "Waiting for the hub to confirm."
            : null}
        {stale && running && clock !== "0:00" && "Counting from the last time the hub sent."}
      </output>
    </section>
  );
}

function Checklist({ list, title, readings }: { list: List; title: string; readings: Readings }) {
  const hub = useHub();
  const label = useId();
  const { view, stale } = readings;
  const { revision, rows, partId } = list;
  const [pending, setPending] = useState<number>();
  const [error, setError] = useState<string>();
  const saving = pending === revision;
  // A push between pressing and releasing must never turn a check into an uncheck.
  const pointers = useRef(new Map<string, number>());
  const keys = useRef(new Map<string, number>());
  const conflict = "The list changed. Check it before trying again.";

  async function change(row: List["rows"][number]) {
    // A native checkbox change can come from Space, the label, or assistive technology.
    // Keep an overlapping press guarded even after the first activation commits.
    const { rowId } = row;
    const start = Math.min(
      keys.current.get(rowId) ?? revision,
      pointers.current.get(rowId) ?? revision,
    );
    if (!keys.current.delete(rowId)) pointers.current.delete(rowId);
    else if (pointers.current.has(rowId)) pointers.current.set(rowId, start);
    if (saving || stale) return;
    if (start !== null && start !== revision) return setError(conflict);
    setError(undefined);
    setPending(revision);
    try {
      // Only a new projection unlocks the list. An acknowledgement alone changes nothing.
      await hub.setPageRow({
        pageId: view.pageId,
        watchId: view.watchId,
        partId,
        revision,
        rowId: row.rowId,
        done: !row.done,
      });
    } catch (e) {
      setPending((previous) => (previous === revision ? undefined : previous));
      setError(
        e instanceof HubError && e.code === "conflict"
          ? conflict
          : "Couldn’t confirm the change. Check the list and try again.",
      );
    }
  }

  return (
    <section className="letter-list" aria-labelledby={label}>
      <div className="reading-title">
        <h2 id={label}>{title}</h2>
        <span className="d" aria-live="polite">
          {rows.filter((row) => row.done).length} of {rows.length} done
        </span>
      </div>
      <output>
        {stale
          ? "Last known list. You can tick it again when it’s up to date."
          : (error ?? (saving ? "Saving…" : null))}
      </output>
      {rows.map((row) => (
        <label
          key={row.rowId}
          onPointerDown={(e) => {
            if (e.isPrimary !== false) pointers.current.set(row.rowId, revision);
          }}
          onPointerCancel={() => pointers.current.delete(row.rowId)}
        >
          <input
            type="checkbox"
            checked={row.done}
            disabled={stale}
            aria-disabled={stale || saving}
            onKeyDown={(e) => {
              if (!e.repeat && e.key === " ") keys.current.set(row.rowId, revision);
            }}
            onChange={() => void change(row)}
          />
          <span aria-hidden="true">{row.done && <Icon name="check" size={18} stroke={3} />}</span>
          <bdi>{row.text}</bdi>
        </label>
      ))}
    </section>
  );
}
