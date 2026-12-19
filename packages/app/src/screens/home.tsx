import { useHub, useLive, useNow } from "../hub/react.tsx";
import type { Ask, HubInfo, Shrimp } from "../hub/types.ts";
import type { Route } from "../nav/routes.ts";
import { Icon, KindIcon } from "../ui/icons.tsx";
import { ago, breakable, Pane, Screen } from "../ui/kit.tsx";
import { Thumb } from "../ui/device.tsx";
import { notBack, notBackWords, restarting } from "../hub/restart.ts";
import { SentHome } from "./sent.tsx";
import { RESTARTING, settingsLine, UpdateHome, updateTitle } from "./updates.tsx";

/** The byline's right side and the headline while the link is not up. */
export function linkWords(h: HubInfo): { right: string; title: string | null; fix?: string } {
  switch (h.link.kind) {
    case "connected":
      return { right: "Connected", title: null };
    case "connecting":
      return { right: "Connecting…", title: "Connecting" };
    case "lost":
      return {
        right: "Reconnecting…",
        title: "Reconnecting",
        fix: `Lost ${h.name}. Trying again by itself; check that the hub's computer is on.`,
      };
    case "refused":
      return { right: "Not connected", title: "Can't connect", fix: h.link.fix };
  }
}

export const shrimpLabel = (s: Shrimp) => `${s.name}'s screen: ${s.showing}`;

/**
 * What the app opens on. The headline is the state ("All calm", "Needs you"); from the top: one
 * orange pane per ask, the newest first, then Shrimps, Sent to you, Apps, Connections and Settings in an
 * order that never changes. Only the orange panes come and go. A pane that needs you opens the
 * ask; it has no Yes of its own. No strip: nothing to go back to, no action for all of it.
 */
export function Home() {
  const hub = useHub();
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  const asks = useLive(hub.asks).filter((a) => !a.answered);
  const apps = useLive(hub.apps);
  const pages = useLive(hub.pages);
  const unread = Array.isArray(pages) ? pages.filter((p) => p.readAt === null) : [];
  const sent = pages !== "unsupported" && info.link.kind !== "refused";
  const conns = useLive(hub.connections);
  const settings = useLive(hub.settings);
  const now = useNow();
  const updates = useLive(hub.updates);
  // The hub restarting into its update is part of the update, not a lost link; one that has not
  // come back from it in time gets the link's own words, and why.
  const link = restarting(updates, info, now)
    ? { right: RESTARTING, title: null, fix: undefined }
    : notBack(updates, info, now)
      ? { ...linkWords(info), fix: notBackWords(info.name) }
      : linkWords(info);

  const on = apps.filter((a) => a.on).length;
  const connected = conns.filter((c) => c.state !== "available");
  const out = conns.filter((c) => c.state === "signed-out");
  const more = conns.length - connected.length;
  const connDetail = out.length
    ? `${out.map((c) => c.name).join(", ")}: sign in again`
    : `${connected.map((c) => c.name).join(", ") || "None yet"}${more ? ` · ${more} more to add` : ""}`;
  const assistant = settings.roles.find((r) => r.id === "assistant");

  return (
    <Screen
      kind="home"
      name={info.name}
      right={link.right}
      title={
        updateTitle(updates, info, now) ??
        link.title ??
        (asks.length || updates?.question
          ? "Needs you"
          : unread.length
            ? "News for you"
            : "All calm")
      }
      sub={link.fix}
      strip={false}
    >
      <UpdateHome />
      {asks.map((a) => (
        <AskPane key={a.id} ask={a} now={now} />
      ))}
      <ShrimpsPane shrimps={shrimps} />
      {sent && <SentHome pages={pages} unread={unread} now={now} />}
      <Section
        alt={sent}
        kind="app"
        name="Apps"
        detail={`${on} on · ${apps.length - on} paused`}
        to={{ name: "apps" }}
      />
      <Section
        alt={!sent}
        need={out.length > 0}
        kind="plug"
        name="Connections"
        detail={connDetail}
        to={{ name: "connections" }}
      />
      <Section
        alt={sent}
        kind="settings"
        name="Settings"
        detail={
          settingsLine(updates) ??
          `${assistant?.provider ?? "No assistant"} · ${settings.secrets.store.split(",")[0]}`
        }
        to={{ name: "settings" }}
      />
    </Screen>
  );
}

