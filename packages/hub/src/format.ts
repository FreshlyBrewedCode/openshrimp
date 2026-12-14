/**
 * Stored data stays readable by the version before (docs/agents/hub.md, "The data dir"; epic
 * #227): a hub that went back to the release before runs on the data the newer one wrote. A
 * change of format ships its reader one release before its writer; and a document with a format
 * number (`"v": n`) that is newer than the reader knows is **left as it is**: skipped, said in
 * the log, never set aside as corrupt. (A new write of that same item, in the reader's own
 * format, replaces it: the newer hub reads the older format.) `writtenBy`, when a file has it,
 * names the hub version that wrote it, for the sentence.
 */

/** The document's format number when it is newer than `reads` (null: not newer, or none). */
export function newerFormat(doc: unknown, reads: number): number | null {
  if (!doc || typeof doc !== "object") return null;
  const v = (doc as { v?: unknown }).v;
  return typeof v === "number" && Number.isInteger(v) && v > reads ? v : null;
}

/** "… is in format 2 (written by openshrimp 0.5.0); this hub reads format 1: left as it is". */
export function newerWords(what: string, doc: unknown, v: number, reads: number): string {
  const by = (doc as { writtenBy?: unknown }).writtenBy;
  const who = typeof by === "string" && by.length <= 40 ? ` (written by openshrimp ${by})` : "";
  return `${what} is in format ${v}${who}; this hub reads format ${reads}: left as it is (a newer hub wrote it)`;
}
