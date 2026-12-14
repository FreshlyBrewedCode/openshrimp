import { inflateRawSync } from "node:zlib";

/**
 * Reads files out of a zip (Bun ships its runtime as `bun-<target>.zip`, and `Bun.Archive` reads
 * tar but not zip). Only what that needs: the central directory, entries stored or deflated, no
 * zip64, no encryption, no multi-disk archives; everything else is refused in words. The zip as
 * a whole is checked against the signed index's SHA-256 before it gets here; each entry's CRC-32
 * and size are checked as well.
 */

export class ZipError extends Error {}

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  /** Where its local header is. */
  offset: number;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** The entries of a zip, from its central directory. */
export function zipEntries(zip: Uint8Array): ZipEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // The end of central directory record: 22 bytes, then a comment of at most 65535.
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--)
    if (view.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  if (end < 0) throw new ZipError("not a zip (no end of central directory)");
  if (view.getUint16(end + 4, true) !== 0 || view.getUint16(end + 6, true) !== 0)
    throw new ZipError("a zip in several parts: not read");
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const start = view.getUint32(end + 16, true);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff)
    throw new ZipError("a zip64 archive: not read");
  if (start + size > end) throw new ZipError("the zip's central directory is out of place");
  const out: ZipEntry[] = [];
  let at = start;
  const dec = new TextDecoder("utf-8", { fatal: true });
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL)
      throw new ZipError("the zip's central directory does not read");
    const flags = view.getUint16(at + 8, true);
    if (flags & 1) throw new ZipError("an encrypted zip: not read");
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    out.push({
      method: view.getUint16(at + 10, true),
      crc: view.getUint32(at + 16, true),
      compressedSize: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
      name: dec.decode(zip.subarray(at + 46, at + 46 + nameLen)),
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** CRC-32 (IEEE), as zip uses it. */
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One entry's bytes, checked against its size and CRC-32. */
export function zipRead(zip: Uint8Array, e: ZipEntry, max: number): Uint8Array {
  if (e.size > max) throw new ZipError(`${e.name} is ${e.size} bytes, more than ${max}: not read`);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  if (e.offset + 30 > zip.length || view.getUint32(e.offset, true) !== LOCAL)
    throw new ZipError(`${e.name}: its local header does not read`);
  const data =
    e.offset + 30 + view.getUint16(e.offset + 26, true) + view.getUint16(e.offset + 28, true);
  if (data + e.compressedSize > zip.length) throw new ZipError(`${e.name} runs past the zip's end`);
  const raw = zip.subarray(data, data + e.compressedSize);
  let out: Uint8Array;
  if (e.method === 0) out = raw;
  else if (e.method === 8) {
    try {
      out = new Uint8Array(inflateRawSync(raw, { maxOutputLength: Math.max(1, e.size) }));
    } catch (err) {
      throw new ZipError(`${e.name} does not inflate: ${(err as Error).message}`);
    }
  } else throw new ZipError(`${e.name} is compressed with method ${e.method}: not read`);
  if (out.length !== e.size || crc32(out) !== e.crc)
    throw new ZipError(`${e.name} does not match its size and CRC-32 in the zip`);
  return out;
}
