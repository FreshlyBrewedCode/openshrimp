import { endedTurn, type Brain, type BrainEvent, type BrainStatus } from "./brain.ts";

/**
 * A model through an OpenAI-compatible API (any address, a local model server included), with
 * the hub's own tool loop. **Not built yet** (a later slice of epic #100): it is configured and
 * shown in the status, and every turn ends at once saying so. The key will come from the
 * secret store (ADR 0013) or the environment, never from `brain.json`.
 */
export class ApiBrain implements Brain {
  readonly provider = "api";
  private static readonly WHY = "the API provider is not built yet";

  constructor(readonly config: { baseUrl: string; model: string }) {}

  status(): BrainStatus {
    return { state: "failed", provider: this.provider, detail: ApiBrain.WHY };
  }

  send(_text: string): AsyncIterable<BrainEvent> {
    return endedTurn("error", ApiBrain.WHY);
  }

  async cancel() {}

  answerApproval(): boolean {
    return false;
  }

  async stop() {}

  session() {
    return null;
  }

  async rotate() {}

  onUnprompted() {}
}
