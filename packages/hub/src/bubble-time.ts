/**
 * The device's own times the hub must agree with (design round 8): the same numbers as
 * `shrimp_core::overlay` (`metrics.Overlay` in tokens.json).
 */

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
