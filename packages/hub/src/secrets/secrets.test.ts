import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrainLog, readBrainLog } from "../brain/log.ts";
import { redact } from "../brain/acp.ts";
import { readDoc, type SecretDoc } from "./document.ts";
import { fakeCreds } from "./fake-creds.ts";
import { encryptedFileStore, FILE_DOC, keySource, openValue, parseKey, sealValue } from "./file.ts";
import { MemorySecretStore, openSecretStore, redactSecrets, SecretError } from "./index.ts";
import { forgetSecrets, rememberSecret } from "./redact.ts";
import { checkName } from "./store.ts";
import {
  CREDS_DOC,
  probeSystemdCreds,
  runWithTimeout,
  systemdCredsStore,
} from "./systemd-creds.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  forgetSecrets();
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), "openshrimp-secrets-"));
  dirs.push(d);
  return d;
};
/** A config dir and a state dir apart from it, as on a real hub. */
const dirsFor = () => {
  const root = tempDir();
  return { configDir: join(root, "config"), stateDir: join(root, "state"), env: {} };
};

const VALUE = "sk-test-0123456789abcdef";

describe("names", () => {
  test("namespaced paths pass; anything else is refused without a value in the message", () => {
    expect(checkName("mcp/gmail/token")).toBe("mcp/gmail/token");
    expect(checkName("provider/cheap/api-key_2.v1")).toBe("provider/cheap/api-key_2.v1");
    for (const bad of ["", "/a", "a/", "a//b", "../x", "a/.hidden", "a b", "a+b", "x".repeat(129)])
      expect(() => checkName(bad)).toThrow(SecretError);
  });
});

