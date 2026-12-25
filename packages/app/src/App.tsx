import { useEffect, useMemo, useState } from "react";
import { useHub, useLive } from "./hub/react.tsx";
import { useNav } from "./nav/router.tsx";
import type { Route } from "./nav/routes.ts";
import { Apps } from "./screens/apps.tsx";
import { AskScreen } from "./screens/ask.tsx";
import { HeadlinesPage } from "./screens/headlines.tsx";
import { PlaybackPage } from "./screens/playback.tsx";
import { Approvals, Connections, Other, SignIn } from "./screens/connections.tsx";
import { Sent, Reader } from "./screens/sent.tsx";
import { Home } from "./screens/home.tsx";
import { Code, Paired, PairingKeeper, PairingProvider, Scan } from "./screens/pair.tsx";
import { ForgetPhone, RolePage, Secrets, Settings } from "./screens/settings.tsx";
import {
  AddNetwork,
  ForgetNetwork,
  NetworksPage,
  RemoteSheet,
  SavedNetwork,
} from "./screens/networks.tsx";
import { NotificationsPage } from "./screens/notifications.tsx";
import { NewAppReload, UpdateScreen, UpdatesPage } from "./screens/updates.tsx";
import { Forget, ShrimpPage, Shrimps } from "./screens/shrimps.tsx";
import { Welcome } from "./screens/welcome.tsx";
import { Columns, useWide } from "./ui/columns.tsx";
import { Screen, Strip } from "./ui/kit.tsx";
import { UndoProvider } from "./ui/undo.tsx";

export function screenOf(r: Route) {
  switch (r.name) {
    case "home":
      return <Home />;
    case "shrimps":
      return <Shrimps />;
    case "shrimp":
      return <ShrimpPage id={r.id} />;
    case "forget":
      return <Forget id={r.id} />;
    case "networks":
      return <NetworksPage id={r.id} />;
    case "network-add":
      return <AddNetwork id={r.id} />;
    case "network":
      return <SavedNetwork id={r.id} pick={r.pick} />;
    case "network-forget":
      return <ForgetNetwork id={r.id} pick={r.pick} />;
    case "remote":
      return <RemoteSheet key={r.step} id={r.id} step={r.step} />;
    case "pair":
      return <Scan first={r.first} />;
    case "pair-code":
      return <Code first={r.first} />;
    case "paired":
      return <Paired id={r.id} first={r.first} />;
    case "sent":
      return <Sent />;
    case "page":
      return <Reader key={r.id} id={r.id} />;
    case "apps":
      return <Apps />;
    case "connections":
      return <Connections />;
    case "connection":
      return <Approvals id={r.id} />;
    case "sign-in":
      return <SignIn id={r.id} />;
    case "other":
      return <Other />;
    case "ask":
      return <AskScreen id={r.id} />;
    case "settings":
      return <Settings />;
    case "role":
      return <RolePage id={r.id} />;
    case "headlines":
      return <HeadlinesPage />;
    case "playback":
      return <PlaybackPage />;
    case "secrets":
      return <Secrets />;
    case "notifications":
      return <NotificationsPage />;
    case "update":
      return <UpdateScreen />;
    case "updates":
      return <UpdatesPage />;
    case "this-phone":
      return <ForgetPhone />;
    case "welcome":
      return <Welcome step={r.step} />;
    case "missing":
      return (
        <Screen
          kind="home"
          name="OpenShrimp"
          title="Not here"
          sub="There is no such place in the app."
          strip={<Strip />}
        />
      );
  }
}

/**
 * The app: the place the route names (on a wide window beside the place back goes to:
 * `nav/layout.ts`), the pairing window, the line at the bottom, announcements.
 */
export function App({ greeting }: { greeting?: string } = {}) {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  const keeper = useMemo(() => new PairingKeeper(hub), [hub]);
  const wide = useWide();
  const r = nav.route;

  // The first run: a hub with no shrimp opens on the shrimp's three bubbles.
  useEffect(() => {
    if (r.name === "home" && info.link.kind === "connected" && shrimps.length === 0)
      nav.replace({ name: "welcome", step: 1 });
  }, [r.name, info.link.kind, shrimps.length, nav]);

  // The pairing window is open only while the pairing screens are.
  const pairing = r.name === "pair" || r.name === "pair-code";
  useEffect(() => {
    if (!pairing) keeper.close();
  }, [pairing, keeper]);

  // The keyboard (the system's number pad) takes room at the bottom: the strip rides on it.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--kb", `${Math.round(kb)}px`);
    };
    vv.addEventListener("resize", on);
    vv.addEventListener("scroll", on);
    return () => {
      vv.removeEventListener("resize", on);
      vv.removeEventListener("scroll", on);
    };
  }, []);

  return (
    <PairingProvider keeper={keeper}>
      <UndoProvider initial={greeting} quiet={r.name === "welcome"}>
        {/* Keep the same mounted reader when a window crosses the breakpoint, even offline. */}
        {wide || r.name === "page" ? (
          <Columns wide={wide} route={r} below={nav.below} draw={screenOf} />
        ) : (
          screenOf(r)
        )}
        <Announcer />
        <NewAppReload />
      </UndoProvider>
    </PairingProvider>
  );
}

/** What the hub says while you look elsewhere, for the screen reader. */
function Announcer() {
  const hub = useHub();
  const [text, setText] = useState("");
  useEffect(
    () =>
      hub.on((e) => {
        if (e.kind === "ask-arrived")
          setText(`${e.ask.from} asks: ${e.ask.headline ?? e.ask.question}`);
        if (e.kind === "ask-settled" && e.ask.answered?.by === "shrimp")
          setText(
            `${e.ask.answered.shrimp ?? "Your shrimp"} answered: ${e.ask.headline ?? e.ask.question}`,
          );
        if (e.kind === "signed-out") setText(`${e.connection.name} needs you to sign in again.`);
        if (e.kind === "pairing-closed") setText("The pairing window closed.");
      }),
    [hub],
  );
  return (
    <div className="sr-only" aria-live="polite">
      {text}
    </div>
  );
}
