import type { LinkModule } from "@openshrimp/link";

/** The part of a WebSocket the client uses (browsers and Bun both have it). */
export interface Socket {
  send(data: Uint8Array): void;
  binaryType?: string;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
}

/** A WebSocket of the platform (the browser's, Bun's). */
export const platformSocket = (url: string): Socket => new WebSocket(url) as unknown as Socket;

/** The link module: `loadLink` in the browser, `linkSync` in Bun. */
export type LinkSource = () => LinkModule | Promise<LinkModule>;

/** The bytes of a binary WebSocket message, or null for anything else. */
export function frameOf(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Uint8Array) return data;
  return null;
}

/** The hub the phone pinned at enrolment. */
export interface HubPin {
  /** The hub's id (16 bytes): the signature binds to it. */
  hubId: Uint8Array;
  /** The hub's link key (32 bytes, X25519): `NK` connects only to it. */
  key: Uint8Array;
  /** Its name, as it said in the pairing. */
  name: string;
}
