import { spawn, type ChildProcess } from "node:child_process";
import {
  ReadBuffer,
  serializeMessage,
  type JSONRPCMessage,
  type Transport,
} from "@modelcontextprotocol/client";
import { redactSecrets } from "../secrets/index.ts";

/**
 * The stdio transport for a connection's server, our own rather than the SDK's, for three
 * things the owner's command must get (#129):
 *
 * - **no shell:** the program and its arguments as a list (`spawn(command, args)`), never a
 *   string a shell parses;
 * - **a minimal environment:** exactly `env` (the caller builds it: `PATH` plus what the
 *   connection declares, secrets taken from the store), not the hub's;
 * - **its own process group** (`detached`: a new session), so stopping it stops whatever it
 *   started too (`npx` → `node`, `uvx` → `python`): `close()` signals the whole group, TERM then
 *   KILL after `KILL_AFTER_MS`. The hub closes every connection when it stops. If the hub dies
 *   without stopping, the server's stdin closes, which ends a well-behaved stdio server; under
 *   systemd the unit's control group ends the rest.
 *
 * Messages are newline-delimited JSON-RPC (the MCP stdio transport). The SDK's `connect` probes
 * a custom transport in place (`server/discover`, then `initialize` for an older server), so a
 * connection starts one process, not two.
 */
export const KILL_AFTER_MS = 2000;
/** How much of the server's stderr is kept for the error message (redacted). */
export const STDERR_TAIL = 2000;

export interface ProcessOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
}

export class ProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private proc: ChildProcess | null = null;
  private readonly buffer = new ReadBuffer();
  private exited: Promise<void> = Promise.resolve();
  private stderr = "";
  private closing = false;

  constructor(private readonly o: ProcessOptions) {}

  /** The server's process id (and its group's), while it runs. */
  get pid(): number | undefined {
    return this.proc?.pid;
  }

  /** The end of what the server wrote to stderr (redacted), for an error message. */
  get stderrTail(): string {
    return redactSecrets(this.stderr.trim());
  }

  start(): Promise<void> {
    if (this.proc) throw new Error("already started");
    return new Promise((resolve, reject) => {
      let started = false;
      const proc = spawn(this.o.command, this.o.args, {
        env: this.o.env,
        cwd: this.o.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        shell: false,
        windowsHide: true,
      });
      this.proc = proc;
      this.exited = new Promise((r) => proc.once("close", () => r()));
      proc.once("error", (e) => {
        if (!started) reject(e);
        else this.onerror?.(e);
      });
      proc.once("spawn", () => {
        started = true;
        resolve();
      });
      proc.once("close", () => {
        this.proc = null;
        this.onclose?.();
      });
      proc.stdout!.on("data", (chunk: Buffer) => {
        this.buffer.append(chunk);
        for (;;) {
          let msg: JSONRPCMessage | null;
          try {
            msg = this.buffer.readMessage();
          } catch (e) {
            this.onerror?.(e as Error);
            continue;
          }
          if (!msg) break;
          this.onmessage?.(msg);
        }
      });
      proc.stderr!.on("data", (chunk: Buffer) => {
        this.stderr = (this.stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
      });
      proc.stdin!.on("error", (e) => {
        if (!this.closing) this.onerror?.(e);
      });
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.proc?.stdin;
    if (!stdin || stdin.destroyed) return Promise.reject(new Error("the server's process is gone"));
    return new Promise((resolve, reject) => {
      stdin.write(serializeMessage(message), (e) => (e ? reject(e) : resolve()));
    });
  }

  /** Stop the server and everything it started: its stdin closes, the group gets TERM, then KILL. */
  async close(): Promise<void> {
    const proc = this.proc;
    if (!proc || this.closing) return this.exited;
    this.closing = true;
    proc.stdin?.end();
    signalGroup(proc.pid, "SIGTERM");
    const timer = setTimeout(() => signalGroup(proc.pid, "SIGKILL"), KILL_AFTER_MS);
    await this.exited;
    clearTimeout(timer);
    // The group may outlive its leader (a child that ignored TERM): make sure.
    signalGroup(proc.pid, "SIGKILL");
    this.buffer.clear();
  }
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is gone.
  }
}
