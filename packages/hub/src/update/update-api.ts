import { fromBase64url, MANIFEST_BYTES } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { firmwareKey } from "./firmware-key.ts";
import { checkImage } from "./image.ts";
import { checkManifest, mismatch, RELEASE_KEYS } from "./manifest.ts";
import type { AskState } from "./trust.ts";
import { shortHash, type Updates } from "./updates.ts";

/**
 * `openshrimp device update` over loopback, like `device pair`: the CLI reaches the running hub
 * with its local key (`<data dir>/brain/say.key`) on `127.0.0.1` only; the server checks both
 * before it calls this.
 *
 *   POST   /api/device-update?device=<name>[&allowDowngrade=1][&ask=1]   the image's bytes,
 *          its signed manifest in the header `X-Firmware-Manifest` (base64url); `ask`: offered
 *          with `origin` `auto`, the shrimp asks "Update?" on its screen first
 *                                       → {id, version, order, size, sha256, from, signer, keyId}
 *   GET    /api/device-update?device=<name>                      the update under way for it
 *                                                                → {id, phase} (404: none)
 *   GET    /api/device-update/<id>/events?after=n&wait=ms        what happened since n (long poll)
 *                                                                → {events, phase, over}
 *   DELETE /api/device-update/<id>                               cancel (before the restart)
 *   POST   /api/device-update/trust?device=<name>                ask the shrimp to trust this
 *          hub's firmware key (`device trust-firmware`)           → {id, keyId, fingerprint}
 *   GET    /api/device-update/trust/<id>?after=<state>&wait=ms   the ask's state once it changes
 *                                                                → {state, over, earlier?, still?}
 *          (`earlier`: after a No, the fingerprint of the earlier key the shrimp still trusts;
 *          `still`: its `asking` is a question from an earlier ask, still open)
 *
 * The hub offers only what it can vouch for: an image that checks out, with a manifest that is
 * this image's and is signed by a release key or by this hub's own firmware key.
 */

export const UPDATE_PATH = "/api/device-update";
export const TRUST_PATH = `${UPDATE_PATH}/trust`;
const MAX_WAIT_MS = 15_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export async function handleUpdate(
  req: Request,
  path: string,
  updates: Updates,
  secrets: SecretStore | null,
): Promise<Response> {
  const url = new URL(req.url);
  if (path === UPDATE_PATH && req.method === "POST") {
    const name = url.searchParams.get("device") ?? "";
    if (!name) return json({ error: "which shrimp? (?device=<name>)" }, 400);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const checked = checkImage(bytes);
    if (!checked.ok) return json({ error: `not an image for a shrimp: ${checked.error}` }, 400);
    const manifest = fromBase64url(req.headers.get("x-firmware-manifest") ?? "", MANIFEST_BYTES);
    if (!manifest)
      return json({ error: "the image's signed manifest is missing (X-Firmware-Manifest)" }, 400);
    const hub = secrets ? await firmwareKey(secrets).catch(() => null) : null;
    const m = checkManifest(manifest, { release: RELEASE_KEYS, hub: hub?.key.public ?? null });
    if (!m.ok) return json({ error: m.message }, 400);
    const wrong = mismatch(m.manifest, checked.image);
    if (wrong) return json({ error: wrong }, 400);
    const peer = updates.peerByName(name);
    const r = updates.start(name, checked.image, manifest, {
      allowDowngrade: url.searchParams.get("allowDowngrade") === "1",
      ask: url.searchParams.get("ask") === "1",
      hubKeyId: hub?.key.id ?? null,
    });
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({
      id: r.id,
      version: m.manifest.version,
      order: m.manifest.order,
      size: checked.image.size,
      sha256: checked.image.sha256,
      image: shortHash(checked.image.sha256),
      from: peer?.firmware ?? "?",
      signer: m.signer,
      keyId: Buffer.from(m.manifest.keyId).toString("hex"),
    });
  }
  if (path === UPDATE_PATH && req.method === "GET") {
    const name = url.searchParams.get("device") ?? "";
    if (!name) return json({ error: "which shrimp? (?device=<name>)" }, 400);
    const s = updates.running(name);
    if (!s) return json({ error: `no update under way for ${name}` }, 404);
    return json({ id: s.id, phase: s.phase });
  }
  if (path === TRUST_PATH && req.method === "POST") {
    const name = url.searchParams.get("device") ?? "";
    if (!name) return json({ error: "which shrimp? (?device=<name>)" }, 400);
    const hub = secrets ? await firmwareKey(secrets).catch(() => null) : null;
    if (!hub)
      return json(
        { error: "this hub has no firmware key (openshrimp firmware key --create makes one)" },
        409,
      );
    const r = updates.askTrust(name, hub.key.public);
    if (!r.ok) return json({ error: r.error }, 409);
    return json({ id: r.id, keyId: r.keyId, fingerprint: r.fingerprint });
  }
  const t = new RegExp(`^${TRUST_PATH}/(\\d+)$`).exec(path);
  if (t && req.method === "GET") {
    const ask = updates.trust.get(Number(t[1]));
    if (!ask) return json({ error: "no such ask" }, 404);
    const after = url.searchParams.get("after");
    const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get("wait") ?? 0) || 0));
    const state = await ask.next((after as AskState | null) ?? null, wait);
    return json({
      state,
      over: ask.over,
      ...(ask.earlier ? { earlier: ask.earlier } : {}),
      ...(ask.still ? { still: true } : {}),
    });
  }
  const m = new RegExp(`^${UPDATE_PATH}/(\\d+)(/events)?$`).exec(path);
  const s = m ? updates.session(Number(m[1])) : undefined;
  if (!m || !s) return json({ error: "no such update" }, 404);
  if (m[2] && req.method === "GET") {
    const after = Number(url.searchParams.get("after") ?? 0) || 0;
    const wait = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get("wait") ?? 0) || 0));
    const events = await s.since(after, wait);
    return json({ events, phase: s.phase, over: s.over });
  }
  if (!m[2] && req.method === "DELETE") {
    if (!updates.cancel(s.id))
      return json({ error: `too late to cancel (${s.phase})`, phase: s.phase }, 409);
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}
