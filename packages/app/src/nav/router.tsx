import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useReducer,
  type ReactNode,
} from "react";
import { isWide, openHow } from "./layout.ts";
import { format, parentOf, parse, type Route } from "./routes.ts";

/**
 * Navigation on the browser's history, so the browser's back (and the phone's back gesture) and
 * the strip's back are one thing. Each pushed screen or sheet is a history entry that knows its
 * depth in the app's stack; back pops an entry while there is one of ours, and otherwise
 * replaces the entry with the parent place (a link opened cold still has somewhere to go back
 * to). `reset` leaves a finished flow: it pops the whole stack, then shows the given place.
 */
export interface Nav {
  route: Route;
  /** How many of our entries are under this one. */
  depth: number;
  /** The place of the entry under this one (null for a link opened cold): a sheet sits on it. */
  below: Route | null;
  push(r: Route): void;
  replace(r: Route): void;
  back(): void;
  reset(r: Route): void;
}

const Ctx = createContext<Nav | null>(null);

export function useNav(): Nav {
  const n = useContext(Ctx);
  if (!n) throw new Error("useNav outside <Router>");
  return n;
}

const depthOf = (): number => {
  const s = history.state as { depth?: unknown } | null;
  return typeof s?.depth === "number" ? s.depth : 0;
};
/** The entry below's address, kept in this entry's state (a replace keeps it). */
const belowOf = (): string | undefined => {
  const s = history.state as { below?: unknown } | null;
  return typeof s?.below === "string" ? s.below : undefined;
};

let pendingReset: Route | null = null;

export function Router({ children }: { children: ReactNode }) {
  const [, rerender] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    const on = () => {
      if (pendingReset) {
        const r = pendingReset;
        pendingReset = null;
        history.replaceState({ depth: 0 }, "", `#${format(r)}`);
      }
      rerender();
    };
    window.addEventListener("popstate", on);
    window.addEventListener("hashchange", on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener("hashchange", on);
    };
  }, []);

  const route = parse(location.hash);
  const depth = depthOf();
  const belowHash = belowOf();
  const below = depth > 0 && belowHash !== undefined ? parse(belowHash) : null;
  const replace = useCallback((r: Route) => {
    history.replaceState({ depth: depthOf(), below: belowOf() }, "", `#${format(r)}`);
    window.scrollTo?.(0, 0);
    rerender();
  }, []);
  const push = useCallback((r: Route) => {
    // A wide window shows the list beside the place: a place beside the open one takes its
    // column (`openHow`), so back still goes to the list.
    const b = belowOf();
    const now = location.hash;
    const how = openHow(parse(now), r, isWide(), depthOf() > 0 && b ? parse(b) : null);
    if (how === "none") return;
    if (how === "replace")
      history.replaceState({ depth: depthOf(), below: b }, "", `#${format(r)}`);
    else history.pushState({ depth: depthOf() + 1, below: now }, "", `#${format(r)}`);
    window.scrollTo?.(0, 0);
    rerender();
  }, []);
  const back = useCallback(() => {
    if (depthOf() > 0) history.back();
    else replace(parentOf(parse(location.hash)));
  }, [replace]);
  const reset = useCallback(
    (r: Route) => {
      const d = depthOf();
      if (d > 0) {
        pendingReset = r;
        history.go(-d);
      } else replace(r);
    },
    [replace],
  );
  const nav: Nav = { route, depth, below, push, replace, back, reset };
  return <Ctx.Provider value={nav}>{children}</Ctx.Provider>;
}
