import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * Bearer tokens for the MCP endpoint and the integration API. Each client (Claude Code on this
 * machine, the Claude Code plugin's hooks, a script) gets its own, so it can be revoked alone.
 * Only a SHA-256 hash is stored, in `<config dir>/tokens.json` (mode 0600); the token itself is
 * shown once, when it is created. The file is read on every check, so `openshrimp token revoke`
 * takes effect in a running hub at once.
 */

const TokenRecord = z.object({
  id: z.string(),
  name: z.string(),
  hash: z.string(),
  created: z.string(),
});
export type TokenRecord = z.infer<typeof TokenRecord>;
const TokenFile = z.object({ version: z.literal(1), tokens: z.array(TokenRecord) });

/** `osh_` + 256 random bits: the prefix makes a leaked token easy to recognise. */
const newToken = () => `osh_${randomBytes(32).toString("base64url")}`;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const NAME = /^[A-Za-z0-9._-]{1,40}$/;

export class TokenStore {
  readonly file: string;

  constructor(readonly dir: string) {
    this.file = join(dir, "tokens.json");
  }

  list(): TokenRecord[] {
    if (!existsSync(this.file)) return [];
    return TokenFile.parse(JSON.parse(readFileSync(this.file, "utf8"))).tokens;
  }

  /** A new token. The plain token is returned here and never stored. */
  create(name?: string, now = new Date()): { token: string; record: TokenRecord } {
    const all = this.list();
    const id = randomBytes(4).toString("hex");
    const n = name?.trim() || `token-${id}`;
    if (!NAME.test(n))
      throw new Error("a token name is 1 to 40 letters, digits, dots, dashes or _");
    if (all.some((t) => t.name === n))
      throw new Error(`a token named "${n}" exists; revoke it first`);
    const token = newToken();
    const record = { id, name: n, hash: hash(token), created: now.toISOString() };
    this.write([...all, record]);
    return { token, record };
  }

  /** Remove the token with this id or name. */
  revoke(idOrName: string): boolean {
    const all = this.list();
    const rest = all.filter((t) => t.id !== idOrName && t.name !== idOrName);
    if (rest.length === all.length) return false;
    this.write(rest);
    return true;
  }

  /** The token's record, or null. Compares hashes in constant time. */
  verify(token: string): TokenRecord | null {
    const h = Buffer.from(hash(token), "hex");
    let list: TokenRecord[];
    try {
      list = this.list();
    } catch {
      return null;
    }
    return list.find((t) => timingSafeEqual(Buffer.from(t.hash, "hex"), h)) ?? null;
  }

  private write(tokens: TokenRecord[]) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, tokens }, null, 2) + "\n", { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }
}

/** The token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(headers: Headers): string | null {
  return /^Bearer\s+(\S+)\s*$/i.exec(headers.get("authorization") ?? "")?.[1] ?? null;
}
