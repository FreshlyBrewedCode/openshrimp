import { RELEASE_CHANNELS } from "@openshrimp/protocol";
import { SettingsError, type ReleaseChecks } from "./checks.ts";
import { HHMM, type SettingsPatch } from "./settings.ts";

/**
 * `openshrimp update …` over loopback, like `device update`: the CLI reaches the running hub with
 * its local key (`<data dir>/brain/say.key`) on `127.0.0.1` only (the server checks both), so the
 * hub that keeps the update state is the one that checks and changes it.
 *
 *   GET  /api/updates            the state (`UpdatesState`)
 *   POST /api/updates/check      look now                        → {ok, text}
 *   POST /api/updates/settings   {check?, at?, channel?, automatic?} → {settings, said}
 */

export const UPDATES_PATH = "/api/updates";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** A settings change as the CLI or the phone sends it; or why it is not one. */
export function readPatch(body: unknown): SettingsPatch | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "a JSON object of settings";
  const b = body as Record<string, unknown>;
  const patch: SettingsPatch = {};
  for (const k of Object.keys(b))
    if (!["check", "at", "channel", "automatic"].includes(k)) return `no setting "${k}"`;
  if (b.check !== undefined) {
    if (typeof b.check !== "boolean") return "check is true or false";
    patch.check = b.check;
  }
  if (b.automatic !== undefined) {
    if (typeof b.automatic !== "boolean") return "automatic is true or false";
    patch.automatic = b.automatic;
  }
  if (b.at !== undefined) {
    if (b.at !== null && (typeof b.at !== "string" || !HHMM.test(b.at)))
      return 'at is a time "hh:mm" or null (the default)';
    patch.at = b.at as string | null;
  }
  if (b.channel !== undefined) {
    if (!(RELEASE_CHANNELS as readonly unknown[]).includes(b.channel))
      return "channel is stable or prerelease";
    patch.channel = b.channel as SettingsPatch["channel"];
  }
  return patch;
}

export async function handleUpdates(
  req: Request,
  path: string,
  checks: ReleaseChecks | null,
): Promise<Response> {
  if (!checks) return json({ error: "this hub keeps no update state (no data dir)" }, 409);
  if (path === UPDATES_PATH && req.method === "GET") return json(checks.state());
  if (path === `${UPDATES_PATH}/check` && req.method === "POST")
    return json(await checks.check("openshrimp update check"));
  if (path === `${UPDATES_PATH}/settings` && req.method === "POST") {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "not JSON" }, 400);
    }
    const patch = readPatch(body);
    if (typeof patch === "string") return json({ error: patch }, 400);
    try {
      return json(checks.change(patch, "openshrimp update"));
    } catch (e) {
      if (e instanceof SettingsError) return json({ error: e.message }, 500);
      throw e;
    }
  }
  return json({ error: "not found" }, 404);
}
