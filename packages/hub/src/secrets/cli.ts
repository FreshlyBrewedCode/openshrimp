import { readDoc } from "./document.ts";
import { encryptedFileStore, keyId, tilde } from "./file.ts";
import {
  BACKENDS,
  openBackend,
  openSecretStore,
  parseBackend,
  secretsLine,
  SECRETS_ENV,
  type OpenOptions,
} from "./index.ts";
import { checkName, SecretError } from "./store.ts";

export const SECRET_HELP = `  secret set <name>              Keep a secret for the hub (an MCP server's key, say): the value
                                 from stdin, or typed without echo; never as an argument
  secret list                    The names (never the values) and which backend keeps them
  secret remove <name>           Remove a secret
  secret status                  The backend, where its key is and what it protects against
  secret migrate ${BACKENDS.join("|")}
                                 Move every secret to that backend (no value is shown)
`;
export const SECRET_USAGE = `usage: openshrimp secret set <name> | list | remove <name> | status | migrate ${BACKENDS.join("|")}`;

/** A terminal's input as `readHidden` needs it (process.stdin, or a fake in tests). */
export interface RawInput {
  setRawMode(on: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", fn: (chunk: Buffer | string) => void): unknown;
  off(event: "data", fn: (chunk: Buffer | string) => void): unknown;
}

/**
 * Ask on a terminal without echo: raw mode, nothing of what is typed is written back (not even
 * stars). Enter ends it; Ctrl+C or Ctrl+D cancels (null); Backspace deletes; escape sequences
 * (arrow keys) are ignored.
 */
export function readHidden(
  question: string,
  input: RawInput,
  output: { write(s: string): unknown },
): Promise<string | null> {
  return new Promise((resolve) => {
    let value = "";
    let escape = false;
    const done = (v: string | null) => {
      input.off("data", onData);
      input.setRawMode(false);
      input.pause();
      output.write("\n");
      resolve(v);
    };
    const onData = (chunk: Buffer | string) => {
      for (const ch of typeof chunk === "string" ? chunk : chunk.toString("utf8")) {
        if (escape) {
          if (/[A-Za-z~]/.test(ch)) escape = false;
          continue;
        }
        if (ch === "\r" || ch === "\n") return done(value);
        if (ch === "\u0003" || ch === "\u0004") return done(null);
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else if (ch === "\u001b") escape = true;
        else if (ch >= " ") value += ch;
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
  });
}

export interface SecretCliOptions extends OpenOptions {
  out(line: string): void;
  err(line: string): void;
  /** Where the value comes from: a terminal (asked twice, without echo) or a pipe. */
  input?: { tty: boolean; read(): Promise<string>; ask(question: string): Promise<string | null> };
}

const defaultInput = (): NonNullable<SecretCliOptions["input"]> => ({
  tty: Boolean(process.stdin.isTTY),
  read: () => Bun.stdin.text(),
  ask: (q) => readHidden(q, process.stdin as unknown as RawInput, process.stderr),
});

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** `openshrimp secret …`; null: not a secret command (the caller prints the usage). */
export async function secretCommand(
  action: string | undefined,
  args: string[],
  o: SecretCliOptions,
): Promise<number | null> {
  try {
    return await run(action, args, o);
  } catch (e) {
    if (!(e instanceof SecretError)) throw e;
    o.err(`openshrimp: ${e.message}`);
    return 1;
  }
}

/**
 * The hub's own secrets (`hub/…`, such as its firmware key, ADR 0015) are made and kept by the
 * hub: replacing or removing one by hand would silently orphan what it signed, so `secret set`
 * and `secret remove` refuse them (`secret list` shows them).
 */
function notTheHubs(name: string): string {
  if (name === "hub" || name.startsWith("hub/"))
    throw new SecretError(
      `"${name}" is one of the hub's own secrets (hub/…): the hub makes and keeps them, and "openshrimp secret" does not set or remove them`,
    );
  return name;
}

async function run(
  action: string | undefined,
  args: string[],
  o: SecretCliOptions,
): Promise<number | null> {
  if (action === "set") {
    if (args.length > 1) {
      // Never echo it back: it may be the value.
      o.err(
        "openshrimp: a secret's value never goes in an argument (the process list and your shell history would keep it): pipe it in, or type it at the prompt",
      );
      return 1;
    }
    if (args.length !== 1) return null;
    const name = notTheHubs(checkName(args[0]!));
    const value = await readValue(name, o.input ?? defaultInput(), o);
    if (value === null) return 1;
    const { store } = await openSecretStore(o);
    await store.set(name, value);
    o.out(`Kept "${name}" (${store.info.summary}).`);
    return 0;
  }
  if (action === "list" && args.length === 0) {
    const { store, warnings } = await openSecretStore(o);
    const names = await store.list();
    o.out(`Secrets: ${store.info.summary}`);
    for (const w of warnings) o.err(`warning: ${w}`);
    if (names.length === 0) o.out("  none yet (openshrimp secret set <name>)");
    for (const n of names) o.out(`  ${n}`);
    return 0;
  }
  if (action === "remove" && args.length === 1) {
    const name = notTheHubs(checkName(args[0]!));
    const { store } = await openSecretStore(o);
    if (!(await store.remove(name))) {
      o.err(`openshrimp: no secret named "${name}"`);
      return 1;
    }
    o.out(`Removed "${name}".`);
    return 0;
  }
  if (action === "status" && args.length === 0) return status(o);
  if (action === "migrate" && args.length === 1)
    return migrate(parseBackend(args[0]!, "migrate"), o);
  return null;
}

async function readValue(
  name: string,
  input: NonNullable<SecretCliOptions["input"]>,
  o: SecretCliOptions,
): Promise<string | null> {
  if (!input.tty) {
    const v = (await input.read()).replace(/\r?\n$/, "");
    if (v === "") {
      o.err(`openshrimp: no value on stdin for "${name}"`);
      return null;
    }
    return v;
  }
  const first = await input.ask(`Value for ${name} (not shown): `);
  if (!first) {
    o.err("openshrimp: nothing kept");
    return null;
  }
  const again = await input.ask("Again, to be sure: ");
  if (again !== first) {
    o.err("openshrimp: the two did not match; nothing kept");
    return null;
  }
  return first;
}

async function status(o: SecretCliOptions): Promise<number> {
  const opened = await openSecretStore(o);
  const { store, systemdCreds: c } = opened;
  const names = await store.list();
  o.out(`Secrets: ${store.info.summary}`);
  o.out(`  meaning    ${store.info.protects}`);
  o.out(`  chosen     ${opened.why}`);
  o.out(`  kept in    ${tilde(store.file)} (${plural(names.length, "secret")})`);
  for (const w of opened.warnings) o.out(`  WARNING    ${w}`);
  o.out(
    `  systemd    ${
      c.ok
        ? `systemd-creds usable: systemd ${c.version ?? "?"}, user scope (the host key; systemd offers no TPM there)`
        : `systemd-creds not usable: ${c.why}`
    }`,
  );
  // The encrypted file's key, whether it is the chosen one or not (migrate's target).
  try {
    const file = encryptedFileStore(o);
    const key = file.key.read();
    const doc = readDoc(file.file);
    const wrong = key && doc?.key && doc.key !== keyId(key);
    o.out(
      `  file key   ${file.key.source.where}: ${
        key
          ? wrong
            ? `WRONG KEY (the file was written with key id ${doc!.key})`
            : "present"
          : "made on the first secret"
      }`,
    );
  } catch (e) {
    o.out(`  file key   ${(e as Error).message}`);
  }
  return 0;
}

async function migrate(to: (typeof BACKENDS)[number], o: SecretCliOptions): Promise<number> {
  const { store: from, systemdCreds } = await openSecretStore(o);
  const target = openBackend(to, o, systemdCreds);
  if (from.info.id === to) {
    o.out(`The secrets are in ${from.info.summary} already.`);
    return 0;
  }
  const names = await from.list();
  // Copy and check every one before removing any: a failure leaves the source whole.
  for (const n of names) {
    const v = await from.get(n);
    if (v === null) continue;
    await target.set(n, v);
    if ((await target.get(n)) !== v) throw new SecretError(`"${n}" did not read back from ${to}`);
  }
  for (const n of names) await from.remove(n);
  o.out(
    `Moved ${plural(names.length, "secret")} from ${from.info.summary} to ${target.info.summary}.`,
  );
  o.out(`Secrets: ${secretsLine(target)}`);
  if ((o.env ?? process.env)[SECRETS_ENV] || o.force)
    o.out(`Change ${SECRETS_ENV} (or --secrets) to ${to} too, or the hub keeps the old one.`);
  o.out("Restart the hub if it is running, so it uses them there.");
  return 0;
}
