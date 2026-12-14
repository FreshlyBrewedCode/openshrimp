import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { LINK_VERSION, linkSync } from "@openshrimp/link/bun";
import { createQuickJsRunner } from "./apps/quickjs.ts";
import { adapterEntry } from "./brain/claude-code.ts";
import { DEFAULT_APP_DIR, DEFAULT_LAB_DIR } from "./config.ts";
import { RELEASE_KEYS, TEST_RELEASE_KEY } from "./update/manifest.ts";
import { detectVersion, HUB_ROOT, isCheckout, RELEASE_FILE, type HubVersion } from "./version.ts";
import { WORKER_SCRIPT } from "./voice/speech.ts";

/**
 * `openshrimp selfcheck`: whether this hub's install has every part it runs on, without starting
 * any of them and without reading the user's config or data (docs/agents/releases.md, "The hub's
 * release tarball"). A release install runs it right after installing its dependencies, before
 * it switches to the new release; CI runs it on the packed tarball.
 *
 * Each part says either nothing (it is in place) or one plain sentence: what is wrong and, where
 * there is one, what to do.
 */

export interface Part {
  name: string;
  /** null: in place; otherwise one sentence. */
  problem: string | null;
}

export interface SelfcheckOptions {
  /** The hub's root, where `RELEASE.json` and the plugin are (default: this install's). */
  root?: string;
  /** The built design lab and phone app (default: as `serve` finds them). */
  labDir?: string;
  appDir?: string;
  /** The running Bun's version (default `Bun.version`). */
  bunVersion?: string;
  /** The release keys this hub trusts (default `RELEASE_KEYS`). */
  releaseKeys?: readonly Uint8Array[];
  /** The platform and CPU the speech addon must be for (default this process's). */
  platform?: string;
  arch?: string;
}

/** An error's message, short and on one line, for the end of a sentence. */
const reason = (e: unknown): string => {
  const m = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();
  return m.length > 160 ? `${m.slice(0, 157)}...` : m;
};

const INSTALL = "install the dependencies again (bun install --frozen-lockfile --production)";

/** The release stamp's Bun version, when the root has a stamp that names one. */
function stampedBun(root: string): string | null {
  try {
    const s = JSON.parse(readFileSync(join(root, RELEASE_FILE), "utf8")) as {
      runtime?: { bun?: unknown };
    };
    return typeof s.runtime?.bun === "string" ? s.runtime.bun : null;
  } catch {
    return null;
  }
}

/** The speech addon's file, along the paths `sherpa-onnx-node` itself tries (its addon.js). */
function speechAddon(platform: string, arch: string): string | null {
  const pkg = createRequire(WORKER_SCRIPT).resolve("sherpa-onnx-node/package.json");
  const dir = dirname(pkg);
  const name = `sherpa-onnx-${platform === "win32" ? "win" : platform}-${arch}`;
  return (
    [
      join(dir, "node_modules", name, "sherpa-onnx.node"),
      join(dir, "..", name, "sherpa-onnx.node"),
      join(dir, "sherpa-onnx.node"),
    ].find((p) => existsSync(p)) ?? null
  );
}

export async function selfcheck(
  o: SelfcheckOptions = {},
): Promise<{ version: HubVersion; parts: Part[] }> {
  const root = o.root ?? HUB_ROOT;
  const stamped = existsSync(join(root, RELEASE_FILE));
  const warnings: string[] = [];
  const version = detectVersion({ root, warn: (l) => warnings.push(l) });
  const parts: Part[] = [];
  const check = async (name: string, run: () => string | null | Promise<string | null>) => {
    let problem: string | null;
    try {
      problem = await run();
    } catch (e) {
      problem = `${name}: ${reason(e)}.`;
    }
    parts.push({ name, problem });
  };

  await check("release stamp", () =>
    stamped && version.kind === "unknown"
      ? `The release stamp does not read (${warnings.join("; ") || RELEASE_FILE}), so this hub does not know its version.`
      : null,
  );
  await check("runtime", () => {
    const want = stamped ? stampedBun(root) : null;
    const have = o.bunVersion ?? Bun.version;
    return want && want !== have
      ? `This hub runs on Bun ${have}, but its release is made for Bun ${want}.`
      : null;
  });
  await check("release keys", () => {
    const keys = o.releaseKeys ?? RELEASE_KEYS;
    const test = keys.some((k) => Buffer.from(k).equals(Buffer.from(TEST_RELEASE_KEY)));
    // Only a checkout may (the same test as the version's): a release, a Nix package, a source
    // archive or an install whose stamp went missing never.
    return test && !isCheckout(root)
      ? `This hub trusts the TEST release key, which only a checkout may (this is a ${version.kind} install).`
      : null;
  });
  await check("link", () => {
    const v = linkSync().linkVersion();
    return v === LINK_VERSION
      ? null
      : `The link's WebAssembly speaks version ${v}, not ${LINK_VERSION}: it is from another build.`;
  });
  await check("app sandbox", async () => {
    const r = await createQuickJsRunner().run("return 1 + 1", { ctx: { now: Date.now() } });
    return r.ok && r.result === 2
      ? null
      : `QuickJS (the app sandbox) loads but does not run: ${r.ok ? `it returned ${JSON.stringify(r.result)}` : r.error.message}.`;
  });
  await check("speech", () => {
    if (!existsSync(WORKER_SCRIPT))
      return `The speech worker's script is missing (${WORKER_SCRIPT}).`;
    let addon: string | null;
    try {
      addon = speechAddon(o.platform ?? process.platform, o.arch ?? process.arch);
    } catch (e) {
      return `sherpa-onnx-node (speech to text) is not installed (${reason(e)}): ${INSTALL}.`;
    }
    return addon
      ? null
      : `sherpa-onnx-node has no speech addon for ${o.platform ?? process.platform}-${o.arch ?? process.arch}: ${INSTALL}.`;
  });
  await check("brain adapter", () => {
    let entry: string;
    try {
      entry = adapterEntry();
    } catch (e) {
      return `The brain's adapter (claude-agent-acp) is not installed (${reason(e)}): ${INSTALL}.`;
    }
    return existsSync(entry) ? null : `The brain's adapter has no entry at ${entry}: ${INSTALL}.`;
  });
  const bundle = (what: string, dir: string, build: string) => () =>
    existsSync(join(dir, "index.html"))
      ? null
      : `The ${what} is not built: no index.html in ${dir} (${build}).`;
  const labDir = o.labDir ?? (process.env.OPENSHRIMP_LAB_DIR || DEFAULT_LAB_DIR);
  const appDir = o.appDir ?? (process.env.OPENSHRIMP_APP_DIR || DEFAULT_APP_DIR);
  await check("design lab", bundle("design lab", labDir, "bun run lab:build"));
  await check("phone app", bundle("phone app", appDir, "bun run app:build"));
  await check("Claude Code plugin", () =>
    existsSync(join(root, ".claude-plugin", "marketplace.json")) &&
    existsSync(join(root, "integrations", "claude-code", ".claude-plugin", "plugin.json"))
      ? null
      : `The Claude Code plugin is not in ${root} (.claude-plugin and integrations/claude-code): connect claude-code would take it from the public repository instead.`,
  );
  return { version, parts };
}