describe("the encrypted file", () => {
  test("round trip; the document is 0600 in the config dir, the key 0600 in the state dir", async () => {
    const o = dirsFor();
    const store = encryptedFileStore(o);
    expect(await store.list()).toEqual([]);
    expect(await store.get("mcp/gmail/token")).toBeNull();
    expect(existsSync(join(o.stateDir, "secrets.key"))).toBe(false); // nothing made by reading
    await store.set("mcp/gmail/token", VALUE);
    await store.set("provider/cheap/key", "another-value-ünïcode");
    expect(await store.get("mcp/gmail/token")).toBe(VALUE);
    expect(await store.get("provider/cheap/key")).toBe("another-value-ünïcode");
    expect(await store.list()).toEqual(["mcp/gmail/token", "provider/cheap/key"]);
    const doc = join(o.configDir, FILE_DOC);
    expect(statSync(doc).mode & 0o777).toBe(0o600);
    expect(statSync(join(o.stateDir, "secrets.key")).mode & 0o777).toBe(0o600);
    expect(statSync(o.stateDir).mode & 0o777).toBe(0o700);
    expect(readFileSync(doc, "utf8")).not.toContain(VALUE);
    expect(store.info).toMatchObject({ id: "file", key: "state dir" });
    expect(store.info.protects).toContain("not someone who can read your whole home directory");
    // A new write: a new nonce, so the same value seals differently.
    const before = readDoc(doc)!.secrets["mcp/gmail/token"];
    await store.set("mcp/gmail/token", VALUE);
    expect(readDoc(doc)!.secrets["mcp/gmail/token"]).not.toBe(before);
    expect(await store.remove("mcp/gmail/token")).toBe(true);
    expect(await store.remove("mcp/gmail/token")).toBe(false);
    expect(await store.list()).toEqual(["provider/cheap/key"]);
    await store.remove("provider/cheap/key");
    expect(existsSync(doc)).toBe(false); // the last one gone: no document
  });

  test("the sealing: version byte, name bound, tampering detected", () => {
    const key = Buffer.alloc(32, 7);
    const sealed = sealValue(key, "a/b", VALUE);
    expect(Buffer.from(sealed, "base64")[0]).toBe(1);
    expect(openValue(key, "a/b", sealed)).toBe(VALUE);
    expect(() => openValue(key, "a/c", sealed)).toThrow("does not decrypt");
    expect(() => openValue(Buffer.alloc(32, 8), "a/b", sealed)).toThrow("does not decrypt");
    const bytes = Buffer.from(sealed, "base64");
    bytes[20]! ^= 1;
    expect(() => openValue(key, "a/b", bytes.toString("base64"))).toThrow("does not decrypt");
    bytes[0] = 2;
    expect(() => openValue(key, "a/b", bytes.toString("base64"))).toThrow("unknown format");
    expect(() => openValue(key, "a/b", "AAAA")).toThrow("damaged");
  });

  test("a wrong key is named as such (and no value or key is in the message)", async () => {
    const o = dirsFor();
    const keyA = Buffer.alloc(32, 1).toString("base64");
    const keyB = Buffer.alloc(32, 2).toString("hex");
    await encryptedFileStore({ ...o, env: { OPENSHRIMP_SECRETS_KEY: keyA } }).set("a", VALUE);
    const wrong = encryptedFileStore({ ...o, env: { OPENSHRIMP_SECRETS_KEY: keyB } });
    const err = await wrong.get("a").then(
      () => null,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(SecretError);
    expect(err!.message).toContain("written with another key");
    expect(err!.message).not.toContain(VALUE);
    expect(err!.message).not.toContain(keyA);
    expect(err!.message).not.toContain(keyB);
    // Nor may it write over them with its own key.
    await expect(wrong.set("b", VALUE)).rejects.toThrow("another key");
    // A blob moved to another name in the file does not open.
    const docFile = join(o.configDir, FILE_DOC);
    const doc = readDoc(docFile)!;
    writeFileSync(docFile, JSON.stringify({ ...doc, secrets: { b: doc.secrets.a } }));
    const right = encryptedFileStore({ ...o, env: { OPENSHRIMP_SECRETS_KEY: keyA } });
    await expect(right.get("b")).rejects.toThrow("does not decrypt");
  });

  test("a damaged file is reported, never parsed as empty (and never written over)", async () => {
    const o = dirsFor();
    const store = encryptedFileStore(o);
    await store.set("a", VALUE);
    const doc = join(o.configDir, FILE_DOC);
    writeFileSync(doc, '{"version":1,"secr');
    await expect(store.get("a")).rejects.toThrow("damaged");
    await expect(store.list()).rejects.toThrow("damaged");
    await expect(store.set("b", VALUE)).rejects.toThrow("damaged");
    expect(readFileSync(doc, "utf8")).toBe('{"version":1,"secr');
  });

  test("a missing key never becomes a new key over old secrets", async () => {
    const o = dirsFor();
    await encryptedFileStore(o).set("a", VALUE);
    rmSync(join(o.stateDir, "secrets.key"));
    const store = encryptedFileStore(o);
    await expect(store.get("a")).rejects.toThrow("is missing");
    await expect(store.set("b", VALUE)).rejects.toThrow("is missing, and 1 secret(s) were written");
    expect(existsSync(join(o.stateDir, "secrets.key"))).toBe(false);
  });

  test("where the key comes from: env, a key file, a systemd credential, the state dir", () => {
    const o = dirsFor();
    expect(keySource(o)).toMatchObject({ kind: "state dir", creatable: true });
    expect(keySource({ ...o, env: { OPENSHRIMP_SECRETS_KEY: "x" } }).kind).toBe("env");
    const file = join(tempDir(), "mounted.key");
    expect(keySource({ ...o, env: { OPENSHRIMP_SECRETS_KEY_FILE: file } })).toMatchObject({
      kind: "key file",
      path: file,
    });
    const creds = tempDir();
    expect(keySource({ ...o, env: { CREDENTIALS_DIRECTORY: creds } }).kind).toBe("state dir");
    writeFileSync(join(creds, "openshrimp-secrets.key"), Buffer.alloc(32, 3));
    expect(keySource({ ...o, env: { CREDENTIALS_DIRECTORY: creds } }).kind).toBe(
      "systemd credential",
    );
    // Never next to the data.
    expect(() =>
      keySource({ ...o, env: { OPENSHRIMP_SECRETS_KEY_FILE: join(o.configDir, "k") } }),
    ).toThrow("inside the config dir");
    expect(() => keySource({ ...o, stateDir: join(o.configDir, "state") })).toThrow(
      "inside the config dir",
    );
  });

  test("a key file: created where it is named, refused when others may read it or it is not a key", async () => {
    const o = dirsFor();
    const file = join(tempDir(), "sub", "mounted.key");
    const env = { OPENSHRIMP_SECRETS_KEY_FILE: file };
    await encryptedFileStore({ ...o, env }).set("a", VALUE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(parseKey(readFileSync(file), "x")).toHaveLength(32);
    chmodSync(file, 0o644);
    await expect(encryptedFileStore({ ...o, env }).get("a")).rejects.toThrow(
      "may be read by others",
    );
    chmodSync(file, 0o600);
    writeFileSync(file, "not a key\n");
    const err = await encryptedFileStore({ ...o, env })
      .get("a")
      .catch((e: Error) => e);
    expect((err as Error).message).toContain("is not 32 bytes");
    expect((err as Error).message).not.toContain("not a key");
    // Raw bytes, hex and base64url are keys.
    expect(parseKey(Buffer.alloc(32, 9), "x")).toEqual(Buffer.alloc(32, 9));
    expect(parseKey(Buffer.alloc(32, 9).toString("hex"), "x")).toEqual(Buffer.alloc(32, 9));
    expect(parseKey(Buffer.alloc(32, 255).toString("base64url"), "x")).toEqual(
      Buffer.alloc(32, 255),
    );
  });

  test("concurrent writes from several processes lose nothing and share one key", async () => {
    const o = dirsFor();
    const script = join(tempDir(), "writer.ts");
    writeFileSync(
      script,
      `import { encryptedFileStore } from ${JSON.stringify(join(import.meta.dir, "file.ts"))};
const [configDir, stateDir, i] = process.argv.slice(2);
const s = encryptedFileStore({ configDir, stateDir, env: {} });
for (let k = 0; k < 5; k++) await s.set(\`w\${i}/n\${k}\`, \`value-\${i}-\${k}-padding\`);
`,
    );
    const procs = Array.from({ length: 6 }, (_, i) =>
      Bun.spawn(["bun", script, o.configDir, o.stateDir, String(i)], { stderr: "pipe" }),
    );
    const codes = await Promise.all(procs.map((p) => p.exited));
    expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
    const store = encryptedFileStore(o);
    const names = await store.list();
    expect(names).toHaveLength(30);
    for (let i = 0; i < 6; i++)
      for (let k = 0; k < 5; k++)
        expect(await store.get(`w${i}/n${k}`)).toBe(`value-${i}-${k}-padding`);
    expect(existsSync(`${join(o.configDir, FILE_DOC)}.lock`)).toBe(false);
  });

  test("a stale lock (its process gone) is taken over", async () => {
    const o = dirsFor();
    mkdirSync(o.configDir, { recursive: true });
    writeFileSync(join(o.configDir, `${FILE_DOC}.lock`), "999999999");
    await encryptedFileStore(o).set("a", VALUE);
    expect(await encryptedFileStore(o).get("a")).toBe(VALUE);
  });
});

describe("systemd-creds (a fake binary: the plumbing)", () => {
  test("round trip; the value crosses stdin only, never an argument; the name is bound", async () => {
    const fake = fakeCreds();
    const o = dirsFor();
    const store = systemdCredsStore({
      configDir: o.configDir,
      bin: "systemd-creds",
      run: fake.run,
    });
    await store.set("mcp/gmail/token", VALUE);
    expect(await store.get("mcp/gmail/token")).toBe(VALUE);
    expect(await store.list()).toEqual(["mcp/gmail/token"]);
    expect(fake.argvs.flat().join(" ")).not.toContain(VALUE);
    expect(fake.argvs[0]).toEqual([
      "systemd-creds",
      "--user",
      "encrypt",
      "--with-key=host",
      "--name=openshrimp+mcp+gmail+token",
      "-",
      "-",
    ]);
    expect(fake.argvs[1]).toContain("--refuse-null");
    const file = join(o.configDir, CREDS_DOC);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const doc = readDoc(file)!;
    writeFileSync(
      file,
      JSON.stringify({ ...doc, secrets: { other: doc.secrets["mcp/gmail/token"] } }),
    );
    await expect(store.get("other")).rejects.toThrow('could not decrypt "other"');
    expect(store.info.summary).toBe("systemd-creds, host key");
  });

  test("the probe: not installed, too old, refused", async () => {
    expect(await probeSystemdCreds({ bin: null })).toMatchObject({
      ok: false,
      why: expect.stringContaining("not installed"),
    });
    expect(
      await probeSystemdCreds({ bin: "x", run: fakeCreds({ version: 255 }).run }),
    ).toMatchObject({
      ok: false,
      version: 255,
      why: expect.stringContaining("needs 256 or newer"),
    });
    const refused = fakeCreds({
      failEncrypt: "Failed to encrypt: org.varlink.service.PermissionDenied",
    });
    expect(await probeSystemdCreds({ bin: "x", run: refused.run })).toMatchObject({
      ok: false,
      why: "encrypting fails: Failed to encrypt: org.varlink.service.PermissionDenied",
    });
    expect(await probeSystemdCreds({ bin: "x", run: fakeCreds().run })).toMatchObject({
      ok: true,
      version: 260,
    });
  });
});

describe("a systemd-creds that hangs", () => {
  test("the probe gives up (the hub then starts with the encrypted file)", async () => {
    const dir = tempDir();
    const bin = join(dir, "systemd-creds");
    writeFileSync(bin, "#!/usr/bin/env sh\nexec sleep 30\n", { mode: 0o755 });
    const t0 = Date.now();
    const probe = await probeSystemdCreds({ bin, run: runWithTimeout(300) });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(probe).toMatchObject({ ok: false, why: expect.stringContaining("no answer within") });
  });
});

// The real one, where it works (a recent systemd, user scope); skipped elsewhere (CI).
const real = await probeSystemdCreds();
describe.skipIf(!real.ok)("systemd-creds (the real one, user scope)", () => {
  test("round trip, the name bound, a damaged credential refused", async () => {
    const o = dirsFor();
    const store = systemdCredsStore({ configDir: o.configDir, bin: real.bin! });
    await store.set("test/throwaway", "throwaway-test-value");
    expect(await store.get("test/throwaway")).toBe("throwaway-test-value");
    const file = join(o.configDir, CREDS_DOC);
    const doc = readDoc(file) as SecretDoc;
    const blob = doc.secrets["test/throwaway"]!;
    writeFileSync(file, JSON.stringify({ ...doc, secrets: { "test/moved": blob } }));
    await expect(store.get("test/moved")).rejects.toThrow("could not decrypt");
    writeFileSync(
      file,
      JSON.stringify({ ...doc, secrets: { "test/throwaway": `x${blob.slice(1)}` } }),
    );
    await expect(store.get("test/throwaway")).rejects.toThrow("could not decrypt");
  });
});

describe("choosing", () => {
  const usable = async () => ({
    ok: true,
    bin: "systemd-creds",
    version: 260,
    run: fakeCreds().run,
  });
  const missing = async () => ({
    ok: false,
    why: "systemd-creds is not installed (no systemd here)",
  });

  test("the strongest here: systemd-creds where it works, else the encrypted file", async () => {
    const o = dirsFor();
    const a = await openSecretStore({ ...o, probe: usable });
    expect(a.store.info.id).toBe("systemd-creds");
    expect(a.why).toBe("the strongest here");
    const b = await openSecretStore({ ...o, probe: missing });
    expect(b.store.info.id).toBe("file");
    expect(b.why).toContain("not installed");
  });

  test("the one that holds the secrets wins over a stronger one; both: a warning", async () => {
    const o = dirsFor();
    await (await openSecretStore({ ...o, probe: missing })).store.set("a", VALUE);
    const later = await openSecretStore({ ...o, probe: usable });
    expect(later.store.info.id).toBe("file");
    expect(later.why).toBe("it holds the secrets");
    await (
      await openSecretStore({ ...o, force: "systemd-creds", probe: usable })
    ).store.set("b", VALUE);
    const both = await openSecretStore({ ...o, probe: usable });
    expect(both.store.info.id).toBe("systemd-creds");
    expect(both.warnings[0]).toContain("both");
  });

  test("a setting forces one; an unusable or unknown one is an error", async () => {
    const o = dirsFor();
    const f = await openSecretStore({ ...o, env: { OPENSHRIMP_SECRETS: "file" }, probe: usable });
    expect(f.store.info.id).toBe("file");
    expect(f.why).toBe("set by OPENSHRIMP_SECRETS");
    await expect(openSecretStore({ ...o, force: "systemd-creds", probe: missing })).rejects.toThrow(
      "not usable here",
    );
    await expect(openSecretStore({ ...o, force: "keychain", probe: usable })).rejects.toThrow(
      "not systemd-creds or file",
    );
  });

  test("secrets in systemd-creds that is gone: an error, not a silent empty store", async () => {
    const o = dirsFor();
    await (await openSecretStore({ ...o, probe: usable })).store.set("a", VALUE);
    await expect(openSecretStore({ ...o, probe: missing })).rejects.toThrow("not usable here");
  });
});

describe("redaction", () => {
  test("values read or written are redacted in the hub's, the brain's and an agent's lines", async () => {
    const store = new MemorySecretStore();
    await store.set("a", VALUE);
    await store.set("short", "abc"); // too short to track
    const quoted = 'with "quotes" and \\ inside';
    await store.set("q", quoted);
    expect(redactSecrets(`token ${VALUE} here`)).toBe("token [secret] here");
    expect(redactSecrets("abc stays")).toBe("abc stays");
    expect(redact(`stderr: ${VALUE} osh_brain_xyz`)).toBe("stderr: [secret] osh_brain_[redacted]");
    const dir = tempDir();
    const log = new BrainLog(dir);
    log.append({ kind: "tool", tool: "x", args: VALUE, result: `got ${quoted}` });
    const text = readFileSync(join(dir, "log.jsonl"), "utf8");
    expect(text).not.toContain(VALUE);
    expect(text).not.toContain(JSON.stringify(quoted).slice(1, -1));
    expect(readBrainLog(dir)[0]).toMatchObject({ args: "[secret]", result: "got [secret]" });
  });

  test("a value read from a file store is remembered too", async () => {
    const o = dirsFor();
    await encryptedFileStore(o).set("a", VALUE);
    forgetSecrets();
    expect(redactSecrets(VALUE)).toBe(VALUE);
    await encryptedFileStore(o).get("a");
    expect(redactSecrets(VALUE)).toBe("[secret]");
    rememberSecret("x");
  });
});
