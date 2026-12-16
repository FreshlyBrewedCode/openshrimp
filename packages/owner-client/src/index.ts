/**
 * `@openshrimp/owner-client`: the phone's side of the owner role (ADR 0014), without a page.
 * Apache-2.0, like the protocol, so others can write their own app.
 *
 * - `enrol()`: pair a phone with the one-time secret of `openshrimp device invite`; returns the hub to pin.
 * - `OwnerLink`: connect with the pinned hub and the phone's key; state as `Live` topics,
 *   requests with answers, events, reconnects.
 * - `newPhoneKey()` / `identityOf()`: a non-extractable Ed25519 key in WebCrypto.
 *
 * Transport-independent and browser-safe: the WebSocket (`open`) and the link's WebAssembly
 * (`link`: `loadLink` in the browser, `linkSync` in Bun) are passed in.
 */
export { enrol, EnrolError, type EnrolFailure, type EnrolOptions } from "./enrol.ts";
export { identityOf, newPhoneKey, type OwnerIdentity } from "./identity.ts";
export {
  OwnerLink,
  OwnerRequestError,
  type Live,
  type OwnerLinkOptions,
  type OwnerLinkState,
} from "./link.ts";
export { frameOf, platformSocket, type HubPin, type LinkSource, type Socket } from "./socket.ts";
