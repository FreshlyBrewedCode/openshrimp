// Writes generated/*.schema.json from the Zod schemas. `bun run generate` in packages/protocol;
// a test fails when the committed files are stale.
import { generatedFiles } from "../src/json-schema.ts";

for (const [name, content] of Object.entries(generatedFiles())) {
  await Bun.write(new URL(`../generated/${name}`, import.meta.url), content);
  console.log(`wrote generated/${name}`);
}
