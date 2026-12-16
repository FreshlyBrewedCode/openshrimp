import { useState } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import { HubError, type HeadlineSource } from "../hub/types.ts";
import { Icon } from "../ui/icons.tsx";
import { Key, Pane, Screen, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

/** What a save said: at once, or at the hub's next start. */
const savedWords = (applies: "now" | "restart") =>
  applies === "now"
    ? "Saved. The next headline uses it."
    : "Saved. Your hub takes it when it starts again.";

/**
 * Agent headlines (#213; Settings › Cheap model › Headlines): where they come from, as
 * `brain.json`'s `agentHeadlineSource` (off first, as every switch in the app), each with what it
 * sends and where in the hub's words, and the owner's style (`agentHeadlineStyle`, at most
 * `styleMax` characters). The hub writes the file and checks the same limits.
 */
export function HeadlinesPage() {
  const hub = useHub();
  const say = useSay();
  const h = useLive(hub.settings).headlines;
  const [busy, setBusy] = useState<HeadlineSource | "style" | null>(null);
  // The style as typed; null: not edited, the hub's own shows.
  const [draft, setDraft] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  if (!h) return <Screen kind="settings" name="Settings" title="Not here" strip={<Strip />} />;
  const locked = h.problem !== undefined;
  const style = draft ?? h.style;
  const changed = draft !== null && draft.trim() !== h.style;
  const tooLong = style.length > h.styleMax;
  const pick = async (source: HeadlineSource) => {
    if (locked || busy) return;
    setBusy(source);
    setSaid(null);
    try {
      const applies = await hub.setHeadlines({ source });
      if (applies === "restart") setSaid(savedWords(applies));
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (locked || busy || !changed || tooLong) return;
    setBusy("style");
    setSaid(null);
    try {
      const applies = await hub.setHeadlines({ style: style.trim() });
      setDraft(null);
      setSaid(savedWords(applies));
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Screen
      kind="settings"
      name="Settings"
      title="Headlines"
      sub="What the cheap model writes an agent's headline from, and in what words."
      strip={
        <Strip>
          <Key
            disabled={locked || !changed || tooLong || busy !== null}
            onClick={() => void save()}
          >
            {busy === "style" ? "Saving…" : "Save"}
          </Key>
        </Strip>
      }
    >
      {h.problem && (
        <p className="d ink" style={{ padding: "0 28px 14px" }}>
          {h.problem}
        </p>
      )}
      <fieldset aria-label="What headlines are made from" disabled={locked}>
        {h.sources.map((o, i) => {
          const on = h.source === o.id;
          return (
            <label
              key={o.id}
              className={`pane${i % 2 === 0 ? " alt" : ""}`}
              style={{ minHeight: 96, cursor: locked ? "default" : "pointer" }}
            >
              <input
                type="radio"
                className="sr-only"
                name="headline-source"
                checked={on}
                onChange={() => void pick(o.id)}
              />
              <span className="col" style={{ padding: "14px 0" }}>
                <span className="n" style={{ display: "block" }}>
                  {o.label}
                  {on && h.isDefault ? " · the default" : ""}
                </span>
                <span className="d" style={{ display: "block" }}>
                  {busy === o.id ? "Switching…" : o.words}
                </span>
              </span>
              <span className={`disc${on ? " fill" : ""}`} aria-hidden="true">
                {on && <Icon name="check" size={22} stroke={3} />}
              </span>
            </label>
          );
        })}
      </fieldset>
      {h.note && (
        <Pane alt={h.sources.length % 2 === 0} minHeight={80}>
          <div className="col" style={{ padding: "14px 0" }}>
            <div className="d ink">{h.note}</div>
          </div>
        </Pane>
      )}
      <div style={{ padding: "22px 0 0" }}>
        <label
          className="lab"
          htmlFor="headline-style"
          style={{ display: "block", padding: "0 28px" }}
        >
          Your style
        </label>
        <p className="d" id="headline-style-about" style={{ padding: "4px 28px 0" }}>
          A few words of your own, for example names for kinds of sessions. They go to the cheap
          model with each headline and change only the wording: the headline stays short and in your
          prompt's language.
        </p>
        <textarea
          id="headline-style"
          className="join-input style-input"
          rows={3}
          value={style}
          disabled={locked}
          placeholder="Say Review, Fix or Plan first."
          autoCapitalize="sentences"
          enterKeyHint="done"
          aria-describedby="headline-style-about headline-style-count"
          onChange={(e) => {
            setDraft(e.target.value);
            setSaid(null);
          }}
          onKeyDown={(e) => {
            // One line: Enter saves (the hub makes the style one line anyway).
            if (e.key === "Enter") {
              e.preventDefault();
              void save();
            }
          }}
        />
        <output
          id="headline-style-count"
          className={`d${tooLong ? " ink" : ""}`}
          style={{ display: "block", padding: "10px 28px 0" }}
        >
          {tooLong
            ? `${style.length} of ${h.styleMax} characters: ${style.length - h.styleMax} too many.`
            : `${style.length} of ${h.styleMax} characters.`}
          {said ? ` ${said}` : ""}
        </output>
      </div>
    </Screen>
  );
}
