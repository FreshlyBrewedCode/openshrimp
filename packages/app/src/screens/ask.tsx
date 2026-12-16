import { useEffect, useState } from "react";
import { ANSWERED_MS } from "@openshrimp/os";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import { HubError, type Ask, type AskOption } from "../hub/types.ts";
import { useNav } from "../nav/router.tsx";
import { Icon } from "../ui/icons.tsx";
import { ago, breakable, Key, Screen, Strip } from "../ui/kit.tsx";

/** How long a cold-opened ask waits for the asks to arrive before it says the ask is gone. */
export const ASKS_ARRIVE_MS = 1500;

/**
 * An ask, opened: the device's ask at phone size. The orange pane grown to the whole screen, the
 * question as the headline, the detail the shrimp has no room for on the calm surface (text only),
 * and the two answers in the strip with yes on the right. Phone and shrimp both show it; the
 * first answer counts. After an answer both show it for a second (the device's "got it"), then
 * the phone goes back to where you were.
 */
export function AskScreen({ id }: { id: string }) {
  const hub = useHub();
  const nav = useNav();
  const now = useNow();
  const live = useLive(hub.asks).find((a) => a.id === id);
  // The ask leaves the hub's list a second after it is answered; the screen keeps the last copy.
  const [seen, setSeen] = useState<Ask | undefined>(live);
  if (live && live !== seen) setSeen(live);
  const [mine, setMine] = useState<string | null>(null);
  const [lost, setLost] = useState<{ by: string; label: string } | null>(null);
  const [fix, setFix] = useState<string | null>(null);
  const a = live ?? seen;
  // Nothing is answerable while the link is down: the strip says so, the keys wait.
  const hubInfo = useLive(hub.hub);
  const up = hubInfo.link.kind === "connected";
  const hubName = hubInfo.name;

  // Our answer counted: hold it a second, then back.
  useEffect(() => {
    if (!mine) return;
    const t = setTimeout(nav.back, ANSWERED_MS);
    return () => clearTimeout(t);
  }, [mine, nav.back]);

  // Opened cold (a tap on a notification): the asks arrive a moment after the link is up, so
  // "gone" waits for that moment rather than say so before the list is there.
  const [settledOn, setSettledOn] = useState<object | null>(null);
  const link = hubInfo.link;
  useEffect(() => {
    if (!up) return;
    const t = setTimeout(() => setSettledOn(link), ASKS_ARRIVE_MS);
    return () => clearTimeout(t);
  }, [up, link]);
  const settled = up && settledOn === link;

  if (!a)
    return !settled ? (
      <Screen
        kind="agent"
        name="Asks"
        title="Opening the question…"
        sub={up ? undefined : `Waiting for ${hubName}.`}
        strip={<Strip />}
      />
    ) : (
      <Screen
        kind="agent"
        name="Asks"
        title="Already answered"
        sub="This ask is gone: it was answered, or taken back."
        strip={<Strip />}
      />
    );

  // Whose answer shows: ours once it counted, else one a shrimp gave first.
  const shrimpFirst = a.answered && a.answered.by === "shrimp" && !mine ? a.answered : null;
  const chosen = mine ?? shrimpFirst?.value ?? null;
  const by = lost?.by ?? shrimpFirst?.shrimp ?? "Your shrimp";
  const label = (o: AskOption) => o.label;
  const answer = async (o: AskOption) => {
    setFix(null);
    try {
      // What this screen showed: a question replaced meanwhile is refused, never answered blind.
      const r = await hub.answer(a.id, o.value, a.rev);
      if (r.counted) setMine(o.value);
      else setLost({ by: r.by, label: r.label });
    } catch (e) {
      setFix(e instanceof HubError ? e.fix : "Your answer did not reach the hub. Try again.");
    }
  };
  const on = a.on.join(" and ");
  const line =
    !up && !chosen
      ? "Your hub is out of reach, so this can't be answered here right now. Your shrimp may still show it."
      : mine
        ? `Answered here. ${on || "Your shrimp"} shows your ${label(a.options.find((o) => o.value === mine)!)} too, then both move on.`
        : chosen
          ? `${by} answered first: ${lost?.label ?? a.options.find((o) => o.value === chosen)?.label}.`
          : on
            ? `${on} ${a.on.length > 1 ? "ask" : "asks"} the same. Whichever answers first counts.`
            : null;

  const key = (o: AskOption, side: 0 | 1) => {
    if (chosen)
      return o.value === chosen ? (
        <Key key={o.value} label={`${o.label}, chosen`}>
          <Icon name="check" size={22} stroke={3} />
          {o.label}
        </Key>
      ) : (
        <Key key={o.value} variant="dim" disabled>
          {o.label}
        </Key>
      );
    return (
      <Key key={o.value} variant={side === 0 ? "line" : "fill"} onClick={() => void answer(o)}>
        {o.label}
      </Key>
    );
  };

  const d = a.detail;
  return (
    <Screen
      need
      kind={a.kind}
      name={a.from}
      right={chosen ? "answered" : ago(a.at, now)}
      title={breakable(a.headline ?? a.question)}
      strip={
        <Strip back={!mine}>
          {(up || chosen) && key(a.options[0], 0)}
          {(up || chosen) && key(a.options[1], 1)}
        </Strip>
      }
    >
      {d && (
        <div
          className="calm"
          style={{ background: "var(--bg)", color: "var(--fg)", padding: "20px 28px 22px" }}
        >
          {d.fields?.map((f, i) => (
            <div
              key={`${i}:${f.label}`}
              style={{ display: "flex", gap: 14, alignItems: "baseline", minHeight: 28 }}
            >
              <div className="lab" style={{ width: 68, flex: "none" }}>
                {f.label}
              </div>
              <div
                className="t"
                style={{
                  fontSize: "1.0625rem",
                  lineHeight: "1.375rem",
                  minWidth: 0,
                  overflowWrap: "anywhere",
                }}
              >
                {f.value}
              </div>
            </div>
          ))}
          {d.body && (
            <p
              className="d ink"
              style={{ marginTop: d.fields?.length ? 12 : 0, whiteSpace: "pre-line" }}
            >
              {d.body}
            </p>
          )}
          {d.note && (
            <p className="d" style={{ marginTop: 10 }}>
              {d.note}
            </p>
          )}
        </div>
      )}
      {line && (
        <output className="d" style={{ padding: "22px 28px 0" }}>
          {line}
        </output>
      )}
      {fix && (
        <p className="d" role="alert" style={{ padding: "12px 28px 0" }}>
          {fix}
        </p>
      )}
    </Screen>
  );
}
