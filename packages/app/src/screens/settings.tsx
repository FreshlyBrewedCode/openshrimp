import { useState } from "react";
import { useHub, useLive, useNow } from "../hub/react.tsx";
import { HubError, type Notifications, type Role } from "../hub/types.ts";
import type { Route } from "../nav/routes.ts";
import { Icon } from "../ui/icons.tsx";
import { useThisPhone } from "../phone/context.tsx";
import { thisDevice } from "../phone/support.ts";
import { Key, Pane, Screen, Sheet, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";
import { linkWords } from "./home.tsx";
import { playbackDetail } from "./playback.tsx";
import { updatesDetail } from "./updates.tsx";

/** The headline source in a few words: "From the first line". */
const headlineWords = ({ source }: { source: string }) =>
  source === "off" ? "Off" : source === "prompt" ? "From the whole prompt" : "From the first line";

const roleDetail = (r: Role) =>
  r.address ? `${r.model} · ${r.address}` : `over ${r.via} · model ${r.model}`;

function notificationDetail({ on, pages, preview }: Notifications) {
  if (pages) return on ? "Questions and sent pages" : "Sent pages only";
  if (on) return preview ? "Questions, with their text" : "Questions, without their text";
  return pages === undefined ? "Questions while the app is closed" : "Questions and sent pages";
}

/** The brain per role, the secret store's line, what leaves the hub, the hub itself. */
export function Settings() {
  const hub = useHub();
  const info = useLive(hub.hub);
  const s = useLive(hub.settings);
  const phone = useThisPhone();
  const notes = useLive(hub.notifications);
  const updates = useLive(hub.updates);
  const now = useNow();
  // The rows after "What leaves the hub" alternate from there.
  const before = s.roles.length + (s.playback ? 1 : 0);
  const more = (notes.can !== "hub" ? 1 : 0) + (updates ? 1 : 0);
  const row = (alt: boolean, label: string, name: string, detail: string, to?: Route) => (
    <Pane
      key={label}
      alt={alt}
      minHeight={110}
      to={to}
      label={to ? `${label}: ${name}, ${detail}` : undefined}
    >
      <div className="col" style={{ padding: "14px 0" }}>
        <div className="lab">{label}</div>
        <div className="n" style={{ marginTop: 5 }}>
          {name}
        </div>
        <div className="d">{detail}</div>
      </div>
      {to && <Icon name="chev" size={26} />}
    </Pane>
  );
  return (
    <Screen kind="settings" name={info.name} title="Settings" strip={<Strip />}>
      {s.roles.map((r, i) =>
        row(i % 2 === 0, r.title, r.provider, roleDetail(r), { name: "role", id: r.id }),
      )}
      {row(
        s.roles.length % 2 === 0,
        "Secrets are kept by",
        s.secrets.store,
        `${s.secrets.bound}${s.secrets.strongest ? " · strongest on this hub" : ""}`,
        { name: "secrets" },
      )}
      <Pane alt={s.roles.length % 2 === 1} minHeight={96}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">What leaves the hub</div>
          <div className="d ink" style={{ marginTop: 5 }}>
            {s.leaves}
          </div>
        </div>
      </Pane>
      {s.playback &&
        row(
          s.roles.length % 2 === 0,
          "Spoken replies",
          s.playback.enabled ? "On" : "Off",
          playbackDetail(s.playback),
          { name: "playback" },
        )}
      {notes.can !== "hub" &&
        row(
          before % 2 === 0,
          "Notifications",
          notes.on || notes.pages ? "On" : "Off",
          notificationDetail(notes),
          { name: "notifications" },
        )}
      {updates &&
        row(
          (before + (notes.can !== "hub" ? 1 : 0)) % 2 === 0,
          "Updates",
          `OpenShrimp ${updates.version}`,
          updatesDetail(updates, now),
          { name: "updates" },
        )}
      {row(
        (before + more) % 2 === 0,
        "The hub",
        info.name,
        `Version ${info.version} · ${linkWords(info).right}`,
      )}
      {phone &&
        row(
          (before + more) % 2 === 1,
          `This ${thisDevice()}`,
          info.phone ?? phone.name,
          `Added to ${info.name}`,
          { name: "this-phone" },
        )}
    </Screen>
  );
}

/** A role's provider and model, among those set up at the hub. */
export function RolePage({ id }: { id: Role["id"] }) {
  const hub = useHub();
  const say = useSay();
  const settings = useLive(hub.settings);
  const r = settings.roles.find((x) => x.id === id);
  const headlines = settings.headlines;
  const [busy, setBusy] = useState<string | null>(null);
  if (!r) return <Screen kind="settings" name="Settings" title="Not here" strip={<Strip />} />;
  const pick = async (provider: string, model: string) => {
    setBusy(`${provider}/${model}`);
    try {
      await hub.setRole(id, provider, model);
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const options = r.choices.flatMap((c) => c.models.map((m) => ({ ...c, model: m })));
  return (
    <Screen
      kind="settings"
      name="Settings"
      title={id === "assistant" ? "Assistant" : "Cheap model"}
      sub={r.what}
      strip={<Strip />}
    >
      <fieldset aria-label={`${r.title}'s model`}>
        {options.map((o, i) => {
          const on = r.provider === o.provider && r.model === o.model;
          const k = `${o.provider}/${o.model}`;
          return (
            <label
              key={k}
              className={`pane${i % 2 === 0 ? " alt" : ""}`}
              style={{ minHeight: 86, cursor: "pointer" }}
            >
              <input
                type="radio"
                className="sr-only"
                name={`role-${id}`}
                checked={on}
                onChange={() => void pick(o.provider, o.model)}
              />
              <span className="col" style={{ padding: "12px 0" }}>
                <span className="n" style={{ display: "block" }}>
                  {o.model}
                </span>
                <span className="d" style={{ display: "block" }}>
                  {busy === k ? "Switching…" : `${o.provider} over ${o.via}`}
                </span>
              </span>
              <span className={`disc${on ? " fill" : ""}`} aria-hidden="true">
                {on && <Icon name="check" size={22} stroke={3} />}
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="d" style={{ padding: "18px 28px 0" }}>
        Other providers and models are set up on your hub's computer.
      </p>
      {id === "cheap" && headlines && (
        <Pane
          alt
          minHeight={110}
          to={{ name: "headlines" }}
          label={`Headlines: ${headlineWords(headlines)}`}
          style={{ marginTop: 18 }}
        >
          <div className="col" style={{ padding: "14px 0" }}>
            <div className="lab">Headlines</div>
            <div className="n" style={{ marginTop: 5 }}>
              {headlineWords(headlines)}
            </div>
            <div className="d">
              {headlines.style ? `Your style: ${headlines.style}` : "No style of your own"}
            </div>
          </div>
          <Icon name="chev" size={26} />
        </Pane>
      )}
    </Screen>
  );
}

/** The secret store's line, explained. Chosen at the hub; the phone only shows it. */
export function Secrets() {
  const hub = useHub();
  const s = useLive(hub.settings).secrets;
  return (
    <Screen
      kind="settings"
      name="Settings"
      title="Secrets"
      sub="What keeps your keys and sign-ins."
      strip={<Strip />}
    >
      <Pane alt minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Kept by</div>
          <div className="n" style={{ marginTop: 5 }}>
            {s.store}
          </div>
          <div className="d">
            {s.bound}
            {s.strongest ? " · strongest on this hub" : ""}
          </div>
        </div>
      </Pane>
      <Pane minHeight={96}>
        <div className="col d ink" style={{ padding: "14px 0" }}>
          {`Your hub never sends a secret back to anyone, this ${thisDevice()} included: it says only whether one is set.`}
        </div>
      </Pane>
      {s.others.length > 0 && (
        <Pane alt minHeight={96}>
          <div className="col" style={{ padding: "14px 0" }}>
            <div className="lab">Also possible here</div>
            <div className="d ink" style={{ marginTop: 5 }}>
              {s.others.join(", ")}. Another store is chosen on your hub's computer.
            </div>
          </div>
        </Pane>
      )}
    </Screen>
  );
}

/**
 * This phone: forget its key and the hub (a short sheet). The hub's list is changed at the hub's
 * computer (Settings › Phones is later), so the sheet names the command.
 */
export function ForgetPhone() {
  const phone = useThisPhone();
  const hub = useHub();
  const info = useLive(hub.hub);
  const [busy, setBusy] = useState(false);
  if (!phone)
    return (
      <Screen
        kind="settings"
        name="Settings"
        title="Not here"
        sub="This app runs without a hub."
        strip={<Strip />}
      />
    );
  const name = info.phone ?? phone.name;
  return (
    <Sheet short under={<Settings />}>
      <Screen
        kind="settings"
        name={name}
        title={`Forget this ${thisDevice()}?`}
        sub={`It forgets its key and ${info.name}. ${info.name} still lists it as ${name} until you remove it there:`}
        strip={
          <Strip inline>
            <Key
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void phone.forget();
              }}
            >
              {busy ? "Forgetting…" : "Forget"}
            </Key>
          </Strip>
        }
      >
        <div className="cmd">
          <code className="t">openshrimp device remove {name}</code>
        </div>
        <p className="d" style={{ padding: "14px 28px 8px" }}>
          Other phones and browsers are added with openshrimp device invite and listed with
          openshrimp device list, on your hub's computer.
        </p>
      </Screen>
    </Sheet>
  );
}