function AskPane({ ask: a, now }: { ask: Ask; now: number }) {
  const when = ago(a.at, now);
  const also = a.on.length
    ? `Also on ${a.on.join(" and ")} · ${when === "now" ? "just now" : when}`
    : when;
  return (
    <Pane
      need
      minHeight={150}
      to={{ name: "ask", id: a.id }}
      label={`${a.from} asks: ${a.headline ?? a.question}. ${also}. Open it.`}
    >
      <div className="col" style={{ padding: "18px 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 22 }}>
          <KindIcon kind={a.kind} size={22} />
          <div style={{ fontSize: "0.9375rem", lineHeight: "1.25rem", fontWeight: 600, flex: 1 }}>
            {a.from}
          </div>
        </div>
        <div className="n" style={{ marginTop: 8, fontSize: "1.75rem", lineHeight: "2rem" }}>
          {breakable(a.headline ?? a.question)}
        </div>
        <div className="d" style={{ marginTop: 6 }}>
          {also}
        </div>
      </div>
      <div className="disc fill big">
        <Icon name="arrow" size={24} />
      </div>
    </Pane>
  );
}

function ShrimpsPane({ shrimps }: { shrimps: Shrimp[] }) {
  const open: Route = { name: "shrimps" };
  if (shrimps.length === 0)
    return (
      <Section
        alt
        kind="device"
        name="Shrimps"
        detail="None paired yet"
        to={{ name: "pair", first: false }}
      />
    );
  if (shrimps.length === 1) {
    const s = shrimps[0]!;
    return (
      <Pane alt minHeight={164} to={open} label={`Shrimps: ${s.name}, ${s.where}, ${s.showing}`}>
        <Thumb shrimp={s.id} px={116} label={shrimpLabel(s)} />
        <div className="col" style={{ padding: "16px 0" }}>
          <div className="n big">{s.name}</div>
          <div className="d" style={{ marginTop: 2 }}>
            {s.where}
            {s.firmware && /^\d/.test(s.firmware.version) ? ` · ${s.firmware.version}` : ""}
            {s.battery !== undefined ? ` · ${s.battery}%` : ""}
          </div>
          <div
            className="t"
            style={{ fontSize: "1.0625rem", lineHeight: "1.375rem", marginTop: 8 }}
          >
            {s.showing}
          </div>
        </div>
      </Pane>
    );
  }
  // Two (and more, two to a row) share the pane, side by side.
  return (
    <Pane
      alt
      minHeight={200}
      to={open}
      label={`Shrimps: ${shrimps.map((s) => `${s.name}, ${s.brief}`).join("; ")}`}
      style={{ gap: 22, alignItems: "flex-start", padding: "22px 28px", flexWrap: "wrap" }}
    >
      {shrimps.map((s) => (
        <div key={s.id} style={{ flex: "1 1 120px", minWidth: 0 }}>
          <Thumb shrimp={s.id} px={104} label={shrimpLabel(s)} />
          <div
            className="n"
            style={{ fontSize: "1.375rem", lineHeight: "1.625rem", marginTop: 10 }}
          >
            {s.name}
          </div>
          <div className="d" style={{ fontSize: "0.9375rem", lineHeight: "1.25rem" }}>
            {s.brief}
          </div>
        </div>
      ))}
    </Pane>
  );
}

function Section({
  kind,
  name,
  detail,
  to,
  alt,
  need,
}: {
  kind: "app" | "plug" | "settings" | "device";
  name: string;
  detail: string;
  to: Route;
  alt?: boolean;
  need?: boolean;
}) {
  const cut = need ? "var(--bg)" : alt ? "var(--bg2)" : "var(--bg)";
  return (
    <Pane alt={alt && !need} need={need} minHeight={86} to={to} label={`${name}: ${detail}`}>
      <KindIcon kind={kind} size={34} cut={cut} />
      <div className="col" style={{ padding: "12px 0" }}>
        <div className="n">{name}</div>
        <div className="d">{detail}</div>
      </div>
      <span style={{ color: "var(--dim)" }}>
        <Icon name="chev" size={24} />
      </span>
    </Pane>
  );
}
