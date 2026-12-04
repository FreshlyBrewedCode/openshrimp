import { useEffect, useState, type ComponentType } from "react";
import { R3Elements, R4Elements } from "./pages/Elements.tsx";
import { R4Handoff } from "./pages/Handoff.tsx";
import { R3Ladder } from "./pages/Ladder.tsx";
import { R4Outcome } from "./pages/Outcomes.tsx";
import { Scenarios } from "./pages/Scenarios.tsx";
import { Simulator } from "./pages/Simulator.tsx";
import { Sizes } from "./pages/Sizes.tsx";

/**
 * Pages by hash route; the first is the landing page. `?bare` hides the navigation, `?freeze`
 * stops the clock (screenshots), `?capture` hands the simulator's clocks to a script.
 */
export const PAGES: { path: string; title: string; Page: ComponentType }[] = [
  { path: "simulator", title: "Simulator", Page: Simulator },
  { path: "r3-elements", title: "R3 Elements", Page: R3Elements },
  { path: "r4-elements", title: "R4 Elements", Page: R4Elements },
  { path: "r3-ladder", title: "R3 Ladder", Page: R3Ladder },
  { path: "r4-outcome", title: "R4 Outcome", Page: R4Outcome },
  { path: "r4-handoff", title: "R4 Handoff", Page: R4Handoff },
  { path: "sizes", title: "All sizes", Page: Sizes },
  { path: "scenarios", title: "Scenarios", Page: Scenarios },
];

function route(): string {
  return location.hash.replace(/^#\/?/, "").split("?")[0] || PAGES[0]!.path;
}

export function App() {
  const [path, setPath] = useState(route);
  useEffect(() => {
    const on = () => setPath(route());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const bare = new URLSearchParams(location.search).has("bare");
  const page = PAGES.find((p) => p.path === path) ?? PAGES[0]!;
  return (
    <>
      {!bare && (
        <nav>
          <b>OpenShrimp lab</b>
          {PAGES.map((p) => (
            <a key={p.path} href={`#/${p.path}`} className={p === page ? "on" : ""}>
              {p.title}
            </a>
          ))}
        </nav>
      )}
      <page.Page />
    </>
  );
}
