// Writes the Rust core's fixtures (crates/shrimp-core/tests/fixtures/) from the shared
// scenarios and the lab's layouts. `bun run core:fixtures` at the root; a test fails when the
// committed files are stale.
import { CORE_FIXTURES_DIR, coreFixtures } from "../src/core-fixtures.ts";

const root = new URL("../../../", import.meta.url);
for (const [name, content] of Object.entries(coreFixtures())) {
  await Bun.write(new URL(`${CORE_FIXTURES_DIR}/${name}`, root), content);
  console.log(`wrote ${CORE_FIXTURES_DIR}/${name}`);
}
