/**
 * The log line for a refused connection (a failed sign-in, a hello that never came, a browser on
 * the LAN listener), throttled: anyone who can reach the LAN listener can make the hub write one
 * line per connection, as fast as they can open them.
 *
 * Up to `limit` lines go out as they are within a window (a minute from the first). The next
 * refusal prints one notice that further ones are being counted; from then on a summary line with
 * the count comes once a minute, until a whole minute brings fewer than `limit`. Then it is back
 * to one line each.
 */
export const REFUSAL_LOG_LIMIT = 20;
export const REFUSAL_LOG_WINDOW_MS = 60_000;

export class RefusalLog {
  private count = 0; // refusals in this window, printed or not
  private counting = false; // past the limit: only summaries
  private cancel: (() => void) | null = null;

  constructor(
    private readonly log: (line: string) => void,
    private readonly clock: { later(ms: number, fn: () => void): () => void },
    private readonly limit = REFUSAL_LOG_LIMIT,
    private readonly windowMs = REFUSAL_LOG_WINDOW_MS,
  ) {}

  /** Log one refusal (or count it). */
  line(text: string) {
    this.cancel ??= this.clock.later(this.windowMs, () => this.tick());
    this.count++;
    if (this.counting) return;
    if (this.count <= this.limit) return this.log(text);
    this.counting = true;
    this.log(
      `refusals: more than ${this.limit} in a minute; counting further ones, one summary line a minute until it calms down`,
    );
  }

  private tick() {
    const n = this.count;
    this.count = 0;
    this.cancel = null;
    if (!this.counting) return;
    if (n < this.limit) {
      this.counting = false;
      this.log(`refusals: ${n} in the last minute; back to one line each`);
      return;
    }
    this.log(`refusals: ${n} in the last minute`);
    this.cancel = this.clock.later(this.windowMs, () => this.tick());
  }

  /** Stop the timer (the hub is closing). */
  close() {
    this.cancel?.();
    this.cancel = null;
  }
}
