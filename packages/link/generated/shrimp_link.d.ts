/* tslint:disable */
/* eslint-disable */

/**
 * The device's side: frame 1 written, frame 2 to read.
 */
export class DeviceHandshake {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Connect (NK) to the hub with this link key.
     */
    static connect(hub_key: Uint8Array | number[]): DeviceHandshake;
    /**
     * Read frame 2. Consumes the handshake.
     */
    finish(frame2: Uint8Array | number[]): Established;
    /**
     * Ask to pair (NX).
     */
    static pair(): DeviceHandshake;
    /**
     * Frame 1 to send.
     */
    readonly frame1: Uint8Array;
}

/**
 * The device's side of the code's PAKE (side B): the simulator's, once it pairs.
 */
export class DevicePake {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Check `pake-confirm`. Throws "confirmation did not match".
     */
    confirm(hub_mac: Uint8Array | number[]): void;
    static reply(kind: string, secret_bytes: Uint8Array | number[], hash: Uint8Array | number[], hub_message: Uint8Array | number[]): DevicePake;
    readonly mac: Uint8Array;
    readonly message: Uint8Array;
}

/**
 * The end of a handshake.
 */
export class Established {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The link (once).
     */
    takeLink(): Link;
    /**
     * The hub's frame 2 to send (empty on the device's side).
     */
    readonly frame: Uint8Array;
    /**
     * The handshake hash `h`.
     */
    readonly hash: Uint8Array;
    /**
     * The hub's static key, as the device received it (empty on the hub's side).
     */
    readonly hubKey: Uint8Array;
    /**
     * The hub's payload from frame 2 (empty on the hub's side).
     */
    readonly payload: Uint8Array;
}

/**
 * The hub's side: frame 1 read, frame 2 to write.
 */
export class HubHandshake {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Read frame 1 with the hub's private link key. Throws on another version (the message
     * names it), an unknown mode, or a message 1 that does not verify.
     */
    static accept(hub_private: Uint8Array | number[], frame1: Uint8Array | number[]): HubHandshake;
    /**
     * Frame 2 with `payload` (the JSON `hub` message), and the link. Consumes the handshake.
     */
    respond(payload: Uint8Array | number[]): Established;
    /**
     * 1: connect (NK), 2: pair (NX).
     */
    readonly mode: number;
}

/**
 * The hub's side of the code's PAKE (side A).
 */
export class HubPake {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Check `pake-reply`; returns the hub's mac for `pake-confirm`. Throws
     * "confirmation did not match" on a wrong code.
     */
    finish(device_message: Uint8Array | number[], device_mac: Uint8Array | number[]): Uint8Array;
    /**
     * Start with the secret the user brought (`kind` "code": six ASCII digits; "qr": 16 bytes;
     * "join": a phone's 16-byte enrolment secret, ADR 0014).
     */
    static start(kind: string, secret_bytes: Uint8Array | number[], hash: Uint8Array | number[]): HubPake;
    /**
     * `pake-start`'s `m`.
     */
    readonly message: Uint8Array;
}

/**
 * An established link: seal and open frames 3 and after.
 */
export class Link {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * One frame's plaintext: the kind byte, then the body. A failure closes the link for good.
     */
    open(frame: Uint8Array | number[]): Uint8Array;
    /**
     * One frame: `kind` (1 text, 2 binary) and the body.
     */
    seal(kind: number, body: Uint8Array | number[]): Uint8Array;
    readonly closed: boolean;
}

/**
 * The device's public key for its seed.
 */
export function devicePublicKey(seed: Uint8Array | number[]): Uint8Array;

/**
 * A fresh six-digit code (ASCII digits, leading zeros kept).
 */
export function drawCode(): string;

/**
 * A new QR secret (16 bytes) from the system's randomness, one per pairing session.
 */
export function drawQrSecret(): Uint8Array;

/**
 * A new hub link key pair: 32 bytes private ‖ 32 bytes public.
 */
export function generateHubKey(): Uint8Array;

/**
 * A new device seed (Ed25519, 32 bytes): the simulator's identity.
 */
export function generateSeed(): Uint8Array;

/**
 * The public half of a hub link key.
 */
export function hubPublicKey(_private: Uint8Array | number[]): Uint8Array;

/**
 * The protocol version of the link (3).
 */
export function linkVersion(): number;

/**
 * The longest body one frame carries.
 */
export function maxBody(): number;

/**
 * The pairing address the shrimp's QR code carries: `openshrimp:pair?v=1&k=…&s=…` for the
 * device's public key (32 bytes) and the QR secret (16 bytes).
 */
export function pairingAddress(key: Uint8Array | number[], secret: Uint8Array | number[]): string;

/**
 * The device's signature (64 bytes) over this connection's payload.
 */
export function sign(seed: Uint8Array | number[], mode_byte: number, hub_id: Uint8Array | number[], hash: Uint8Array | number[]): Uint8Array;

/**
 * The 110 bytes a device signs (mode 1: `hello`, 2: `pair`).
 */
export function signedPayload(mode_byte: number, hub_id: Uint8Array | number[], hash: Uint8Array | number[], _public: Uint8Array | number[]): Uint8Array;

/**
 * The test vectors as JSON (name → value), computed by this build: the hub's tests compare
 * them with `crates/shrimp-link/tests/vectors.json`. Fixed keys inside; never for a link.
 */
export function testVectors(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_devicehandshake_free: (a: number, b: number) => void;
    readonly __wbg_devicepake_free: (a: number, b: number) => void;
    readonly __wbg_established_free: (a: number, b: number) => void;
    readonly __wbg_hubhandshake_free: (a: number, b: number) => void;
    readonly __wbg_hubpake_free: (a: number, b: number) => void;
    readonly __wbg_link_free: (a: number, b: number) => void;
    readonly devicePublicKey: (a: number, b: number) => [number, number, number, number];
    readonly devicehandshake_connect: (a: number, b: number) => [number, number, number];
    readonly devicehandshake_finish: (a: number, b: number, c: number) => [number, number, number];
    readonly devicehandshake_frame1: (a: number) => [number, number];
    readonly devicehandshake_pair: () => [number, number, number];
    readonly devicepake_confirm: (a: number, b: number, c: number) => [number, number];
    readonly devicepake_mac: (a: number) => [number, number];
    readonly devicepake_message: (a: number) => [number, number];
    readonly devicepake_reply: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number];
    readonly drawCode: () => [number, number];
    readonly drawQrSecret: () => [number, number];
    readonly established_frame: (a: number) => [number, number];
    readonly established_hash: (a: number) => [number, number];
    readonly established_hubKey: (a: number) => [number, number];
    readonly established_payload: (a: number) => [number, number];
    readonly established_takeLink: (a: number) => [number, number, number];
    readonly generateHubKey: () => [number, number, number, number];
    readonly generateSeed: () => [number, number, number, number];
    readonly hubPublicKey: (a: number, b: number) => [number, number, number, number];
    readonly hubhandshake_accept: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly hubhandshake_mode: (a: number) => number;
    readonly hubhandshake_respond: (a: number, b: number, c: number) => [number, number, number];
    readonly hubpake_finish: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly hubpake_message: (a: number) => [number, number];
    readonly hubpake_start: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly linkVersion: () => number;
    readonly link_closed: (a: number) => number;
    readonly link_open: (a: number, b: number, c: number) => [number, number, number, number];
    readonly link_seal: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly maxBody: () => number;
    readonly pairingAddress: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly sign: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly signedPayload: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly testVectors: () => [number, number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
