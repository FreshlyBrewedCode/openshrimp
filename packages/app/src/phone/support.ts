/**
 * What the browser must offer for the app to hold a key (ADR 0014, section 2): a secure context
 * (HTTPS, or the hub's own computer), IndexedDB, and Ed25519 in WebCrypto (Safari 17, Chrome
 * 137, Firefox 130). Checked once before a key is made, so an old browser hears why plainly
 * instead of failing oddly halfway through.
 */
export type Support = { ok: true } | { ok: false; why: "insecure" | "no-storage" | "no-ed25519" };

export async function checkSupport(
  g: {
    isSecureContext?: boolean;
    crypto?: Crypto;
    indexedDB?: IDBFactory;
  } = globalThis,
): Promise<Support> {
  if (g.isSecureContext === false || !g.crypto?.subtle) return { ok: false, why: "insecure" };
  if (!g.indexedDB) return { ok: false, why: "no-storage" };
  try {
    await g.crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"]);
    return { ok: true };
  } catch {
    return { ok: false, why: "no-ed25519" };
  }
}

/** An iPhone or iPad (an iPad says it is a Mac, but has touch). */
export function isIos(
  nav: { userAgent: string; platform?: string; maxTouchPoints?: number } = navigator,
): boolean {
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1)
  );
}

/** Opened from the Home Screen (an installed app), not in a browser tab. */
export function isInstalled(): boolean {
  if (typeof window === "undefined") return false;
  const standalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return (
    standalone ||
    (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches)
  );
}

/**
 * Ask the browser to keep the app's data (the key) when space runs short. Safari decides by its
 * own rules (an installed app counts); a refusal changes nothing the person can act on, so the
 * app says nothing about it.
 */
export async function askToPersist(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
