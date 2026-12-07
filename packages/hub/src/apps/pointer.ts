/**
 * JSON Pointers (RFC 6901) into an app's store, for `tools.store`. `""` and `"/"` both mean the
 * whole document. Errors are sentences a model can act on; they reach the function as
 * `tools.store.<op> failed: <message>`.
 */

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
/** A plain own property, even for a key like `__proto__` (no prototype games). */
const put = (o: Obj | unknown[], k: string | number, v: unknown) =>
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });

/** The parts of a pointer; [] for the whole document. */
export function parsePointer(pointer: unknown): string[] {
  if (pointer === undefined || pointer === null || pointer === "" || pointer === "/") return [];
  if (typeof pointer !== "string" || !pointer.startsWith("/"))
    throw new Error(
      `a path is a JSON Pointer like "/items" or "/items/0/done", not ${JSON.stringify(pointer)}`,
    );
  return pointer
    .split("/")
    .slice(1)
    .map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"));
}

/** The value at a pointer, or undefined. */
export function getAt(doc: unknown, pointer: unknown): unknown {
  let cur = doc;
  for (const part of parsePointer(pointer)) {
    if (Array.isArray(cur) && /^\d+$/.test(part)) cur = cur[Number(part)];
    else if (isObject(cur) && Object.hasOwn(cur, part)) cur = cur[part];
    else return undefined;
  }
  return cur;
}

/**
 * Set the value at a pointer, in place. Missing objects on the way are created; in an array the
 * last part is an index up to its length, or `-` to append. The whole document stays an object.
 */
export function setAt(doc: Obj, pointer: unknown, value: unknown): Obj {
  const parts = parsePointer(pointer);
  if (parts.length === 0) {
    if (!isObject(value)) throw new Error("the store is one JSON object; set a key in it instead");
    return value;
  }
  let cur: unknown = doc;
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    if (Array.isArray(cur)) {
      const index = part === "-" ? cur.length : /^\d+$/.test(part) ? Number(part) : NaN;
      if (!(index <= cur.length))
        throw new Error(
          `/${parts.slice(0, i + 1).join("/")}: an array takes an index from 0 to ${cur.length}, or "-" to append`,
        );
      if (last) {
        put(cur, index, value);
        return doc;
      }
      if (cur[index] === undefined) put(cur, index, {});
      cur = cur[index];
    } else if (isObject(cur)) {
      if (last) {
        put(cur, part, value);
        return doc;
      }
      if (!Object.hasOwn(cur, part) || cur[part] === null) put(cur, part, {});
      cur = cur[part];
    } else
      throw new Error(
        `/${parts.slice(0, i).join("/")} is ${JSON.stringify(cur)}, not an object or array, so it has no "${part}"`,
      );
  }
  return doc;
}

/** RFC 7386 merge patch: objects merge key by key, null deletes a key, anything else replaces. */
export function mergePatch(target: unknown, patch: unknown): unknown {
  if (!isObject(patch)) return patch;
  const out: Obj = isObject(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else put(out, k, mergePatch(Object.hasOwn(out, k) ? out[k] : undefined, v));
  }
  return out;
}
