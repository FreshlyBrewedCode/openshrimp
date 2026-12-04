import { existsSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

/**
 * The built design lab as static files, so one command and one URL give the simulator
 * (`openshrimp serve`). Read-only, GET only, nothing outside the directory (no `..`, no
 * symlink tricks beyond what the build put there). Vite's hashed files under `/assets/` cache
 * forever; everything else (index.html) is always re-checked.
 */

/** A lab build is there when its `index.html` is. */
export const hasLab = (dir: string): boolean => existsSync(join(dir, "index.html"));

export function serveStatic(dir: string, req: Request, pathname: string): Response | null {
  if (req.method !== "GET") return null;
  let rel: string;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (rel.includes("\0")) return null;
  const root = resolve(dir);
  const file = resolve(root, "." + (rel.endsWith("/") ? rel + "index.html" : rel));
  if (file !== root && !file.startsWith(root + sep)) return null;
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const cache = rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache";
  return new Response(Bun.file(file), {
    headers: { "Cache-Control": cache },
  });
}
