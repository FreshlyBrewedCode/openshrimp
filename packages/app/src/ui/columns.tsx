import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { WIDE_QUERY, planOf, type Plan } from "../nav/layout.ts";
import { format, type Route } from "../nav/routes.ts";

/**
 * The places a wide window shows side by side (`nav/layout.ts` decides which). Each column
 * scrolls on its own and carries its own strip at its bottom. A phone
 * draws its one place. The reader keeps its column mounted at both widths.
 */

/** Whether the window is wide, following its resizes. */
export function useWide(): boolean {
  return useSyncExternalStore(subscribe, wideNow, () => false);
}
const wideNow = () => typeof matchMedia === "function" && matchMedia(WIDE_QUERY).matches;
function subscribe(on: () => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const q = matchMedia(WIDE_QUERY);
  q.addEventListener("change", on);
  // Also on every resize: a browser that doesn't tell the query's change still gets there.
  window.addEventListener("resize", on);
  return () => {
    q.removeEventListener("change", on);
    window.removeEventListener("resize", on);
  };
}

/** Which column a screen is drawn in: the list (left), the opened place, or none (a phone). */
const ColumnCtx = createContext<"list" | "main" | null>(null);
export const useColumn = () => useContext(ColumnCtx);

/** The place open beside the list: the list marks the pane that leads there. */
const OpenedCtx = createContext<Route | null>(null);
export const useOpened = () => useContext(OpenedCtx);

/** The places under a sheet are drawn already: the sheet draws only itself. */
const UnderDrawnCtx = createContext(false);
export const useUnderDrawn = () => useContext(UnderDrawnCtx);

/**
 * The route's places on a wide window: one or two columns, and the sheet over them (on the place
 * it was opened from, `below`). Whenever the opened place changes, its headline takes the focus
 * (back included, where the place moves from the right column to the left one or stays drawn);
 * a sheet gives the focus back to what opened it (`Sheet`).
 */
export function Columns({
  wide,
  route,
  below,
  draw,
}: {
  wide: boolean;
  route: Route;
  below: Route | null;
  draw: (r: Route) => ReactNode;
}) {
  const plan: Plan = planOf(route, wide, below);
  const cover = plan.sheet !== null;
  const opened = plan.main ? format(plan.main) : "-";
  const cols = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.querySelector("dialog.sheet")) return; // the sheet's headline has it
    const c = cols.current;
    const h =
      c?.querySelector<HTMLElement>(".column.main h1") ?? c?.querySelector<HTMLElement>("h1");
    h?.focus({ preventScroll: true });
  }, [opened]);
  return (
    <>
      <OpenedCtx.Provider value={plan.main}>
        <div className={`cols ${plan.list ? "two" : "one"}`} ref={cols}>
          {plan.list && (
            <section
              key={format(plan.list)}
              className="column list"
              inert={cover}
              aria-label="List"
            >
              <ColumnCtx.Provider value="list">{draw(plan.list)}</ColumnCtx.Provider>
            </section>
          )}
          <section key={plan.main ? format(plan.main) : "-"} className="column main" inert={cover}>
            <ColumnCtx.Provider value="main">
              {plan.main ? draw(plan.main) : <Waiting />}
            </ColumnCtx.Provider>
          </section>
        </div>
      </OpenedCtx.Provider>
      {plan.sheet && <UnderDrawnCtx.Provider value>{draw(plan.sheet)}</UnderDrawnCtx.Provider>}
    </>
  );
}

/** One column on its own (a flow, adding this phone): a phone draws it as it is. */
export function Solo({ children }: { children: ReactNode }) {
  const wide = useWide();
  if (!wide) return children;
  return (
    <div className="cols one">
      <section className="column main">
        <ColumnCtx.Provider value="main">{children}</ColumnCtx.Provider>
      </section>
    </div>
  );
}

/** The right side while home waits for a choice. */
function Waiting() {
  return (
    <div className="screen waiting">
      <p className="d">Open a place on the left to see it here.</p>
    </div>
  );
}
