/**
 * The phone's identity (ADR 0014, section 2): an Ed25519 key pair the phone makes itself, whose
 * private half no script can read. The client only needs the public key and a way to sign; where
 * the key lives is the app's (WebCrypto's `CryptoKey` in IndexedDB, the Keychain in a native app
 * later).
 */
export interface OwnerIdentity {
  /** The Ed25519 public key (32 bytes). */
  key: Uint8Array;
  /** Sign the link's payload (Ed25519, 64 bytes). */
  sign(payload: Uint8Array): Promise<Uint8Array>;
}

/**
 * A new key pair in WebCrypto, **not extractable**: the page signs with it and can store it as a
 * `CryptoKey` (IndexedDB keeps the object, never its bytes), but nothing can read the private
 * half. Needs a secure context (HTTPS or loopback) and a browser with Ed25519 (Safari 17,
 * Firefox 130, Chrome 137); throws otherwise, and the app says "Update your browser" rather
 * than fall back to a key in storage.
 */
export async function newPhoneKey(): Promise<CryptoKeyPair> {
  if (!globalThis.crypto?.subtle) throw new Error("no WebCrypto here (not a secure context?)");
  return (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
}

/** The identity of a stored key pair. */
export async function identityOf(pair: CryptoKeyPair): Promise<OwnerIdentity> {
  const key = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return {
    key,
    sign: async (payload) =>
      new Uint8Array(
        await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, payload as BufferSource),
      ),
  };
}
