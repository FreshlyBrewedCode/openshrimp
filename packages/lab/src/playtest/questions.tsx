// Standalone browser entry. Only these invented reports ever reach the in-memory lifecycles.
import type { PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import { agentQuestions, type WaitingAsk } from "../../../hub/src/agent-questions.ts";
import { ManualClock } from "../../../hub/src/manual-clock.ts";
import { DeviceFrame } from "../render/DeviceFrame.tsx";
import { loadFonts } from "../render/fonts.ts";
import {
  layoutQuestionCard,
  layoutQuestionGrid,
  type QuestionGridLayout,
} from "../render/layout.ts";
import { canvasMeasure } from "../render/measure.ts";
import { P } from "../render/tokens.ts";
import { LayoutPane } from "../render/WidgetPane.tsx";
import { questionReader, type ReaderButton } from "../sim/question-reader.ts";
import { rosterIn } from "../sim/touch.ts";

const clock = new ManualClock(0);
const minute = 60_000;
const question = (text: string, labels: string[] = [], multiple = false) => ({
  text,
  options: labels.map((label) => ({ label })),
  multiple,
  freeText: !labels.length,
});

function agent(task: string, headline: string, batch: ReturnType<typeof question>[]) {
  let seq = 0;
  let check: WaitingAsk | undefined;
  const questions = agentQuestions({ authority: "example", session: "demo", agent: task }, clock, {
    fullQuestions: true,
    recheck: (ask) => {
      check = ask;
    },
  });
  return {
    task,
    headline,
    questions,
    ask: () =>
      questions.report(questions.scope, {
        kind: "waiting-question",
        seq: ++seq,
        questions: batch,
        route: false,
      }),
    progress: () => questions.report(questions.scope, { kind: "progress", seq: ++seq }),
    confirm: () => {
      if (check) questions.reconfirm(check);
    },
  };
}

const checkout = agent("Rework the checkout", "Which database for the orders?", [
  question("Which database for the orders?", ["PostgreSQL", "SQLite", "Keep the files"]),
  question("What should move first?", ["Orders", "Customers", "Invoices"], true),
  question(
    "When we move the older orders, should we also copy every saved delivery address or keep only the most recent address for each customer?",
  ),
]);
const search = agent("Speed up the search", "How fresh must the results be?", [
  question(
    "The search can be ten times faster if new products show up five minutes late. Is that all right?",
  ),
]);
const agents = [
  checkout,
  search,
  agent("Update the receipts", "Which format?", [question("Which format?", ["PDF", "Plain text"])]),
];
checkout.ask();
clock.advance(2 * minute);
search.ask();
clock.advance(2 * minute);
const reader = questionReader("webshop", agents, clock.now);
const root = createRoot(document.querySelector("main")!);
const size = { w: P.canvas.width, h: P.canvas.height };
const corners = P.canvas.cornerRadius;
let last = performance.now();

function tick() {
  const t = performance.now();
  clock.advance(t - last);
  last = t;
}

function controls(button?: ReaderButton, grid?: QuestionGridLayout) {
  function point(e: PointerEvent, sample = e.nativeEvent) {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: ((sample.clientX - rect.left) * size.w) / rect.width,
      y: ((sample.clientY - rect.top) * size.h) / rect.height,
    };
  }
  function track(e: PointerEvent, sample = e.nativeEvent) {
    const p = point(e, sample);
    const id = String(e.pointerId);
    if (!button) reader.move(id, p);
    else if (p.x < 0 || p.y < 0 || p.x >= size.w || p.y >= size.h) reader.leaveButton(id);
  }
  return {
    onPointerDown(e: PointerEvent) {
      e.preventDefault();
      if (e.button !== 0) return;
      tick();
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = point(e);
      reader.down(
        String(e.pointerId),
        button ?? { ...p, header: grid?.questionHead, roster: grid && rosterIn(grid, p.x, p.y) },
      );
    },
    onPointerMove(e: PointerEvent) {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
      tick();
      for (const sample of e.nativeEvent.getCoalescedEvents?.() ?? []) track(e, sample);
      track(e);
    },
    onPointerUp(e: PointerEvent) {
      tick();
      if (button) track(e);
      reader.up(String(e.pointerId), button ? undefined : point(e));
      paint();
    },
    onPointerCancel: (e: PointerEvent) => reader.cancel(String(e.pointerId)),
    onLostPointerCapture: (e: PointerEvent) => reader.cancel(String(e.pointerId)),
  };
}

