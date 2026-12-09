import type { Talk } from "@openshrimp/protocol";
import { P } from "../render/tokens.ts";

/**
 * A minimal stand-in for the shrimp overlay (#108): the hub's talk state over the screen, so
 * the talk flow can be tried in the simulator. The scene dims, a bubble shows the thinking dots,
 * the reply or the error, and an approval gets No / Yes pills at the top edge that answer it.
 * Plain on purpose: the real overlay (the shrimp rising, the tail, the timings, the buttons) is
 * epic #101 (design round 5, `R5dTalkFlow`).
 *
 * Drawn in design units, inside the device's scaled screen.
 */
export function TalkBubble({
  talk,
  onAnswer,
}: {
  talk: Talk;
  onAnswer: (answer: "yes" | "no", approval?: string) => void;
}) {
  if (talk.state === "idle") return null;
  const { width, height, cornerRadius } = P.canvas;
  return (
    <div
      className="talk-overlay"
      data-talk={talk.state}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width,
        height,
        borderRadius: cornerRadius,
      }}
    >
      {talk.state === "approval" && (
        <div className="talk-pills">
          <button
            type="button"
            className="talk-pill no"
            onClick={() => onAnswer("no", talk.approval)}
          >
            {talk.no ?? "No"}
          </button>
          <button
            type="button"
            className="talk-pill yes"
            onClick={() => onAnswer("yes", talk.approval)}
          >
            {talk.yes ?? "Yes"}
          </button>
        </div>
      )}
      <output className={`talk-bubble${talk.state === "error" ? " error" : ""}`}>
        {talk.state === "thinking" || talk.state === "listening" ? (
          <span className="talk-dots" aria-label={talk.state}>
            <i />
            <i />
            <i />
          </span>
        ) : (
          talk.text
        )}
      </output>
      {talk.state === "reply" && talk.awaits && <div className="talk-awaits">your turn</div>}
    </div>
  );
}
