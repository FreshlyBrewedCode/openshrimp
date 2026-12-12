import { readFileSync } from "node:fs";
import { initSync } from "../generated/shrimp_link.js";
import { linkModule, type LinkModule } from "./index.ts";

export * from "./index.ts";

let ready = false;

/** The module in Bun: read from disk and instantiated once (2 ms), synchronously. */
export function linkSync(): LinkModule {
  if (!ready) {
    initSync({
      module: readFileSync(new URL("../generated/shrimp_link_bg.wasm", import.meta.url)),
    });
    ready = true;
  }
  return linkModule();
}
