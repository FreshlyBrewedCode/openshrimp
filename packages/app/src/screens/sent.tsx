import type { PageOpenResult, PageSummary } from "@openshrimp/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import { HubError, type Inbox } from "../hub/types.ts";
import { Icon, KindIcon } from "../ui/icons.tsx";
import { ago, Key, Pane, Screen, Seg, Strip } from "../ui/kit.tsx";
import { Letter } from "./letter.tsx";
import { usePageWatch } from "./live-parts.tsx";

const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const fullDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const day = (at: number, now: number) =>
  new Date(at).getFullYear() === new Date(now).getFullYear()
    ? date.format(at)
    : fullDate.format(at);
const time = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit" });
const from = (p: PageSummary) =>
  p.sender === "Your assistant" ? "From your assistant" : `From ${p.sender}`;
const when = (at: number, now: number) =>
  `${new Date(at).toDateString() === new Date(now).toDateString() ? "Today" : day(at, now)}, ${time.format(at)}`;
const news = { borderBlock: "2px solid var(--fg)" };

function status(pages: Inbox) {
  if (pages === null) return "Checking for pages…";
  if (pages === "unsupported") return "Update your hub to read pages here.";
  if (!Array.isArray(pages)) return "The inbox is unavailable. Try again later.";
  return null;
}

export function SentHome({
  pages,
  unread,
  now,
}: {
  pages: Inbox;
  unread: PageSummary[];
  now: number;
}) {
  const first = unread[0];
  const count = Array.isArray(pages) ? pages.length : 0;
  const detail = first
    ? `${from(first)} · ${now - first.sentAt < 86_400_000 ? ago(first.sentAt, now) : day(first.sentAt, now)}`
    : (status(pages) ?? (count ? `${count} ${count === 1 ? "page" : "pages"}` : "Nothing now"));
  return (
    <Pane
      to={{ name: "sent" }}
      minHeight={first ? 108 : 86}
      style={first ? news : undefined}
      label={`Sent to you: ${first ? `${unread.length} new. ${first.title}. ` : ""}${detail}`}
    >
      <KindIcon kind="page" size={34} />
      <div className="col sent-row">
        {first ? (
          <>
            <div className="lab">Sent to you · {unread.length} new</div>
            <div className="n">{first.title}</div>
          </>
        ) : (
          <div className="n">Sent to you</div>
        )}
        <div className="d">{detail}</div>
      </div>
      <Icon name="chev" />
    </Pane>
  );
}

export function Sent() {
  const hub = useHub();
  const info = useLive(hub.hub);
  const pages = useLive(hub.pages);
  const now = useNow();
  const list = Array.isArray(pages) && info.link.kind !== "refused" ? pages : [];
  return (
    <Screen
      kind="page"
      name={info.name}
      title="Sent to you"
      right={list.length || undefined}
      sub={
        info.link.kind === "refused"
          ? info.link.fix
          : (status(pages) ??
            (list.length
              ? "Pages expire seven days after you read them unless you keep them."
              : null))
      }
      strip={<Strip />}
    >
      {Array.isArray(pages) && !pages.length && info.link.kind !== "refused" && (
        <Pane alt>
          <div className="sent-row">
            <div className="n">Nothing now</div>
            <div className="d ink">A report or plan you ask for will appear here.</div>
          </div>
        </Pane>
      )}
      {list.map((p, i) => {
        const fresh = p.readAt === null;
        const state = fresh ? "New" : p.kept ? "Kept" : "Read";
        const detail = p.kept
          ? "Stays until you let it go"
          : p.expiresAt !== null
            ? `Goes on ${date.format(p.expiresAt)}`
            : null;
        return (
          <Pane
            key={p.id}
            to={{ name: "page", id: p.id }}
            minHeight={96}
            alt={!fresh && i % 2 === 1}
            style={fresh ? news : undefined}
          >
            <div className="col sent-row">
              <div className="lab">
                {state} · {when(p.kept ? p.sentAt : (p.readAt ?? p.sentAt), now)}
              </div>
              <div className="n">{p.title}</div>
              <div className="d">
                {from(p)}
                {detail && ` · ${detail}`}
              </div>
            </div>
            <Icon name="chev" />
          </Pane>
        );
      })}
    </Screen>
  );
}

const fix = (e: unknown) => (e instanceof HubError ? e.fix : "That didn’t work. Try again.");

/** Only this mounted route holds a body. The inbox decides which deliveries still exist. */
export function Reader({ id }: { id: string }) {
  const hub = useHub();
  const link = useLive(hub.hub).link;
  const pages = useLive(hub.pages);
  const summary = Array.isArray(pages) ? pages.find((p) => p.id === id) : undefined;
  if (link.kind === "refused" || pages === "unsupported")
    return (
      <Screen
        kind="page"
        name="Sent to you"
        title="Can’t open this page"
        sub={link.kind === "refused" ? link.fix : status(pages)}
        strip={<Strip />}
      />
    );
  if (Array.isArray(pages) && !summary) return <Gone />;
  return <Delivery id={id} summary={summary} connected={link.kind === "connected"} inbox={pages} />;
}

