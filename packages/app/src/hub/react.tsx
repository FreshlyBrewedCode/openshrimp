import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { HubClient, Live } from "./types.ts";

const Ctx = createContext<HubClient | null>(null);

export function HubProvider({ client, children }: { client: HubClient; children: ReactNode }) {
  return <Ctx.Provider value={client}>{children}</Ctx.Provider>;
}

export function useHub(): HubClient {
  const c = useContext(Ctx);
  if (!c) throw new Error("useHub outside <HubProvider>");
  return c;
}

/** The client, when there is one (the enrolment screens have none). */
export function useHubMaybe(): HubClient | null {
  return useContext(Ctx);
}

/** A `Live` value, re-rendering on every change. */
export function useLive<T>(live: Live<T>): T {
  return useSyncExternalStore(live.subscribe, live.get, live.get);
}

/** The clock time values tick on: once a second, or fixed (`?freeze`, for screenshots). */
const frozen = { at: null as number | null };
export function freezeClock(at: number | null): void {
  frozen.at = at;
}
export function useNow(): number {
  const [now, setNow] = useState(() => frozen.at ?? Date.now());
  useEffect(() => {
    if (frozen.at !== null) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** `prefers-reduced-motion`, live. */
export function useReducedMotion(): boolean {
  const q =
    typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  return useSyncExternalStore(
    (l) => {
      q?.addEventListener("change", l);
      return () => q?.removeEventListener("change", l);
    },
    () => q?.matches ?? false,
    () => false,
  );
}
