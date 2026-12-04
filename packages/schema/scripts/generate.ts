// Writes generated/*.schema.json and generated/prompt.md from the Zod schemas and the catalog.
// `bun run generate` in packages/schema; a test fails when the committed files are stale.
import { generatedFiles } from "../src/generated.ts";

for (const [name, content] of Object.entries(generatedFiles())) {
  await Bun.write(new URL(`../generated/${name}`, import.meta.url), content);
  console.log(`wrote generated/${name}`);
}
