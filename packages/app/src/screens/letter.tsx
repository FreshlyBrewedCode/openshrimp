import {
  pageDestination,
  parsePageMarkdown,
  type Page,
  type PagePart,
  type PageSpan,
} from "@openshrimp/schema";
import { memo, useLayoutEffect, useRef, type CSSProperties } from "react";
import { Icon } from "../ui/icons.tsx";

function spans(items: PageSpan[]) {
  return items.map((s, i) => (s.type === "bold" ? <strong key={i}>{s.text}</strong> : s.text));
}

function Part({ part }: { part: PagePart }) {
  switch (part.type) {
    case "Text":
      return parsePageMarkdown(part.markdown)?.map((block, i) => {
        switch (block.type) {
          case "paragraph":
            return <p key={i}>{spans(block.spans)}</p>;
          case "heading":
            return <h2 key={i}>{spans(block.spans)}</h2>;
          case "bullets":
            return (
              <ul key={i}>
                {block.items.map((item, j) => (
                  <li key={j}>{spans(item)}</li>
                ))}
              </ul>
            );
        }
      });
    case "Link": {
      const dest = pageDestination(part.url);
      if (!dest) return null;
      return (
        <a className="destination" href={dest.href} target="_blank" rel="noopener noreferrer">
          <Icon name="globe" />
          <span className="col">
            <bdi>{part.label}</bdi>
            <span className="d">
              <bdi dir="ltr">{dest.host}</bdi> · opens your browser
            </span>
          </span>
          <Icon name="arrow" size={20} />
        </a>
      );
    }
    case "Comparison":
    case "Trend":
      return <Plot part={part} />;
  }
}

type FigurePart = Extract<PagePart, { type: "Trend" | "Comparison" }>;

function Plot({ part }: { part: FigurePart }) {
  const plot = useRef<HTMLOListElement>(null);
  const max = Math.max(...part.samples.map((s) => s.value ?? 0));
  const empty = part.samples.every((s) => s.value === null);

  // Try equal columns at the actual font and measure. In rows the labels can wrap freely.
  useLayoutEffect(() => {
    const list = plot.current;
    if (!list || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      list.classList.add("columns");
      if (Array.from(list.children).some((item) => item.scrollWidth > item.clientWidth))
        list.classList.remove("columns");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(list);
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  }, [part]);

  // Keep the unit visible when the title doesn't already name it.
  const unitInTitle = part.title
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .includes(part.unit.toLowerCase());
  return (
    <figure>
      <h2>
        {part.title}
        {!unitInTitle && ` · ${part.unit}`}
      </h2>
      {!empty && (
        <ol ref={plot} className={`plot ${part.type}`} aria-label={part.unit}>
          {part.samples.map(({ label, value }, i) => (
            <li key={i}>
              <span>{label}</span>
              <strong>{value ?? "No count"}</strong>
              {value !== null && value > 0 && (
                <i aria-hidden="true" style={{ "--fraction": value / max } as CSSProperties} />
              )}
            </li>
          ))}
        </ol>
      )}
      <figcaption>
        {empty && "No readings. "}
        {part.caption}
      </figcaption>
    </figure>
  );
}

export const Letter = memo(function Letter({ page }: { page: Page }) {
  return (
    <article className="letter">
      {page.parts.map((part) => (
        <Part key={part.id} part={part} />
      ))}
    </article>
  );
});
