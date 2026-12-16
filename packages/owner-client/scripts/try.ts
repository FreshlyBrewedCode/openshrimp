// By hand (docs/agents/app.md, "Trying the owner role"): enrol a phone with the link or code
// `openshrimp device invite` printed, connect as that phone, print what the hub pushes, then leave.
//   bun packages/owner-client/scripts/try.ts '<link or code>' [origin]
import { linkSync } from "@openshrimp/link/bun";
import { enrolUrl, linkUrl, parseJoin } from "@openshrimp/protocol";
import { enrol, identityOf, newPhoneKey, OwnerLink } from "../src/index.ts";

const input = process.argv[2];
const j = input ? parseJoin(input) : null;
if (!j) {
  console.error("usage: bun packages/owner-client/scripts/try.ts '<link or code>' [origin]");
  process.exit(1);
}
const origin = j.origin ?? process.argv[3];
if (!origin) {
  console.error("a typed code needs the hub's address too: … '<code>' http://127.0.0.1:<port>");
  process.exit(1);
}
const identity = await identityOf(await newPhoneKey());
const { pin, name } = await enrol({
  url: enrolUrl(origin),
  link: linkSync,
  identity,
  secret: j.secret,
  ...(j.hubId ? { hubId: j.hubId } : {}),
  app: "try-script/0",
});
console.log(`enrolled as "${name}" with ${pin.name}`);
const link = new OwnerLink({
  url: linkUrl(origin),
  link: linkSync,
  identity,
  pin,
  app: "try-script/0",
});
link.start();
for (const t of ["hub", "shrimps", "apps", "connections", "asks", "settings"] as const)
  link.topic(t).subscribe(() => console.log(`${t}: ${JSON.stringify(link.topic(t).get())}`));
link.state.subscribe(() => console.log(`link: ${link.state.get().kind}`));
setTimeout(() => {
  link.stop();
  process.exit(0);
}, 3000);
