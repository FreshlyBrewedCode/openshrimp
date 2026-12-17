import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/**
 * Writing `brain.json` from the phone (set-role, set-headlines; #213's review). The file may be
 * a symlink (a dotfiles checkout, a managed config): the link stays and its target is written,
 * atomically in the target's own folder, with the mode it has (0600 only for a new file). A
 * target the hub can't write (read-only, a Nix store path) is refused with where it is.
 */

/** Where the file really is and the mode to keep; `problem` when the hub can't write it there. */
export function rolesTarget(file: string): { path: string; mode: number; problem?: string } {
  let link = false;
  try {
    link = lstatSync(file).isSymbolicLink();
  } catch {
    // No file yet: it is made here, 0600.
    return { path: file, mode: 0o600 };
  }
  if (link && !existsSync(file)) {
    const to = resolve(dirname(file), readlinkSync(file));
    return {
      path: to,
      mode: 0o600,
      problem: `brain.json points to ${to}, which doesn't exist or is a loop of links. Fix it on your hub's computer.`,
    };
  }
  const path = realpathSync(file);
  const mode = statSync(path).mode & 0o777;
  try {
    accessSync(path, constants.W_OK);
    accessSync(dirname(path), constants.W_OK);
  } catch {
    return {
      path,
      mode,
      problem: `Your hub can't change brain.json: it is read-only at ${path}. Change it there, or where that file is managed.`,
    };
  }
  return { path, mode };
}

/** Raised when the file can't be written; `message` is the sentence for the phone. */
export class RolesReadOnly extends Error {}

/** Write `brain.json` (or its symlink's target) atomically, keeping its mode. */
export function writeRolesFile(file: string, text: string): void {
  stageRolesFile(file, text).commit();
}

/**
 * The new `brain.json` written beside its target, not yet in place: `commit` renames it there,
 * `discard` removes it. So a caller can swap a brain only once the file is sure to follow.
 */
export function stageRolesFile(file: string, text: string): { commit(): void; discard(): void } {
  const target = rolesTarget(file);
  if (target.problem) throw new RolesReadOnly(target.problem);
  const dir = dirname(target.path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(
    dir,
    `.${basename(target.path)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    const fd = openSync(tmp, "wx", target.mode);
    try {
      writeSync(fd, Buffer.from(text));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(tmp, target.mode);
  } catch (e) {
    drop(tmp);
    throw readOnly(e, target.path);
  }
  return {
    commit: () => {
      try {
        renameSync(tmp, target.path);
      } catch (e) {
        drop(tmp);
        throw readOnly(e, target.path);
      }
    },
    discard: () => drop(tmp),
  };
}

/** A failed write as the phone's sentence when it is about permissions; else the error itself. */
function readOnly(e: unknown, path: string): unknown {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "EACCES" || code === "EPERM" || code === "EROFS"
    ? new RolesReadOnly(
        `Your hub can't change brain.json at ${path}. Change it there, or where that file is managed.`,
      )
    : e;
}

/** Remove a temp file, quietly: a folder that turned read-only must not hide the first error. */
function drop(tmp: string) {
  try {
    rmSync(tmp, { force: true });
  } catch {
    // Left behind: a dot file beside brain.json, never read.
  }
}
