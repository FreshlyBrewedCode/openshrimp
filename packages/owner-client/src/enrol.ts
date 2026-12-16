import { SecureLink } from "@openshrimp/link";
import {
  fromBase64url,
  HUB_ID_BYTES,
  PAIRING_CONTEXT,
  parseHubIntro,
  parsePairHubMessage,
  PHONE_PAIR,
  PROTOCOL_VERSION,
  signInPayload,
  toBase64url,
  type PairDeviceMessage,
} from "@openshrimp/protocol";
import type { OwnerIdentity } from "./identity.ts";
import { frameOf, platformSocket, type HubPin, type LinkSource, type Socket } from "./socket.ts";

/**
 * Enrolling a phone (ADR 0014, section 2): the phone's side of `openshrimp device invite`. It opens the
 * hub's enrolment address (`enrolUrl(origin)`: `/device?v=3&join`) in pair mode (`NX`), runs the
 * same SPAKE2 and key confirmation as a shrimp's QR path with the one-time secret as the
 * password (`join:` · 16 bytes; the hub drew it, the phone brings it), checks the hub's mac, and
 * only then says who it is: `pair` with its public key and a signature over `h` (the identity's
 * `sign`: WebCrypto in the app). It returns the hub to pin: the id and the link key from the
 * handshake, which the link and the QR code never carried.
 *
 * Failures, for the person:
 * - `closed`: the hub closed without a word: no enrolment is open (the link ran out after ten
 *   minutes, was used already, or `openshrimp device invite` ended). "Run openshrimp device invite again."
 * - `wrong-secret`: the hub's check failed (a typo in the typed code, an old link).
 * - `wrong-hub`: the hub that answered is not the one the link named, or its mac did not match
 *   (someone else answered): nothing was sent about the phone.
 * - `unreachable`, `timeout`: the address did not answer.
 */
export type EnrolFailure = "closed" | "wrong-secret" | "wrong-hub" | "unreachable" | "timeout";

export class EnrolError extends Error {
  constructor(
    readonly reason: EnrolFailure,
    message: string,
  ) {
    super(message);
    this.name = "EnrolError";
  }
}

export interface EnrolOptions {
  /** `enrolUrl(origin)`: `wss://<name>/device?v=3&join`. */
  url: string;
  link: LinkSource;
  identity: OwnerIdentity;
  /** The one-time secret (16 bytes) from the link or the typed code (`parseJoin`). */
  secret: Uint8Array;
  /** The hub's id when the link carried it: the hub that answers must be that one. */
  hubId?: Uint8Array;
  /** The app and its version, stored with the phone (`openshrimp-app/0.4.0`). */
  app: string;
  open?: (url: string) => Socket;
  /** The whole enrolment, at most (default 30 s). */
  timeoutMs?: number;
}

