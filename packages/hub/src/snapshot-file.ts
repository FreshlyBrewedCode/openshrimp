import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

/** The rename succeeded but the directory flush failed. Stop using the old state until restart. */
export class UncertainWrite extends Error {}

/** A private snapshot one directory below the data dir, with a single synchronous writer.
 * Never set aside a damaged file or treat an I/O failure as an empty store. */
export class SnapshotFile {
  private parentSynced = false;

  constructor(
    private readonly file: string,
    private readonly maxBytes: number,
    private readonly flushDirectory: (fd: number) => void = fsyncSync,
  ) {}

  read(): unknown {
    rmSync(this.file + ".tmp", { force: true });
    const info = lstatSync(this.file, { throwIfNoEntry: false });
    if (!info) return undefined;
    if (!info.isFile() || info.size > this.maxBytes) throw new Error("invalid snapshot file");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(this.file)));
  }

  write(next: unknown) {
    const tmp = this.file + ".tmp";
    const bytes = Buffer.from(JSON.stringify(next));
    if (bytes.length > this.maxBytes) throw new Error("snapshot too large");
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    if (!this.parentSynced) {
      this.syncDirectory(dirname(dirname(this.file)));
      this.parentSynced = true;
    }
    const fd = openSync(tmp, "wx", 0o600);
    try {
      try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.file);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
    try {
      this.syncDirectory(dirname(this.file));
    } catch {
      throw new UncertainWrite();
    }
  }

  private syncDirectory(dir: string) {
    const fd = openSync(dir, "r");
    try {
      this.flushDirectory(fd);
    } catch (error) {
      // Some filesystems reject fsync on directories. Never mask a real I/O failure.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EOPNOTSUPP") throw error;
    } finally {
      closeSync(fd);
    }
  }
}
