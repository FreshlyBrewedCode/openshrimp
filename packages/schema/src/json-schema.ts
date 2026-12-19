import { z } from "zod";
import { AppManifestSchema } from "./app.ts";
import { GlyphsSchema } from "./glyphs.ts";
import { PageSchema } from "./page.ts";
import { ScenarioSchema } from "./scenario.ts";
import { TokensSchema } from "./tokens.ts";
import { WidgetSpecSchema } from "./widget.ts";

/**
 * JSON Schemas generated from the Zod schemas, for consumers outside TypeScript (the Rust core,
 * MCP tool inputs, tools that write apps). They check shapes and per-prop limits; graph rules such as "one root, no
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
    "page.schema.json": {
      $id: "https://openshrimp.dev/schema/page.schema.json",
      title: "OpenShrimp page",
      ...z.toJSONSchema(PageSchema, opts),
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
    "app.schema.json": {
      $id: "https://openshrimp.dev/schema/app.schema.json",
      title: "OpenShrimp app manifest",
      ...appSchema(opts),
    },
    "glyphs.schema.json": {
      $id: "https://openshrimp.dev/schema/glyphs.schema.json",
      title: "OpenShrimp glyphs",
      ...z.toJSONSchema(GlyphsSchema, opts),
    },
  };
}

/** The manifest's schema, with each template pointing at the widget schema instead of a copy. */
function appSchema(opts: Parameters<typeof z.toJSONSchema>[1]) {
  const schema = z.toJSONSchema(AppManifestSchema, opts) as unknown as {
    properties: { widgets: { additionalProperties: unknown } };
  };
  schema.properties.widgets.additionalProperties = { $ref: "widget.schema.json" };
  return schema;
}
