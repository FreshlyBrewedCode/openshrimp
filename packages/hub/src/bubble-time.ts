/**
 * The device's own times the hub must agree with (design round 8): how long it shows a bubble
 * on its own clock (the same rule as `shrimp_core::overlay::show_ms` and `error_ms`) and when a
 * question takes an answer. The core's vectors
 * (`crates/shrimp-core/tests/overlay-vectors.json`) check that the two agree.
 */

/** A bubble stays this long, plus `CHAR_MS` a character … */
export const READ_MS = 1000;
export const CHAR_MS = 70;
/** … and at least this long (`shrimp_core::overlay::show_ms`; `metrics.Overlay` in tokens.json). */
export const MIN_MS = 2000;
/** The shrimp rises in this long (`metrics.Overlay.riseMs`): a bubble's clock starts after it. */
export const RISE_MS = 640;
/**
 * A question takes an answer only from an input that began this long after it was on screen
 * (`shrimp_core::overlay::QuestionGuard::MS`, the review of round 8).
 */
export const QUESTION_GUARD_MS = 400;
/**
 * The hub's backstop for that guard (the second review of round 8): a device's Yes or No that
 * arrives sooner than this after the question was sent to it is refused. The device's own guard
 * starts later still (the link's delay), so it never refuses what the device took.
 */
export const QUESTION_TAKES_MS = RISE_MS + QUESTION_GUARD_MS;
/** An error stays its words' time, but at least this long (`metrics.Overlay.errorMinMs`). */
export const ERROR_MIN_MS = 3000;

/** How long the device shows `text` on its own clock (design round 8): 1 s and 70 ms a character. */
export function showMs(text: string): number {
  return Math.max(MIN_MS, READ_MS + CHAR_MS * [...text].length);
}

/**
 * How long an error (or a note to one device) stays on a device from the moment it opens the
 * overlay: the shrimp rises, then its words' time, at least `ERROR_MIN_MS`
 * (`shrimp_core::overlay::error_ms`). The hub never takes it away sooner.
 */
export function errorMs(text: string): number {
  return RISE_MS + Math.max(showMs(text), ERROR_MIN_MS);
}
