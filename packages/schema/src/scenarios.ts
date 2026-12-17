import accordionInMotion from "../scenarios/accordion-in-motion.json" with { type: "json" };
import agentsAndTimer from "../scenarios/agents-and-timer.json" with { type: "json" };
import entitiesAsk from "../scenarios/entities-ask.json" with { type: "json" };
import entitiesCounts from "../scenarios/entities-counts.json" with { type: "json" };
import entitiesColumns from "../scenarios/entities-columns.json" with { type: "json" };
import entitiesForms from "../scenarios/entities-forms.json" with { type: "json" };
import gridsTitled from "../scenarios/grids-titled.json" with { type: "json" };
import gridsTitledDe from "../scenarios/grids-titled-de.json" with { type: "json" };
import handoff from "../scenarios/handoff.json" with { type: "json" };
import ladderAgent from "../scenarios/ladder-agent.json" with { type: "json" };
import ladderChecklist from "../scenarios/ladder-checklist.json" with { type: "json" };
import ladderTemperature from "../scenarios/ladder-temperature.json" with { type: "json" };
import ladderTimer from "../scenarios/ladder-timer.json" with { type: "json" };
import outcomes from "../scenarios/outcomes.json" with { type: "json" };
import pairing from "../scenarios/pairing.json" with { type: "json" };
import positionDots from "../scenarios/position-dots.json" with { type: "json" };
import shelf from "../scenarios/shelf.json" with { type: "json" };
import shelfQuestion from "../scenarios/shelf-question.json" with { type: "json" };
import splitInMotion from "../scenarios/split-in-motion.json" with { type: "json" };
import todoList from "../scenarios/todo-list.json" with { type: "json" };

/**
 * Every scenario file, unvalidated, by id (a test checks that this list matches the folder and
 * that each validates). Run them through `validateScenario()` to get typed scenarios.
 */
export const scenarios: Record<string, unknown> = {
  "ladder-timer": ladderTimer,
  "ladder-agent": ladderAgent,
  "ladder-checklist": ladderChecklist,
  "ladder-temperature": ladderTemperature,
  "agents-and-timer": agentsAndTimer,
  outcomes,
  pairing,
  handoff,
  "split-in-motion": splitInMotion,
  "accordion-in-motion": accordionInMotion,
  "position-dots": positionDots,
  shelf,
  "shelf-question": shelfQuestion,
  "todo-list": todoList,
  "entities-counts": entitiesCounts,
  "entities-ask": entitiesAsk,
  "entities-forms": entitiesForms,
  "entities-columns": entitiesColumns,
  "grids-titled": gridsTitled,
  "grids-titled-de": gridsTitledDe,
};
