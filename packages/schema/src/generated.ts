import { catalog } from "./catalog.ts";
import { jsonSchemas } from "./json-schema.ts";

/** The contents of `generated/`, by file name. */
export function generatedFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [name, schema] of Object.entries(jsonSchemas()))
    files[name] = JSON.stringify(schema, null, 2) + "\n";
  files["prompt.md"] = catalog.prompt() + "\n";
  return files;
}
