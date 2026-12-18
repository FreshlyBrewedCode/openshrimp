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
    : "Your browser's push service (Google's, Mozilla's or Apple's)";

function previewWords({ on, pages, preview }: Notifications) {
  if (!preview)
    return pages ? "“Your assistant sent you something.”" : "Only who asks, in general words.";
  if (!pages) return "Who asks and the question, cut short.";
  return on ? "Who asks and the question, or just the page title." : "Only the page title.";
}

/**
 * Notifications (Web Push, #292): two switches, off by default; what a notification shows; who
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
  const active = n.on || n.pages === true;
  const offersPages = n.pages !== undefined;
  const set = (on: boolean, preview: boolean, pages = n.pages) => {
    setBusy(true);
    setTest(null);
    // Not awaited before the call: the permission is asked inside this press.
    hub
      .setNotifications(on, preview, pages)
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
  const choice = (
    name: string,
    label: string,
    on: boolean,
    change: (v: boolean) => void,
    detail: string,
    alt: boolean,
  ) => (
    <Pane alt={alt} minHeight={108}>
      <div className="col" style={{ padding: "16px 0" }}>
        <div className="n">{name}</div>
        <div className="d" style={{ marginTop: 4 }}>
          {detail}
        </div>
      </div>
      {(n.can === "yes" || on) && (
        <Seg
          label={label}
          value={on ? "on" : "off"}
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          disabled={busy}
          onChange={(v) => change(v === "on")}
        />
      )}
    </Pane>
  );
  return (
    <Screen
      kind="settings"
      name="Settings"
      title="Notifications"
      sub={
        cannot ??
        (n.lapsed
          ? `${info.name} has a new notification key. Turn notifications on again.`
          : "Even when the app is closed.")
      }
      strip={
        <Strip>
          {active && (
            <Key variant="line" onClick={sendTest} disabled={busy || test === "Sending…"}>
              Send a test
            </Key>
          )}
        </Strip>
      }
    >
      {test && (
        <Pane>
          <output className="d ink">{test}</output>
        </Pane>
      )}
      {choice(
        "Questions",
        "Notifications for questions",
        n.on,
        (on) => set(on, n.preview),
        "When nobody answers at the desk within a few seconds.",
        true,
      )}
      {offersPages &&
        choice(
          "Sent to you",
          "Notifications for sent pages",
          n.pages === true,
          (pages) => set(n.on, n.preview, pages),
          n.preview
            ? "With “Show the text” on, a new page shows its title."
            : "When a page arrives. With this off, it still waits in the app.",
          false,
        )}
      {active &&
        choice(
          "Show the text",
          "Show the text in notifications",
          n.preview,
          (preview) => set(n.on, preview),
          `${previewWords(n)} ${device === "phone" ? "Anyone can see it on a locked phone." : "Anyone at this computer can see it."}`,
          offersPages,
        )}
      <Pane alt={active !== offersPages} minHeight={110}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Who sees what</div>
          <div className="d ink" style={{ marginTop: 5 }}>
            {service()} sees when a notification goes out, never what it says. The text is encrypted
            for this {device}.
          </div>
        </div>
      </Pane>
    </Screen>
  );
}