const keys = new Map<string, ReaderButton>([
  ["ArrowUp", "left"],
  ["Enter", "middle"],
  ["ArrowDown", "right"],
]);
function key(e: KeyboardEvent) {
  const focused = e.target instanceof HTMLButtonElement ? e.target : null;
  const button =
    (e.code === "Space" || e.code === "Enter") && focused?.closest("nav")
      ? (focused.value as ReaderButton)
      : keys.get(e.code);
  if (!button || (e.code === "Enter" && focused && !focused.closest("nav"))) return;
  e.preventDefault();
  if (e.repeat) return;
  tick();
  if (e.type === "keydown") reader.down(e.code, button);
  else reader.up(e.code);
  paint();
}

let repaint: ReturnType<typeof setTimeout>;
function paint() {
  tick();
  const view = reader.view();
  clearTimeout(repaint);
  repaint = setTimeout(paint, view.kind === "reading" ? 40 : 250);
  const layout =
    view.kind === "grid"
      ? layoutQuestionGrid(view, size, { measure: canvasMeasure, corners })!
      : layoutQuestionCard(view, canvasMeasure);
  const scale = Math.min(P.canvas.pixelScale, (window.innerWidth - 72) / size.w);
  const run = (action: () => void) => () => {
    reader.interrupt();
    tick();
    action();
    paint();
  };
  root.render(
    <>
      <div>
        <nav aria-label="Device buttons">
          <button value="left" {...controls("left")}>
            ↑ Left
          </button>
          <button value="middle" {...controls("middle")}>
            Middle
          </button>
          <button value="right" {...controls("right")}>
            Right ↓
          </button>
        </nav>
        <div id="glass" {...controls(undefined, view.kind === "grid" ? layout : undefined)}>
          <DeviceFrame scale={scale}>
            <LayoutPane {...{ layout, size, corners }} />
          </DeviceFrame>
        </div>
      </div>
      <section
        onPointerDown={(e) => {
          reader.interrupt();
          e.preventDefault();
        }}
      >
        <strong>Round 12 · Offline playtest</strong>
        <h1>Reading questions</h1>
        <p>
          Tap the orange header to open. Middle or Enter opens and goes back. Step with Left and
          Right, the ↑ and ↓ keys or a vertical flick.
        </p>
        <p>After 0.4 seconds, tap Later or hold Left for 0.8 seconds to put off the whole batch.</p>
        <header>
          <strong>Synthetic reports</strong>
          <button onClick={() => location.reload()}>Reset</button>
        </header>
        {agents.map((a) => {
          const ask = a.questions.status();
          const checking = ask?.liveness === "unknown";
          const status = !ask
            ? "Working"
            : checking
              ? "Checking wait…"
              : ask.laterUntil
                ? `Later · ${Math.ceil((ask.laterUntil - clock.now()) / minute)} min left`
                : "Waiting";
          return (
            <article key={a.task}>
              <div>
                {a.task}
                <small>{status}</small>
              </div>
              {checking ? (
                <button className="wait" onClick={run(a.confirm)}>
                  Still waiting
                </button>
              ) : (
                <button onClick={run(a.ask)}>{ask ? "Replace" : "Ask"}</button>
              )}
              {ask && <button onClick={run(a.progress)}>Move on</button>}
            </article>
          );
        })}
        <footer>
          <strong>Advance time</strong>
          {[1, 29, 30].map((m) => (
            <button key={m} onClick={run(() => clock.advance(m * minute))}>
              +{m} min
            </button>
          ))}
        </footer>
      </section>
    </>,
  );
}

void loadFonts().then(() => {
  window.addEventListener("keydown", key);
  window.addEventListener("keyup", key);
  window.addEventListener("blur", reader.interrupt);
  window.addEventListener("focusin", reader.interrupt);
  document.addEventListener("visibilitychange", reader.interrupt);
  paint();
});
