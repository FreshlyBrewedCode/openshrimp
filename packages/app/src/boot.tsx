import { useEffect, useState } from "react";
import { parseJoin, type JoinInput } from "@openshrimp/protocol";
import { App } from "./App.tsx";
import { HubProvider } from "./hub/react.tsx";
import type { HubClient } from "./hub/types.ts";
import { handOverSignIn, isSignInReturn } from "./hub/sign-in.ts";
import { Router } from "./nav/router.tsx";
import { ThisPhoneProvider } from "./phone/context.tsx";
import { clientFor, enrolPhone, enrolWords, type PhoneDeps } from "./phone/enrol.ts";
import type { Marker, StoredPhone } from "./phone/store.ts";
import { askToPersist, checkSupport, type Support } from "./phone/support.ts";
import { Enrol, SignInReturned, Unsupported, type EnrolReason } from "./screens/enrol.tsx";
import { Solo } from "./ui/columns.tsx";

/**
 * The app on a real hub: which phone this is, and whether it is one yet.
 *
 * 1. A tab the provider sent back to after a sign-in hands the address over and stops there.
 * 2. A link it was opened with (`#join=…`) is read and taken out of the address bar.
 * 3. No key (or a link to add it again): the browser is checked, then "Add this phone".
 * 4. A key: the client connects; a hub that says it doesn't know this phone any more leads back
 *    to "Add this phone" with that said. Nothing is deleted then: the person may have pointed the
 *    app at the wrong hub, and adding the phone again replaces the key anyway.
 */
type Phase =
  | { kind: "loading" }
  | { kind: "returned"; handed: boolean }
  | { kind: "unsupported"; why: Extract<Support, { ok: false }>["why"] }
  | { kind: "enrol"; reason: EnrolReason; join: JoinInput | null; marker: Marker | null }
  | { kind: "ready"; client: Running; phone: StoredPhone; greeting?: string };

/** A client that runs: the real one (or, in the screen tests, the mock). */
export type Running = HubClient & { start(): void; stop(): void };

export interface BootProps {
  deps: PhoneDeps;
  ios: boolean;
  installed: boolean;
  /** The address the app was opened with (`location.href`). */
  href: string;
  /** Take the enrolment link out of the address bar. */
  clearJoin: () => void;
  checkSupport?: () => Promise<Support>;
  /** Tests: adding the phone and its client without a hub. */
  enrol?: (join: JoinInput) => Promise<StoredPhone>;
  clientFor?: (phone: StoredPhone) => Promise<Running>;
}

/** The enrolment link in an address, if it carries one. */
export const joinOf = (href: string): JoinInput | null =>
  /#join=/.test(href) ? parseJoin(href) : null;

export function PhoneApp(p: BootProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const store = p.deps.store;

  const connect = async (phone: StoredPhone, greeting?: string) => {
    const client = await (p.clientFor ?? ((x: StoredPhone) => clientFor(x, p.deps)))(phone);
    client.start();
    setPhase({ kind: "ready", client, phone, ...(greeting ? { greeting } : {}) });
  };

  useEffect(() => {
    void (async () => {
      if (isSignInReturn(p.href, p.deps.origin))
        return setPhase({ kind: "returned", handed: handOverSignIn(p.href) });
      const join = joinOf(p.href);
      if (join) p.clearJoin();
      let phone: StoredPhone | null = null;
      try {
        phone = await store.load();
      } catch {
        return setPhase({ kind: "unsupported", why: "no-storage" });
      }
      if (phone && !join) return connect(phone);
      const support = await (p.checkSupport ?? checkSupport)();
      if (!support.ok) return setPhase({ kind: "unsupported", why: support.why });
      const marker = store.marker();
      setPhase({ kind: "enrol", reason: !phone && marker ? "lost" : "new", join, marker });
    })();
    // eslint-disable-next-line react/exhaustive-deps
  }, []);

  // A phone the hub no longer knows goes back to "Add this phone".
  const client = phase.kind === "ready" ? phase.client : null;
  useEffect(() => {
    if (!client) return;
    const check = () => {
      const link = client.hub.get().link;
      if (link.kind === "refused" && link.reason === "removed") {
        client.stop();
        setPhase({ kind: "enrol", reason: "removed", join: null, marker: store.marker() });
      }
    };
    check();
    return client.hub.subscribe(check);
  }, [client, store]);

  const add = async (join: JoinInput) => {
    let phone: StoredPhone;
    try {
      phone = await (p.enrol ?? ((j: JoinInput) => enrolPhone(j, p.deps)))(join);
    } catch (e) {
      throw new Error(enrolWords(e));
    }
    void askToPersist();
    client?.stop();
    await connect(phone, `Added to ${phone.pin.name} as ${phone.name}.`);
  };

  switch (phase.kind) {
    case "loading":
      return null;
    case "returned":
      return (
        <Router>
          <Solo>
            <SignInReturned handed={phase.handed} />
          </Solo>
        </Router>
      );
    case "unsupported":
      return (
        <Router>
          <Solo>
            <Unsupported why={phase.why} />
          </Solo>
        </Router>
      );
    case "enrol":
      return (
        <Router>
          <Solo>
            <Enrol
              key={phase.reason}
              reason={phase.reason}
              marker={phase.marker}
              join={phase.join}
              ios={p.ios}
              installed={p.installed}
              add={add}
            />
          </Solo>
        </Router>
      );
    case "ready":
      return (
        <ThisPhoneProvider
          value={{
            name: phase.client.hub.get().phone ?? phase.phone.name,
            hub: phase.phone.pin.name,
            forget: async () => {
              phase.client.stop();
              await store.clear();
              setPhase({ kind: "enrol", reason: "new", join: null, marker: null });
            },
          }}
        >
          <HubProvider client={phase.client}>
            <Router>
              <App greeting={phase.greeting} />
            </Router>
          </HubProvider>
        </ThisPhoneProvider>
      );
  }
}
