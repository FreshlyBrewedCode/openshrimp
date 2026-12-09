import { readFileSync, readdirSync } from "node:fs";

/**
 * A process and all its descendants, by PID (Linux: `/proc/<pid>/task/<tid>/children`). On a
 * system without `/proc` only the PID itself. Read before killing: once a parent dies, its
 * children move to init and can no longer be found from it.
 */
export function processTree(pid: number): number[] {
  const pids = [pid];
  for (let i = 0; i < pids.length; i++) {
    const p = pids[i]!;
    let tasks: string[];
    try {
      tasks = readdirSync(`/proc/${p}/task`);
    } catch {
      continue;
    }
    for (const tid of tasks) {
      let kids = "";
      try {
        kids = readFileSync(`/proc/${p}/task/${tid}/children`, "utf8");
      } catch {
        continue;
      }
      for (const k of kids.trim().split(/\s+/).filter(Boolean)) {
        const n = Number(k);
        if (Number.isInteger(n) && !pids.includes(n)) pids.push(n);
      }
    }
  }
  return pids;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Stop a process and its descendants: SIGTERM to each, then SIGKILL to whatever still runs
 * after `graceMs`. `exited` resolves when the root process is gone (Bun's `proc.exited`).
 */
export async function killTree(pid: number, exited: Promise<unknown>, graceMs = 3000) {
  const pids = processTree(pid);
  for (const p of pids)
    try {
      process.kill(p, "SIGTERM");
    } catch {
      // already gone
    }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([exited, new Promise((r) => (timer = setTimeout(r, graceMs)))]);
  clearTimeout(timer);
  // Descendants may outlive the root by a moment: give them the same grace, then kill.
  const deadline = Date.now() + graceMs;
  while (pids.some(alive) && Date.now() < deadline) await Bun.sleep(50);
  for (const p of pids)
    if (alive(p))
      try {
        process.kill(p, "SIGKILL");
      } catch {
        // gone meanwhile
      }
}
