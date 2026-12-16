import { useEffect, useState } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import { HubError, type Notifications } from "../hub/types.ts";
import { isIos, thisDevice } from "../phone/support.ts";
import { Key, Pane, Screen, Seg, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

/** Why this phone can't have notifications now, in one line; null when it can. */
export function cannotWords(
  can: Notifications["can"],
  hub: string,
  device: "phone" | "browser" = thisDevice(),
): string | null {
  switch (can) {
    case "yes":
      return null;
    case "install":
      return "On an iPhone, only the app on your Home Screen gets notifications: in Safari, Share › Add to Home Screen, then open it from there.";
    case "blocked":
      return device === "phone"
        ? "Notifications are blocked for OpenShrimp. Allow them in your phone's settings, then come back."
        : "Notifications are blocked for OpenShrimp. Allow them in the browser's settings for this site, then come back.";
    case "unsupported":
      return "This browser can't show notifications from a web app.";
    case "hub":
      return `${hub} can't send notifications: update it, or give it a data folder and a secret store.`;
  }
}

/** Whose push service carries the notification: Apple's on an iPhone, else the browser maker's. */
const service = () =>
  typeof navigator !== "undefined" && isIos()
    ? "Apple's push service"
    : "your browser's push service (Google's, Mozilla's or Apple's)";

/**
 * Notifications (Web Push, #292): one switch, off by default; what a notification shows; who
 * sees what; a test. Turning it on asks the phone's permission, so the switch calls the client
 * straight from the press.
 */
export function NotificationsPage() {
  const hub = useHub();
  const say = useSay();
  const info = useLive(hub.hub);
  const n = useLive(hub.notifications);
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => hub.prepareNotifications?.(), [hub]);
  const cannot = cannotWords(n.can, info.name);
  const device = thisDevice();
  const set = (on: boolean, preview: boolean) => {
    setBusy(true);
    setTest(null);
    // Not awaited before the call: the permission is asked inside this press.
    hub
      .setNotifications(on, preview)
      .catch((e: unknown) => say(e instanceof HubError ? e.fix : "That did not work. Try again."))
      .finally(() => setBusy(false));
  };
  const sendTest = () => {
    setTest("Sending…");
    hub
      .testNotification()
      .then((r) => setTest(r.text))
      .catch((e: unknown) => setTest(e instanceof HubError ? e.fix : "That did not work."));
  };
  return (
    <Screen
      kind="settings"
      name="Settings"
      title="Notifications"
      sub="When something asks you while the app is closed."
      strip={
        <Strip>
          {n.on && (
            <Key variant="line" onClick={sendTest} disabled={test === "Sending…"}>
              Send a test
            </Key>
          )}
        </Strip>
      }
    >
      <Pane alt minHeight={128}>
        <div className="col" style={{ padding: "16px 0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div className="n big" style={{ flex: 1, minWidth: 0 }}>
              Questions
            </div>
            {n.can !== "hub" && (n.can === "yes" || n.on) && (
              <Seg
                label="Notifications for questions"
                value={n.on ? "on" : "off"}
                options={[
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => !busy && set(v === "on", n.preview)}
              />
            )}
          </div>
          <div className="d" style={{ marginTop: 4 }}>
            {busy
              ? "One moment…"
              : n.on
                ? `On for this ${device}: an agent's, an app's or your assistant's question shows here once, a few seconds after it came, if nobody answered it at the desk.`
                : n.lapsed
                  ? `Off: ${info.name} has a new notification key, so this ${device}'s subscription stopped working. Turn them on again.`
                  : "Off. Your hub sends nothing for it."}
          </div>
          {cannot && (
            <div className="d ink" style={{ marginTop: 6 }}>
              {cannot}
            </div>
          )}
          {test && (
            <output className="d ink" style={{ marginTop: 6, display: "block" }}>
              {test}
            </output>
          )}
        </div>
      </Pane>
      {n.on && (
        <Pane minHeight={128}>
          <div className="col" style={{ padding: "16px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div className="n" style={{ flex: 1, minWidth: 0 }}>
                Show the text
              </div>
              <Seg
                label="Show the question in the notification"
                value={n.preview ? "on" : "off"}
                options={[
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => !busy && set(true, v === "on")}
              />
            </div>
            <div className="d" style={{ marginTop: 4 }}>
              {n.preview
                ? "Who asks and the question, cut short."
                : "Only who asks, in general words: “An agent asks you something”."}{" "}
              {device === "phone"
                ? "A locked phone shows notifications to anyone who picks it up."
                : "Anyone at this computer sees them."}
            </div>
          </div>
        </Pane>
      )}
      <Pane alt={n.on} minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Who sees what</div>
          <div className="d ink" style={{ marginTop: 5 }}>
            {info.name} sends each notification through {service()}
            {`. It sees that one was sent and when, never what it says: the text is encrypted for this ${device}. Off, your hub sends nothing and calls no one.`}
          </div>
        </div>
      </Pane>
    </Screen>
  );
}
