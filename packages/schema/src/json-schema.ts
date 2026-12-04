import { z } from "zod";
import { GlyphsSchema } from "./glyphs.ts";
import { ScenarioSchema } from "./scenario.ts";
import { TokensSchema } from "./tokens.ts";
import { WidgetSpecSchema } from "./widget.ts";

/**
 * JSON Schemas generated from the Zod schemas, for consumers outside TypeScript (the Rust core,
 * MCP tool inputs). They check shapes and per-prop limits; graph rules such as "one root, no
 * orphans" live only in `validateWidget()`. Committed under `generated/` by `bun run generate`.
 */
export function jsonSchemas(): Record<string, object> {
  const opts = { target: "draft-2020-12", unrepresentable: "any" } as const;
  return {
    "widget.schema.json": {
      $id: "https://openshrimp.dev/schema/widget.schema.json",
      title: "OpenShrimp widget",
      ...z.toJSONSchema(WidgetSpecSchema, opts),
    },
    "scenario.schema.json": {
      $id: "https://openshrimp.dev/schema/scenario.schema.json",
      title: "OpenShrimp scenario",
      ...z.toJSONSchema(ScenarioSchema, opts),
    },
    "tokens.schema.json": {
      $id: "https://openshrimp.dev/schema/tokens.schema.json",
      title: "OpenShrimp tokens",
      ...z.toJSONSchema(TokensSchema, opts),
    },
    "glyphs.schema.json": {
      $id: "https://openshrimp.dev/schema/glyphs.schema.json",
      title: "OpenShrimp glyphs",
      ...z.toJSONSchema(GlyphsSchema, opts),
    },
  };
}