function Gone() {
  return (
    <Screen
      kind="page"
      name="Sent to you"
      title="This one is gone"
      sub="It expired or a newer edition replaced it. Ask for it again if you need it."
      strip={<Strip />}
    />
  );
}

function Delivery({
  id,
  summary,
  connected,
  inbox,
}: {
  id: string;
  summary: PageSummary | undefined;
  connected: boolean;
  inbox: Inbox;
}) {
  const hub = useHub();
  const now = useNow();
  const ready = connected && !!summary;
  const note = status(inbox);
  const [opened, setOpened] = useState<PageOpenResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const gone = useCallback(() => setOpened({ gone: true }), []);
  useEffect(() => {
    if (!ready || opened || error) return;
    let active = true;
    hub.openPage(id).then(
      (r) => {
        if (active) setOpened(r);
      },
      (e) => {
        if (active) setError(fix(e));
      },
    );
    return () => {
      active = false;
    };
  }, [hub, id, ready, opened, error]);

  const watch = usePageWatch(
    id,
    ready && opened?.gone === false,
    inbox !== null && !Array.isArray(inbox),
  );
  if (opened?.gone) return <Gone />;
  if (watch.readings?.view.state.kind === "gone") {
    // Drop the body even if the inbox removal arrives later.
    gone();
    return <Gone />;
  }
  if (!opened)
    return (
      <Screen
        kind="page"
        name="Sent to you"
        title={error ? "Can’t open this page" : "Opening page…"}
        sub={error ?? (!connected ? "The page will open when the hub is back." : note)}
        strip={
          <Strip>{error && ready && <Key onClick={() => setError(null)}>Try again</Key>}</Strip>
        }
      />
    );
  const stale = !connected ? "Read only until the hub is back." : note;
  return (
    <Screen
      key="letter"
      kind="page"
      name={from(opened.summary)}
      right={when(opened.summary.sentAt, now)}
      title={opened.page.title}
      strip={<Strip />}
    >
      {watch.failed && (
        <Pane alt>
          <output>Couldn’t check for live updates. Showing the original page.</output>
          <Key onClick={watch.retry}>Try again</Key>
        </Pane>
      )}
      <Letter page={opened.page} readings={watch.readings} />
      <Retention summary={summary ?? opened.summary} ready={ready} stale={stale} gone={gone} />
    </Screen>
  );
}

/** A read starts the clock. Wait for a paint in the foreground, including after a hidden open. */
function Retention({
  summary,
  ready,
  stale,
  gone,
}: {
  summary: PageSummary;
  ready: boolean;
  stale: string | null;
  gone: () => void;
}) {
  const hub = useHub();
  const { id, readAt, kept, expiresAt } = summary;
  const [saving, setSaving] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const error = readAt === null ? readError : saveError;
  const release = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!ready || readAt !== null || error) return;
    let active = true;
    let frame = 0;
    const visible = () => {
      cancelAnimationFrame(frame);
      if (document.visibilityState === "hidden") return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (!active || document.visibilityState === "hidden") return;
          document.removeEventListener("visibilitychange", visible);
          hub.readPage(id).then(
            (r) => {
              if (active && r.gone) gone();
            },
            (e) => {
              if (active) setReadError(fix(e));
            },
          );
        });
      });
    };
    document.addEventListener("visibilitychange", visible);
    visible();
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [hub, id, ready, readAt, error, gone]);

  async function keep(value: string) {
    if (!ready || saving || readAt === null) return;
    setSaving(true);
    setSaveError(null);
    try {
      if ((await hub.keepPage(id, value === "keep")).gone) gone();
    } catch (e) {
      setSaveError(fix(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Pane alt style={{ paddingBlock: 20, flexWrap: "wrap" }}>
      <div style={{ flex: "1 1 10rem" }}>
        <div className="lab">How long it stays</div>
        <output className="d ink">
          {stale ??
            error ??
            (saving
              ? "Saving…"
              : kept
                ? "Until you let it go."
                : expiresAt !== null
                  ? `It goes on ${date.format(expiresAt)}.`
                  : "Seven days after you read it.")}
        </output>
      </div>
      {error && ready && readAt === null ? (
        <Key onClick={() => setReadError(null)}>Try again</Key>
      ) : (
        <Seg
          label="How long it stays"
          options={[
            { value: "week", label: "7 days" },
            { value: "keep", label: "Keep" },
          ]}
          disabled={!ready || saving || readAt === null}
          value={kept ? "keep" : "week"}
          onChange={(value) => {
            if (value === "week") release.current?.showModal();
            else void keep(value);
          }}
        />
      )}
      {ready && kept && (
        <dialog
          ref={release}
          className="release-page"
          aria-labelledby="release-title"
          aria-describedby="release-warning"
        >
          <h2 id="release-title">Stop keeping it?</h2>
          <p id="release-warning">
            This page disappears now if its seven days are up or a newer edition has arrived.
          </p>
          <div className="row">
            <Key variant="line" onClick={() => release.current?.close()}>
              Cancel
            </Key>
            <Key
              onClick={() => {
                release.current?.close();
                void keep("week");
              }}
            >
              Stop keeping
            </Key>
          </div>
        </dialog>
      )}
    </Pane>
  );
}
