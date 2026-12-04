// Prints the system prompt an LLM gets for writing widgets: `bun run prompt`.
import { catalog } from "../src/index.ts";

console.log(catalog.prompt());
