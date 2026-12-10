import type { Runner } from "./systemd-creds.ts";

/**
 * Tests: a stand-in for `systemd-creds` that behaves like it where the store can tell (a name
 * bound into each credential and checked on decrypt, base64 text out, values only on pipes).
 * It records every argv, so a test can check no value ever went into one. No crypto: it is a
 * fake for the plumbing; the real one is tested where it exists.
 */
export function fakeCreds(opts: { version?: number; failEncrypt?: string } = {}) {
  const argvs: string[][] = [];
  const run: Runner = async (argv, stdin) => {
    argvs.push(argv);
    const out = (s: string | Uint8Array, code = 0, stderr = "") => ({
      code,
      stdout: typeof s === "string" ? new TextEncoder().encode(s) : s,
      stderr,
    });
    if (argv[1] === "--version") return out(`systemd ${opts.version ?? 260} (fake)\n`);
    const name = argv.find((a) => a.startsWith("--name="))?.slice(7) ?? "";
    if (argv.includes("encrypt")) {
      if (opts.failEncrypt) return out("", 1, `${opts.failEncrypt}\n`);
      const cred = { fake: 1, name, v: Buffer.from(stdin).toString("base64") };
      return out(`${Buffer.from(JSON.stringify(cred)).toString("base64")}\n`);
    }
    if (argv.includes("decrypt")) {
      let cred: { name: string; v: string };
      try {
        cred = JSON.parse(Buffer.from(new TextDecoder().decode(stdin), "base64").toString());
      } catch {
        return out("", 1, "Bad credential format.\n");
      }
      if (cred.name !== name) return out("", 1, "Name in credential doesn't match expectations.\n");
      return out(Buffer.from(cred.v, "base64"));
    }
    return out("", 1, "unknown command\n");
  };
  return { run, argvs };
}
