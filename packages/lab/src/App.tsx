import { useEffect, useState, type ComponentType } from "react";
import { R3Elements, R4Elements } from "./pages/Elements.tsx";
import { R4Handoff } from "./pages/Handoff.tsx";
import { R3Ladder } from "./pages/Ladder.tsx";
import {
  R5Compare,
  R5Icons,
  R5Lengths,
  R5Mixed,
  R5Moments,
  R5Outcomes,
  R5Sizes,
} from "./pages/Round5.tsx";
import { Scenarios } from "./pages/Scenarios.tsx";
import { Simulator } from "./pages/Simulator.tsx";
import { Sizes } from "./pages/Sizes.tsx";
import { Talk } from "./pages/Talk.tsx";
import { Splash } from "./pages/Splash.tsx";

/**
 * Pages by hash route; the first is the landing page. `?bare` hides the navigation, `?freeze`
 * stops the clock (screenshots), `?capture` hands the simulator's clocks to a script.
 */
export const PAGES: { path: string; title: string; Page: ComponentType }[] = [
  { path: "simulator", title: "Simulator", Page: Simulator },
  { path: "r5-sizes", title: "R5 Sizes", Page: R5Sizes },
  { path: "r5-lengths", title: "R5 Lengths", Page: R5Lengths },
  { path: "r5-compare", title: "R5 Compare", Page: R5Compare },
  { path: "r5-outcomes", title: "R5 Outcomes", Page: R5Outcomes },
  { path: "r5-mixed", title: "R5 Mixed", Page: R5Mixed },
  { path: "r5-moments", title: "R5 Moments", Page: R5Moments },
  { path: "r5-icons", title: "R5 Icons", Page: R5Icons },
  { path: "talk", title: "Talk", Page: Talk },
  { path: "splash", title: "Splash", Page: Splash },
  { path: "r3-elements", title: "R3 Elements", Page: R3Elements },
  { path: "r4-elements", title: "R4 Elements", Page: R4Elements },
  { path: "r3-ladder", title: "R3 Ladder", Page: R3Ladder },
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
