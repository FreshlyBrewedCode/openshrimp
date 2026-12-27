import { join } from "node:path";
import { createInterface } from "node:readline";
import { serve } from "../../../packages/hub/src/server.ts";
import { TokenStore } from "../../../packages/hub/src/tokens.ts";

// A real hub for the component's tests: in the folder given, on a free loopback port, without a
// brain. A line in ({"connection", "tool"?, "args"?}) calls a tool as an approved app would, or
// lists them; a line out answers it.

const dir = process.argv[2]!;
const serving = serve({
  port: Number(process.argv[3] ?? 0),
  tokens: new TokenStore(join(dir, "config")),
  dataDir: join(dir, "data"),
  builtins: false,
  version: "test",
  log: (l) => console.error(l),
});
await serving.ready;
console.log(JSON.stringify({ url: serving.url }));
for await (const line of createInterface({ input: process.stdin })) {
  const { connection, tool, args } = JSON.parse(line);
  try {
    const c = serving.connections;
    const out = tool ? await c.callForApp(connection, tool, args) : await c.tools(connection);
    console.log(JSON.stringify({ ok: "structuredContent" in out ? out.structuredContent : out }));
  } catch (e) {
    console.log(JSON.stringify({ problem: (e as Error).message }));
  }
}
await serving.stop();
