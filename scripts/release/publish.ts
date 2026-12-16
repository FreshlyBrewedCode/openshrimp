/**
 * Publishes a release on GitHub, for the `publish` jobs of release.yml and stable.yml
 * (docs/agents/releases.md, "Guardrails"): a draft, every file, then published by its id.
 *
 *   bun scripts/release/publish.ts publish --title T --notes N --target <commit> \
 *     (--prerelease | --latest) <file>…
 *   bun scripts/release/publish.ts clean-up
 *
 * From the environment: `TAG`, `GITHUB_REPOSITORY`, `GH_TOKEN`, `RUNNER_TEMP`.
 *
 * The draft's id comes from the call that makes it and is written to `$RUNNER_TEMP/draft-id`
 * before anything else can fail. Never look the draft up in the list of releases: GitHub's list
 * lags behind, and the first publish (2026-12-16) found no draft a second after making it, so it
 * failed and its clean-up knew no id.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";

export interface GitHub {
  api: string;
  /** Where a release's files go; the address GitHub answers with must start with it. */
  uploads: string;
  token: string;
  /** The wait between the clean-up's tries. */
  pauseMs: number;
}

export interface Release {
  repository: string;
  tag: string;
  target: string;
  title: string;
  notes: string;
  kind: "prerelease" | "latest";
  files: string[];
}

const CALL_MS = 60_000;
const UPLOAD_MS = 5 * 60_000;
const CLEAN_UP_TRIES = 5;

async function call(
  gh: GitHub,
  method: string,
  url: string,
  body?: { json: unknown } | { bytes: Uint8Array<ArrayBuffer> },
): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetch(url, {
    method,
    // The token goes to the address asked for and nowhere else.
    redirect: "error",
    signal: AbortSignal.timeout(body && "bytes" in body ? UPLOAD_MS : CALL_MS),
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${gh.token}`,
      "x-github-api-version": "2022-11-28",
      ...(body
        ? { "content-type": "bytes" in body ? "application/octet-stream" : "application/json" }
        : {}),
    },
    ...(body ? { body: "bytes" in body ? body.bytes : JSON.stringify(body.json) } : {}),
  });
  const text = await r.text();
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON (an empty answer to a DELETE, a proxy's page): the status says enough.
  }
  return {
    status: r.status,
    json: json !== null && typeof json === "object" ? (json as Record<string, unknown>) : {},
  };
}

const failed = (what: string, r: { status: number; json: Record<string, unknown> }) =>
  new Error(`${what}: HTTP ${r.status} ${String(r.json.message ?? "")}`.trim());

/** Makes the draft, puts every file on it and publishes it. Throws on the first thing wrong. */
export async function publish(gh: GitHub, rel: Release, draftIdFile: string): Promise<number> {
  const files = rel.files.map((path) => ({
    name: basename(path),
    bytes: new Uint8Array(readFileSync(path)),
  }));
  if (files.length === 0) throw new Error("no files to publish");
  const releases = `${gh.api}/repos/${rel.repository}/releases`;

  const made = await call(gh, "POST", releases, {
    json: {
      tag_name: rel.tag,
      target_commitish: rel.target,
      name: rel.title,
      body: rel.notes,
      draft: true,
      prerelease: rel.kind === "prerelease",
    },
  });
  const id = made.json.id;
  if (made.status !== 201 || !Number.isSafeInteger(id))
    throw failed(`the draft for ${rel.tag} was not made`, made);
  writeFileSync(draftIdFile, `${String(id)}\n`);
  if (made.json.draft !== true || made.json.tag_name !== rel.tag)
    throw new Error(`release ${String(id)} is not a draft for ${rel.tag}`);

  const upload = String(made.json.upload_url).replace(/\{.*$/, "");
  if (!upload.startsWith(`${gh.uploads}/`))
    throw new Error(`files would go to an unknown address: ${upload}`);
  for (const f of files) {
    const up = await call(gh, "POST", `${upload}?name=${encodeURIComponent(f.name)}`, {
      bytes: f.bytes,
    });
    if (up.status !== 201) throw failed(`${f.name} was not uploaded`, up);
    const { name, state, size } = up.json;
    if (name !== f.name || state !== "uploaded" || size !== f.bytes.length)
      throw new Error(
        `${f.name} is not on the draft as sent: ${String(name)}, ${String(state)}, ${String(size)} of ${f.bytes.length} bytes`,
      );
  }

  const out = await call(gh, "PATCH", `${releases}/${String(id)}`, {
    json:
      rel.kind === "prerelease"
        ? { draft: false, prerelease: true, make_latest: "false" }
        : { draft: false, prerelease: false, make_latest: "true" },
  });
  if (out.status !== 200 || out.json.draft !== false)
    throw failed(`${rel.tag} was not published`, out);
  return id as number;
}

/**
 * After a failed or cancelled publish: deletes the draft this job made, by its id, if it still
 * is a draft. Several tries, as a read just after the draft was made may not find it yet.
 */
export async function cleanUp(
  gh: GitHub,
  repository: string,
  draftIdFile: string,
): Promise<string> {
  const id = existsSync(draftIdFile) ? readFileSync(draftIdFile, "utf8").trim() : "";
  if (id === "") return "no draft was made";
  if (!/^\d+$/.test(id)) throw new Error(`${draftIdFile} holds no release id`);
  const url = `${gh.api}/repos/${repository}/releases/${id}`;
  let last = "";
  for (let i = 0; i < CLEAN_UP_TRIES; i++) {
    if (i > 0) await Bun.sleep(gh.pauseMs);
    try {
      const now = await call(gh, "GET", url);
      if (now.status === 200 && now.json.draft === false)
        return `release ${id} is published: left as it is`;
      if (now.status === 200 && now.json.draft === true) {
        const gone = await call(gh, "DELETE", url);
        if (gone.status === 204) return `deleted the draft ${id}`;
        last = `DELETE answered ${gone.status}`;
      } else last = `GET answered ${now.status}`;
    } catch (e) {
      last = String(e);
    }
  }
  throw new Error(`the draft ${id} may be left behind (${last}): delete it by hand`);
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set`);
  return v;
}

async function main(argv: string[]): Promise<void> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      title: { type: "string" },
      notes: { type: "string" },
      target: { type: "string" },
      prerelease: { type: "boolean" },
      latest: { type: "boolean" },
    },
  });
  const [action, ...files] = positionals;
  const gh: GitHub = {
    api: "https://api.github.com",
    uploads: "https://uploads.github.com",
    token: env("GH_TOKEN"),
    pauseMs: 3_000,
  };
  const repository = env("GITHUB_REPOSITORY");
  const draftIdFile = join(env("RUNNER_TEMP"), "draft-id");
  if (action === "clean-up" && files.length === 0) {
    console.log(await cleanUp(gh, repository, draftIdFile));
    return;
  }
  if (action !== "publish" || !v.title || !v.notes || !v.target || !v.prerelease === !v.latest)
    throw new Error(
      "usage: publish.ts publish --title T --notes N --target <commit> (--prerelease | --latest) <file>… | clean-up",
    );
  const tag = env("TAG");
  const kind = v.prerelease ? "prerelease" : "latest";
  const id = await publish(
    gh,
    { repository, tag, target: v.target, title: v.title, notes: v.notes, kind, files },
    draftIdFile,
  );
  console.log(`published ${tag} (release ${id}, ${files.length} files)`);
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
