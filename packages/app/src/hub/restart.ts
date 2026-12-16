import type { HubInfo, Updates } from "./types.ts";

/**
 * The hub restarting into its update (#270): the link drops for some seconds mid-update, and
 * that reads as part of the update ("Restarting…"), never as an error. Not for ever: the
 * launcher gives a new release five minutes to prove itself, then goes back; a hub still away
 * a minute after that has not come back from its update, and the app says so in its ordinary
 * words (Reconnecting, and one line why).
 */
export const RESTART_GIVE_UP_MS = 6 * 60_000;

/** The run is in the hub's own step and the link is away (not refused). */
function awayInUpdate(u: Updates | null, info: HubInfo): boolean {
  const r = u?.run ?? null;
  return (
    info.link.kind !== "connected" &&
    info.link.kind !== "refused" &&
    r !== null &&
    r.ended === null &&
    (r.phase === "hub" || r.phase === "restarting")
  );
}

/** How long the link has been away (0 when the client did not say since when). */
const awayFor = (info: HubInfo, now: number) =>
  info.link.kind === "lost" && info.link.since !== undefined ? now - info.link.since : 0;

/** The hub is away because it restarts into the new release (not a lost link), for now. */
export function restarting(u: Updates | null, info: HubInfo, now: number): boolean {
  return awayInUpdate(u, info) && awayFor(info, now) < RESTART_GIVE_UP_MS;
}

/** The hub went away for its update and has not come back in time. */
export function notBack(u: Updates | null, info: HubInfo, now: number): boolean {
  return awayInUpdate(u, info) && awayFor(info, now) >= RESTART_GIVE_UP_MS;
}

/** The one line for a hub that has not come back from its update. */
export const notBackWords = (hub: string) =>
  `${hub} has not come back from its update. Trying again by itself; check that the hub's computer is on.`;
