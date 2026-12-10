import { join } from "node:path";
import { DocumentStore, type Sealer } from "./document.ts";
import { redactSecrets } from "./redact.ts";
import { SecretError } from "./store.ts";

/**
 * `systemd-creds` in user scope, host key (ADR 0013): each value is encrypted with
 * `systemd-creds --user encrypt --with-key=host` and decrypted on use. The key is the machine's
 * `/var/lib/systemd/credential.secret` (root only, made by systemd on first use) mixed with the
 * user's id: the hub never sees it, a copy of the config dir is useless on another machine or
 * for another user, and root on this machine can still decrypt. Values cross only pipes (stdin
 * and stdout), never an argument.
 *
 * User scope needs **systemd 256 or newer** (`--user` and the `io.systemd.Credentials` service
 * an unprivileged process asks). Below that, `systemd-creds` works for root only, so a user
 * service can't use it; the hub then uses the encrypted file. In user scope systemd offers the
 * host key only: `--with-key=tpm2` is refused there ("not available in --uid= scoped mode"),
 * so a TPM does not help a user service; a system service could use `LoadCredentialEncrypted=`
 * with a TPM-bound key file for the encrypted file instead.
 *
 * Each credential carries its name (`openshrimp+<name with / as +>`), checked on decrypt, so a
 * credential moved to another name does not open. `--refuse-null` refuses a credential made
 * with the null key (one anyone could make). The credentials live in one document,
 * `<config dir>/secrets.creds.json`.
 */
export const CREDS_DOC = "secrets.creds.json";
/** The first systemd with user-scoped credentials. */
export const USER_SCOPE_SINCE = 256;

export interface CredsProbe {
  ok: boolean;
  /** The binary used. */
  bin?: string;
  /** systemd's version (`systemd-creds --version`). */
  version?: number;
  /** Why it is not usable, for `secret status`. */
  why?: string;
  /** How it was run (tests: a fake); the store runs it the same way. */
  run?: Runner;
}

export type Runner = (
  argv: string[],
  stdin: Uint8Array,
) => Promise<{ code: number; stdout: Uint8Array; stderr: string }>;

const childEnv = () => {
  const env = { ...process.env };
  delete env.OPENSHRIMP_SECRETS_KEY; // the file backend's key is no business of systemd-creds
  return env;
};

/**
 * The longest one `systemd-creds` call may take (it takes ~20 ms). The hub probes it before it
 * listens: a call that hangs (the credentials service stuck at boot) must not keep the hub, and
 * with it the board, off the network. Past it the call is killed and fails.
 */
export const RUN_TIMEOUT_MS = 10_000;

/** Run a program, its stdin given, its output read; killed and failed after `timeoutMs`. */
export function runWithTimeout(timeoutMs: number): Runner {
  return async (argv, stdin) => {
    const p = Bun.spawn(argv, { stdin, stdout: "pipe", stderr: "pipe", env: childEnv() });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill("SIGKILL");
    }, timeoutMs);
    try {
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).bytes(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      if (timedOut) throw new Error(`no answer within ${timeoutMs / 1000} s`);
      return { code, stdout, stderr };
    } finally {
      clearTimeout(timer);
    }
  };
}

export const spawnRunner: Runner = runWithTimeout(RUN_TIMEOUT_MS);

/** `a/b` → `openshrimp+a+b` (a credential name can't hold `/`; `+` can't be in a secret name). */
export const credName = (name: string) => `openshrimp+${name.replaceAll("/", "+")}`;

const firstLine = (s: string) => redactSecrets(s.trim().split("\n")[0] ?? "").slice(0, 200);

/**
 * Whether user-scoped `systemd-creds` works here: the binary, its version, and a round trip of
 * a fixed, non-secret probe value (which also makes systemd create the host key if there is
 * none yet).
 */
export async function probeSystemdCreds(
  opts: { bin?: string | null; run?: Runner } = {},
): Promise<CredsProbe> {
  const bin = opts.bin === undefined ? Bun.which("systemd-creds") : opts.bin;
  if (!bin) return { ok: false, why: "systemd-creds is not installed (no systemd here)" };
  const run = opts.run ?? spawnRunner;
  let version: number | undefined;
  try {
    const v = await run([bin, "--version"], new Uint8Array());
    version = Number(/systemd (\d+)/.exec(new TextDecoder().decode(v.stdout))?.[1]) || undefined;
  } catch (e) {
    return { ok: false, bin, why: `systemd-creds does not run (${(e as Error).message})` };
  }
  if (version !== undefined && version < USER_SCOPE_SINCE)
    return {
      ok: false,
      bin,
      version,
      why: `systemd ${version} has no user-scoped credentials (needs ${USER_SCOPE_SINCE} or newer); only root can use systemd-creds here`,
    };
  const probe = new TextEncoder().encode("openshrimp probe");
  try {
    const enc = await run(
      [bin, "--user", "encrypt", "--with-key=host", "--name=openshrimp-probe", "-", "-"],
      probe,
    );
    if (enc.code !== 0)
      return { ok: false, bin, version, why: `encrypting fails: ${firstLine(enc.stderr)}` };
    const dec = await run(
      [
        bin,
        "--user",
        "decrypt",
        "--refuse-null",
        "--newline=no",
        "--name=openshrimp-probe",
        "-",
        "-",
      ],
      enc.stdout,
    );
    if (dec.code !== 0 || new TextDecoder().decode(dec.stdout) !== "openshrimp probe")
      return { ok: false, bin, version, why: `decrypting fails: ${firstLine(dec.stderr)}` };
  } catch (e) {
    return { ok: false, bin, version, why: `systemd-creds does not run (${(e as Error).message})` };
  }
  return { ok: true, bin, version, run };
}

class CredsSealer implements Sealer {
  constructor(
    private readonly bin: string,
    private readonly run: Runner,
  ) {}

  keyId() {
    return "host";
  }

  async seal(name: string, value: string) {
    const r = await this.run(
      [this.bin, "--user", "encrypt", "--with-key=host", `--name=${credName(name)}`, "-", "-"],
      new TextEncoder().encode(value),
    );
    if (r.code !== 0)
      throw new SecretError(`systemd-creds could not encrypt "${name}": ${firstLine(r.stderr)}`);
    return new TextDecoder().decode(r.stdout).replace(/\s+/g, "");
  }

  async open(name: string, sealed: string) {
    const r = await this.run(
      [
        this.bin,
        "--user",
        "decrypt",
        "--refuse-null",
        "--newline=no",
        `--name=${credName(name)}`,
        "-",
        "-",
      ],
      new TextEncoder().encode(sealed),
    );
    if (r.code !== 0)
      throw new SecretError(
        `systemd-creds could not decrypt "${name}" (written on another machine or by another user, or damaged): ${firstLine(r.stderr)}`,
      );
    return new TextDecoder().decode(r.stdout);
  }
}

export function systemdCredsStore(opts: {
  configDir: string;
  bin: string;
  run?: Runner;
}): DocumentStore {
  return new DocumentStore(
    join(opts.configDir, CREDS_DOC),
    {
      id: "systemd-creds",
      key: "host",
      summary: "systemd-creds, host key",
      protects:
        "a copy of the config dir is useless on another machine or for another user; root on this machine can still read them",
    },
    new CredsSealer(opts.bin, opts.run ?? spawnRunner),
  );
}
