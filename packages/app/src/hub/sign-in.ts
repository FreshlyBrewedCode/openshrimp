/**
 * Signing in from the phone (ADR 0014, section 4): the provider sends the browser back to the
 * sign-in's redirect. Today that is the hub's loopback callback, which a phone can't load, so the
 * person pastes the address the browser ended on. When the redirect is an address of the app's
 * own (a web-type client with the tailnet name, later), the app catches it instead: the tab the
 * provider sent back hands the address to the app that started the sign-in over a
 * `BroadcastChannel` (`RealHubClient` listens) and says it may be closed. Nothing is stored.
 */

export const SIGN_IN_CHANNEL = "openshrimp-sign-in";

/** The address is where this sign-in's redirect sends the browser back (same origin and path). */
export function matchesRedirect(address: string, redirect: string): boolean {
  try {
    const a = new URL(address);
    const r = new URL(redirect);
    return a.origin === r.origin && a.pathname === r.pathname && a.searchParams.has("state");
  } catch {
    return false;
  }
}

/**
 * The page was opened by a provider sending the browser back to the app: its query carries the
 * sign-in's `state` and a `code` or an `error`. Only then does the app hand the address over.
 */
export function isSignInReturn(href: string, appOrigin: string): boolean {
  try {
    const u = new URL(href);
    return (
      u.origin === appOrigin &&
      u.searchParams.has("state") &&
      (u.searchParams.has("code") || u.searchParams.has("error"))
    );
  } catch {
    return false;
  }
}

/** Hand the address to the app that started the sign-in (another tab or the installed app). */
export function handOverSignIn(address: string): boolean {
  if (typeof BroadcastChannel !== "function") return false;
  const c = new BroadcastChannel(SIGN_IN_CHANNEL);
  c.postMessage({ address });
  c.close();
  return true;
}
