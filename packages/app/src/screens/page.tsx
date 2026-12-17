import { evaluateTime, type PagePart } from "@openshrimp/schema";
import { useState, useEffect } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import type { PageReader } from "../hub/types.ts";
import { Icon, KindIcon } from "../ui/icons.tsx";
import { Screen, Strip } from "../ui/kit.tsx";
import "./page.css";

// A deliberately tiny Markdown dialect. Unrecognised markup stays visible text.
function inline(text: string) {
  return text
    .split(/(\*\*[^*]+\*\*)/)
    .map((s, i) => (i % 2 ? <strong key={i}>{s.slice(2, -2)}</strong> : s));
}
function Markdown({ text }: { text: string }) {
  const blocks = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!;
    if (line.startsWith("## ")) blocks.push(<h2 key={i}>{inline(line.slice(3))}</h2>);
    else if (line.startsWith("- ")) {
      const items = [line];
      while (lines[i]?.startsWith("- ")) items.push(lines[i++]!);
      blocks.push(
        <ul key={i}>
          {items.map((s, n) => (
            <li key={n}>{inline(s.slice(2))}</li>
          ))}
        </ul>,
      );
    } else if (line) blocks.push(<p key={i}>{inline(line)}</p>);
  }
  return <section>{blocks}</section>;
}

function Chart({ part: p }: { part: Extract<PagePart, { points: unknown }> }) {
  const max = Math.max(0, ...p.points.map((d) => d.value)) || 1;
  return (
    <figure>
      <h2>{p.title}</h2>
      <div className="plot" data-chart={p.type}>
        {p.points.map((d, i) => (
          <div className="sample" key={i}>
            <strong>
              {d.value} {p.unit}
            </strong>
            <span
              aria-hidden
              style={{ "--fraction": d.value / max } as import("react").CSSProperties}
            />
            <div>{d.label}</div>
          </div>
        ))}
      </div>
      <figcaption>{p.caption}</figcaption>
    </figure>
  );
}

function Timer({
  part: p,
  reader,
  online,
}: {
  part: Extract<PagePart, { type: "Value" }>;
  reader: PageReader;
  online: boolean;
}) {
  // Schedule on this deadline's second boundary. Independent one-second
  // intervals can otherwise show different seconds for almost a full beat.
  const [now, setNow] = useState(Date.now);
  const end = p.time && Date.parse(p.time.$countdown);
  const offset = reader.offset;
  useEffect(() => {
    if (end === null) return;
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      const at = Date.now();
      setNow(at);
      const left = end! - at - offset;
      if (left > 0) timer = setTimeout(refresh, (left % 1000) + 5);
    }
    refresh();
    return () => clearTimeout(timer);
  }, [end, offset]);
  return (
    <section className="page-timer">
      <h2>
        <KindIcon kind="timer" size={24} cut="var(--bg2)" />
        {p.label}
      </h2>
      {p.time ? <time>{evaluateTime(p.time, now + offset)}</time> : <span>Timer removed</span>}
      {!online && p.time && <small>Counting from the last time the hub sent.</small>}
    </section>
  );
}

function List({
  part: p,
  reader,
  online,
}: {
  part: Extract<PagePart, { type: "List" }>;
  reader: PageReader;
  online: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const list = p.source;
  if (!list)
    return (
      <section>
        <h2>{p.label}</h2>
        <p>This list is gone. Ask for a new one if you still need it.</p>
      </section>
    );
  const tick = async (id: string, done: boolean) => {
    setPending(true);
    setError("");
    try {
      await reader.check(list.rev, id, done);
    } catch {
      setError("Check the latest list before trying again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <section>
      <div className="list-heading">
        <h2>{p.label}</h2>
        <small>
          {list.rows.filter((r) => r.done).length} of {list.rows.length} done
        </small>
      </div>
      {!online && (
        <output>
          <small>Last known list. You can tick it when the hub is back.</small>
        </output>
      )}
      {list.rows.map((r) => (
        <label key={r.id}>
          <input
            type="checkbox"
            checked={r.done}
            disabled={!online || pending}
            onChange={() => void tick(r.id, !r.done)}
          />
          <span>{r.done && <Icon name="check" size={18} />}</span>
          {r.text}
        </label>
      ))}
      {error && <small role="alert">{error}</small>}
    </section>
  );
}

export function SentPage() {
  const { page } = useHub();
  return page ? (
    <Reader reader={page} />
  ) : (
    <Screen kind="list" name="Sent to you" title="This one is gone" strip={<Strip />} />
  );
}

function Reader({ reader }: { reader: PageReader }) {
  const page = useLive(reader.document);
  const online = useLive(useHub().hub).link.kind === "connected";
  const sent =
    page && new Date(page.sent).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return (
    <Screen
      kind="list"
      name="From your assistant"
      right={sent}
      title={page?.title ?? "Opening…"}
      strip={<Strip />}
    >
      <article className="sent-page">
        {page?.parts.map((p, i) => {
          switch (p.type) {
            case "Markdown":
              return <Markdown key={i} text={p.text} />;
            case "Value":
              return <Timer key={i} part={p} reader={reader} online={online} />;
            case "List":
              return <List key={i} part={p} reader={reader} online={online} />;
            case "Bars":
            case "Trend":
              return <Chart key={i} part={p} />;
          }
        })}
      </article>
    </Screen>
  );
}
