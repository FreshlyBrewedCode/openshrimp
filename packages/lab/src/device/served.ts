import { isHubHealth } from "./hub-url.ts";

let served = false;

/** Did a hub serve this page (asked once at start, `detectHub`)? Then Hub mode is the landing. */
export const servedByHub = (): boolean => served;

/**
 * Ask the page's own origin whether it is an OpenShrimp hub (`/health` says so; the lab's dev
 * server answers with HTML, other hosts with nothing useful). Short timeout: a page opened from
 * a file or a dead server must not wait.
 */
export async function detectHub(timeoutMs = 1000): Promise<boolean> {
  try {
    if (!location.protocol.startsWith("http")) return false;
    const r = await fetch("/health", { signal: AbortSignal.timeout(timeoutMs) });
    served = r.ok && isHubHealth(await r.json());
  } catch {
    served = false;
  }
  return served;
}
