import { fromBase64url } from "@openshrimp/protocol";
import type { SecretStore } from "../secrets/store.ts";
import { checkImage } from "./image.ts";
import { checkManifest, ownerKey, releaseKeys } from "./signing.ts";
import type { Updates } from "./updates.ts";

/**
 * `openshrimp device update` over loopback (spike #155), like `device pair`: the CLI reaches the
 * running hub with its local key (`<data dir>/brain/say.key`) on `127.0.0.1` only; the server
 * checks both before it calls this.
 *
 *   POST   /api/device-update?device=<name>[&allowDowngrade=1]   the image's bytes, its manifest
 *          in the header `X-Firmware-Manifest` (base64url)     → {id, firmware, size, from, signer}
 *   GET    /api/device-update/<id>/events?after=n&wait=ms        what happened since n (long poll)
 *                                                                → {events, phase, over}
 *   DELETE /api/device-update/<id>                               cancel (before the restart)
 */

export const UPDATE_PATH = "/api/device-update";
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
  secrets: SecretStore | null = null,
): Promise<Response> {
  const url = new URL(req.url);
  if (path === UPDATE_PATH && req.method === "POST") {
    const name = url.searchParams.get("device") ?? "";
    if (!name) return json({ error: "which device? (?device=<name>)" }, 400);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const checked = checkImage(bytes);
    if (!checked.ok) return json({ error: `not an image for a shrimp: ${checked.error}` }, 400);
    const manifest = fromBase64url(req.headers.get("x-firmware-manifest") ?? "");
    if (!manifest)
      return json({ error: "the image's manifest is missing (X-Firmware-Manifest)" }, 400);
    // The hub checks what it offers: the manifest is this image's. The signature is checked by
    // the CLI (with the keys the owner names) and, finally, by the device against the keys it
    // trusts; here a key the hub does not know is reported, not refused.
    const owner = secrets ? await ownerKey(secrets).catch(() => null) : null;
    const m = checkManifest(
      manifest,
      checked.image,
      {
        release: releaseKeys(),
        owner: owner ? [owner.public] : [],
      },
      false,
    );
    if (!m.ok) return json({ error: m.error }, 400);
    const peer = updates.peerByName(name);
    const r = updates.start(name, checked.image, manifest, {
      allowDowngrade: url.searchParams.get("allowDowngrade") === "1",
    });
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({
      id: r.id,
      firmware: checked.image.version,
      size: checked.image.size,
      sha256: checked.image.sha256,
      from: peer?.firmware ?? "?",
      signer: m.signer,
      keyId: m.keyId,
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