export function enrol(o: EnrolOptions): Promise<{ pin: HubPin; name: string }> {
  return new Promise((resolve, reject) => {
    let done = false;
    let socket: Socket;
    const finish = (r: { pin: HubPin; name: string } | EnrolError) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {
        // Closed already.
      }
      if (r instanceof EnrolError) reject(r);
      else resolve(r);
    };
    const timer = setTimeout(
      () => finish(new EnrolError("timeout", "The hub did not answer in time. Try again.")),
      o.timeoutMs ?? 30_000,
    );
    void (async () => {
      const mod = await o.link();
      const hs = mod.DeviceHandshake.pair();
      try {
        socket = (o.open ?? platformSocket)(o.url);
      } catch {
        return finish(new EnrolError("unreachable", "Can't reach the hub at this address."));
      }
      socket.binaryType = "arraybuffer";
      let session: {
        link: SecureLink;
        hash: Uint8Array;
        hubId: Uint8Array;
        hubKey: Uint8Array;
        hub: string;
        pake: ReturnType<typeof mod.DevicePake.reply> | null;
        failed: boolean;
      } | null = null;
      let opened = false;
      const send = (m: PairDeviceMessage) =>
        session && socket.send(session.link.sealText(JSON.stringify(m)));
      socket.onopen = () => {
        opened = true;
        socket.send(hs.frame1);
      };
      socket.onerror = () => {
        if (!opened) finish(new EnrolError("unreachable", "Can't reach the hub at this address."));
      };
      socket.onclose = () => {
        if (!opened)
          return finish(new EnrolError("unreachable", "Can't reach the hub at this address."));
        if (session?.failed)
          return finish(
            new EnrolError(
              "wrong-secret",
              "The hub did not take this code. Check it, or run openshrimp device invite again.",
            ),
          );
        finish(
          new EnrolError(
            "closed",
            "This link has run out or was used already. Run openshrimp device invite on your hub's computer again.",
          ),
        );
      };
      // One frame after the other, also across the signature's await.
      let chain: Promise<unknown> = Promise.resolve();
      socket.onmessage = (e) => {
        const frame = frameOf(e.data);
        if (!frame) return finish(new EnrolError("wrong-hub", "The hub answered in clear text."));
        chain = chain.then(async () => {
          if (done) return;
          try {
            if (!session) {
              const est = hs.finish(frame);
              const intro = parseHubIntro(new TextDecoder().decode(est.payload));
              const hubId = intro.ok ? fromBase64url(intro.message.hubId, HUB_ID_BYTES) : null;
              if (!intro.ok || !hubId) throw new EnrolError("wrong-hub", "Not an OpenShrimp hub.");
              if (o.hubId && toBase64url(o.hubId) !== toBase64url(hubId))
                throw new EnrolError(
                  "wrong-hub",
                  "Another hub answered at this address than the one in the link.",
                );
              session = {
                link: new SecureLink(est.takeLink()),
                hash: est.hash,
                hubId,
                hubKey: est.hubKey,
                hub: intro.message.name,
                pake: null,
                failed: false,
              };
              est.free();
              return;
            }
            const plain = session.link.open(frame);
            if (plain.kind !== "text") return;
            const r = parsePairHubMessage(plain.text);
            if (!r.ok) throw new EnrolError("wrong-hub", `The hub said something odd: ${r.error}`);
            const m = r.message;
            if (m.t === "pake-start" && !session.pake) {
              if (m.via !== "join")
                throw new EnrolError("wrong-hub", "This address pairs shrimps, not phones.");
              session.pake = mod.DevicePake.reply(
                "join",
                o.secret,
                session.hash,
                fromBase64url(m.m)!,
              );
              return send({
                t: "pake-reply",
                m: toBase64url(session.pake.message),
                mac: toBase64url(session.pake.mac),
              });
            }
            if (m.t === "pake-confirm" && session.pake) {
              try {
                session.pake.confirm(fromBase64url(m.mac)!);
              } catch {
                throw new EnrolError("wrong-hub", "The hub could not prove it knows the code.");
              }
              session.pake = null;
              const payload = signInPayload({
                v: PROTOCOL_VERSION,
                hubId: session.hubId,
                nonce: session.hash,
                key: o.identity.key,
                context: PAIRING_CONTEXT,
              });
              const sig = await o.identity.sign(payload);
              return send({
                t: "pair",
                v: PROTOCOL_VERSION,
                ...PHONE_PAIR,
                firmware: o.app.slice(0, 32),
                key: toBase64url(o.identity.key),
                sig: toBase64url(sig),
              });
            }
            if (m.t === "pake-fail") {
              session.failed = true;
              return;
            }
            if (m.t === "paired")
              return finish({
                pin: { hubId: session.hubId, key: session.hubKey, name: session.hub },
                name: m.name,
              });
            throw new EnrolError("wrong-hub", `${m.t} out of order`);
          } catch (err) {
            finish(
              err instanceof EnrolError
                ? err
                : new EnrolError("wrong-hub", `The pairing failed: ${(err as Error).message}`),
            );
          }
        });
      };
    })().catch((err: unknown) =>
      finish(new EnrolError("unreachable", `The link did not start: ${(err as Error).message}`)),
    );
  });
}
