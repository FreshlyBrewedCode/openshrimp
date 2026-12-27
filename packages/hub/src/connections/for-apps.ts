import type { AppConnections, ToolFacts } from "../apps/mcp.ts";
import type { Connections } from "./proxy.ts";
import { checkHomeArgs } from "../home/plugin.ts";
import { kindOf, settingOf } from "./tools.ts";

/**
 * The connections as the apps runtime sees them (#139): which exist, one tool's facts (read or
 * changes things, runs or asks) and a call. Apps decide everything else themselves
 * (`apps/mcp.ts`): grants, approvals, caps, audit lines.
 */
export function connectionsForApps(c: Connections): AppConnections {
  return {
    names: () => c.names(),
    async tool(connection, tool): Promise<ToolFacts> {
      const conn = c.get(connection);
      if (!conn) return { ok: false, missing: "connection", known: c.names() };
      let tools = await c.tools(connection);
      let t = tools.find((x) => x.name === tool);
      // A name the kept list does not have: maybe it changed since; look once more.
      if (!t) {
        tools = await c.tools(connection, true);
        t = tools.find((x) => x.name === tool);
      }
      if (!t) return { ok: false, missing: "tool", known: tools.map((x) => x.name) };
      return {
        ok: true,
        kind: kindOf(t),
        setting: settingOf(c.get(connection) ?? conn, t),
        ...(t.title ? { title: t.title } : {}),
        ...(conn.transport === "home"
          ? { entity: t.entity, check: (a) => checkHomeArgs(t, a) }
          : {}),
      };
    },
    call: (connection, tool, args, signal) => c.callForApp(connection, tool, args, signal),
  };
}
