import init, * as raw from "../generated/shrimp_link.js";

/**
 * `@openshrimp/link`: the device link of protocol version 3 (ADR 0010; wire format in
 * packages/protocol/README.md, "Link") as WebAssembly, built from `crates/shrimp-link`, the same
 * Rust the board runs. Apache-2.0, like the protocol.
 *
 * - The browser (the lab's simulator): `await loadLink()` fetches the module next to the glue
 *   (Vite bundles it).
 * - Bun (the hub, tests): `linkSync()` from `@openshrimp/link/bun` reads it from disk.
 *
 * Both give the same `LinkModule`: the raw classes (`DeviceHandshake`, `HubHandshake`, `Link`,
 * `HubPake`, `DevicePake`) and functions (`sign`, `generateHubKey`, …). `SecureLink` wraps an
 * established `Link` for JavaScript. The build is checked in (`generated/`), rebuilt by
 * `bun run link:build`.
 */

export type LinkModule = Omit<typeof raw, "default" | "initSync">;
export type { DeviceHandshake, Established, HubHandshake, Link } from "../generated/shrimp_link.js";

/** The protocol version of the link: the first byte of frame 1. */
export const LINK_VERSION = 3;
/** Frame 1's second byte. */
export const MODE = { connect: 1, pair: 2 } as const;
/** The kind byte inside every transport frame. */
export const KIND = { text: 1, binary: 2 } as const;

let loading: Promise<LinkModule> | null = null;

/** The module in the browser (fetched once). */
export function loadLink(): Promise<LinkModule> {
  loading ??= init().then(() => raw as LinkModule);
  return loading;
}

/** Use a module that is already initialised (`linkSync`, or `loadLink`'s result). */
export const linkModule = (): LinkModule => raw as LinkModule;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { fatal: true });

/** An established link: frames in and out, text (JSON messages) and binary. */
export class SecureLink {
  constructor(private readonly link: raw.Link) {}

  /** One JSON message as a frame. */
  sealText(text: string): Uint8Array {
    return this.link.seal(KIND.text, utf8.encode(text));
  }

  /** Binary bytes (voice's frames) as a frame. */
  sealBinary(bytes: Uint8Array): Uint8Array {
    return this.link.seal(KIND.binary, bytes);
  }

  /**
   * One frame in. Throws when it does not verify (replayed, reordered, changed, truncated, from
   * another session); the link is closed for good after that, and the caller closes the socket.
   * A text frame whose body is not UTF-8 throws too.
   */
  open(
    frame: Uint8Array,
  ):
    | { kind: "text"; text: string }
    | { kind: "binary"; bytes: Uint8Array }
    | { kind: "other"; byte: number } {
    const plain = this.link.open(frame);
    const kind = plain[0]!;
    const body = plain.subarray(1);
    if (kind === KIND.text) return { kind: "text", text: fromUtf8.decode(body) };
    if (kind === KIND.binary) return { kind: "binary", bytes: body };
    return { kind: "other", byte: kind };
  }

  get closed(): boolean {
    return this.link.closed;
  }
}
