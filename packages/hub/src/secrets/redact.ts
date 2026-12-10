/**
 * The values this process has read from or written to the secret store, so the hub log, the
 * brain log and an agent's stderr can never print one: `redactSecrets` replaces each with
 * `[secret]` (its JSON-escaped form too, for lines that are JSON). Values shorter than
 * `MIN_REDACTED` characters are not tracked (they would blank out ordinary words); real
 * credentials are far longer.
 */
export const MIN_REDACTED = 8;
export const REDACTED = "[secret]";

const known = new Set<string>();
let ordered: string[] = [];

export function rememberSecret(value: string) {
  if (value.length < MIN_REDACTED) return;
  const before = known.size;
  known.add(value);
  const escaped = JSON.stringify(value).slice(1, -1);
  if (escaped !== value) known.add(escaped);
  // Longest first: a value that contains another is replaced whole.
  if (known.size !== before) ordered = [...known].sort((a, b) => b.length - a.length);
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const v of ordered) if (out.includes(v)) out = out.split(v).join(REDACTED);
  return out;
}

/** Tests only. */
export function forgetSecrets() {
  known.clear();
  ordered = [];
}
