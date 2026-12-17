// One disposable hub, a real simulator and a real, enrolled PWA. No bearer links logged.
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  serve,
  FakeBrain,
  TokenStore,
  DeviceStore,
  loadLinkKey,
  pairCommand,
  phoneCommand,
} from "@openshrimp/hub";
import { LivePage } from "../../hub/src/live-page.ts";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const dir = mkdtempSync(join(tmpdir(), "page-"));
const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), "boards-"));
mkdirSync(out, { recursive: true });
for (const name of ["CONFIG", "DATA", "STATE"]) {
  const sub = join(dir, name);
  mkdirSync(sub);
  process.env["OPENSHRIMP_" + name + "_DIR"] = sub;
}
const { OPENSHRIMP_CONFIG_DIR: config, OPENSHRIMP_DATA_DIR: dataDir } = process.env;
const store = new DeviceStore(config);
const port = 7972;
const quiet = () => {};
const hub = serve({
  port,
  devices: store,
  tokens: new TokenStore(config),
  linkKey: loadLinkKey(config),
  dataDir,
  name: "Home hub",
  version: "experiment",
  log: quiet,
  makeBrain: () => new FakeBrain([]),
  appDir: join(import.meta.dir, "../dist"),
  labDir: join(import.meta.dir, "../../lab/dist"),
});
let browser;
try {
  await hub.ready;
  assert.ok(hub.labServed && hub.appServed);
  const live = (hub.hub.page = new LivePage(hub.hub));
  const origin = hub.url;
  const env = { ...process.env };
  delete env.LD_LIBRARY_PATH;
  browser = await chromium.launch({
    executablePath: Bun.which("chromium"),
    env,
    args: ["--disable-background-networking"],
  });
  const sim = await browser.newPage({ viewport: { width: 660, height: 660 } });
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const errors = [];
  for (const tab of [sim, phone]) {
    tab.on("pageerror", (e) => errors.push(e.name));
    tab.setDefaultTimeout(9000);
    await tab.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
  }
  await sim.goto(origin + "/?bare&hub=" + encodeURIComponent(origin) + "#/simulator?source=hub");
  const opts = { port, dataDir, store, pollMs: 120, out: quiet, err: quiet };
  assert.equal(
    await pairCommand({
      ...opts,
      name: "Kitchen",
      ask: async () => {
        const label = await sim.locator('[data-splash="code"]').innerText();
        return label.match(/\d{3}\s?\d{3}/)?.[0].replace(/\s/g, "") ?? null;
      },
    }),
    0,
  );
  console.log("Paired simulator");
  let link;
  const invite = phoneCommand({
    ...opts,
    name: "phone",
    qr: false,
    ask: async () => "phone",
    out: (s) => {
      if (s.includes("#join=")) link = s.trim();
    },
  });
  for (let i = 0; i < 500 && !link; i++) await Bun.sleep(10);
  assert.ok(link && link.startsWith(origin + "/"));
  await phone.goto(link).catch(() => {
    throw Error("Enrolment link did not open");
  });
  assert.equal(await invite, 0);
  await phone.getByText("Sent to you", { exact: true }).click();
  await phone.getByRole("checkbox").first().waitFor();
  console.log("Enrolled phone");
  // Drive the lab's own pointer recogniser, on the full panel, not the debug controls.
  const surface = sim.locator(".touch-surface");
  const check = (name) => phone.getByRole("checkbox", { name });
  const simulatorText = () => sim.locator("body").innerText();
  const tap = async (y) => {
    const b = await surface.boundingBox();
    await sim.mouse.click(b.x + 210, b.y + y);
    await Bun.sleep(1000);
  };
  const tickOnPanel = async (name) => {
    await Bun.sleep(850);
    const rect = await sim.getByText(name, { exact: true }).last().boundingBox();

    await tap(rect.y + rect.height / 2 - (await surface.boundingBox()).y);
  };
  const boardShot = async () => {
    assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    return phone.screenshot();
  };
  const seconds = (text) => {
    const match = text.match(/(\d+):(\d\d)/);
    assert.ok(match);
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const remaining = async () => seconds(await phone.locator("time").innerText());
  const sample = async () => {
    const [a, b] = await Promise.all([remaining(), simulatorText().then(seconds)]);
    assert.ok(Math.abs(a - b) <= 1);
    console.log("Seconds left, phone and simulator", a, b);
    return [a, b];
  };
  await sim.getByText("Mozzarella", { exact: true }).first().waitFor({ timeout: 15000 });
  await Bun.sleep(1250);
  const first = await sample();
  await Bun.sleep(2150);
  const next = await sample();
  assert.ok(next.every((v, i) => v < first[i]));
  await check("Mozzarella").tap();
  await sim.getByText("1 of 3 done", { exact: true }).first().waitFor();
  await Bun.sleep(800);
  assert.match(await simulatorText(), /Tomatoes/);
  const deadline = live.snapshot().parts.find((p) => p.type === "Value").time.$countdown;
  await Bun.sleep(((Date.parse(deadline) - Date.now()) % 1000) + 220);
  const [one, stack] = await Promise.all([boardShot(), surface.screenshot()]);
  await tap(380);
  await tap(340);
  assert.equal(hub.hub.snapshot().scene.layout, "focus");
  await tickOnPanel("Tomatoes");

  await phone.locator("input:checked").nth(1).waitFor();
  assert.ok(await check("Tomatoes").isChecked());
  assert.match(await simulatorText(), /2 of 3 done/);
  const [two, focus] = await Promise.all([boardShot(), surface.screenshot()]);
  assert.equal(live.check(1, "basil", true), false);
  assert.equal(live.fromDevice("ticks1", 2, true), false);
  assert.equal(live.check(3, "unknown", true), false);
  console.log("Phone → simulator, simulator → phone, stale revisions and unknown row passed");
  const theme = async (color, px) => {
    await phone.emulateMedia({ colorScheme: color });
    await phone.evaluate((size) => {
      document.documentElement.style.fontSize = size + "px";
      scrollTo(0, 0);
    }, px);
    await Bun.sleep(150);
  };
  const lower = async () => {
    await phone.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await Bun.sleep(180);
    return boardShot();
  };
  await theme("dark", 16);
  const dark = await boardShot();
  const more = await lower();
  await theme("light", 22);
  const large = await boardShot();
  await phone
    .locator("figure")
    .first()
    .evaluate((f) => scrollBy(0, f.getBoundingClientRect().top - 28));
  const largePlot = await boardShot();
  await phone.setViewportSize({ width: 320, height: 680 });
  await boardShot();
  await phone.setViewportSize({ width: 390, height: 844 });
  await theme("light", 16);
  await phone.context().setOffline(true);
  hub.owner.disconnectAll();
  await phone.getByText(/Last known list/).waitFor();
  assert.equal(await check("Basil").isDisabled(), true);
  const before = await remaining();
  const away = await boardShot();
  await tickOnPanel("Basil");
  assert.match(await simulatorText(), /3 of 3 done/);
  await Bun.sleep(1160);
  assert.ok((await remaining()) < before);
  assert.equal(await check("Basil").isChecked(), false);
  await phone.context().setOffline(false);
  await phone.locator("input:checked").nth(2).waitFor();
  await phone.getByText(/Last known list/).waitFor({ state: "hidden" });
  const back = await boardShot();
  await check("Basil").tap();
  await sim.getByText("2 of 3 done", { exact: true }).first().waitFor();
  live.removeSources();
  assert.equal(live.check(5, "basil", true), false);
  await phone.getByText(/This list is gone/).waitFor();
  assert.equal(await phone.getByRole("checkbox").count(), 0);
  assert.equal(await phone.locator("time").count(), 0);
  assert.equal(hub.hub.snapshot().widgets.length, 0);
  assert.equal(await phone.locator("figure").count(), 2);
  const gone = await boardShot();
  assert.deepEqual(errors, []);
  console.log(
    "Offline clock, disabled input, fresh snapshot, untick, removal and retained report passed",
  );

  const { board } = await import("./live-boards.mjs");
  await board(browser, out, "shared", "A list you can tick in either place", [
    ["On the phone", one, "Tick Mozzarella on the phone. The shrimp shows what to pick up next."],
    [
      "On the shrimp",
      [stack, focus],
      "Open Shopping and tap Tomatoes. The same list changes on the phone.",
    ],
    ["Back on the phone", two, "Two down, one to go. Both clocks count down to the same moment."],
  ]);
  await board(browser, out, "reading", "One page, in the dark and in larger type", [
    ["Dark", dark, "The timer and list use the phone’s two calm tones."],
    ["Farther down", more, "A recipe in Markdown and a trend with the readings beside it."],
    ["Larger text", large, "Text at 138%. Every row grows with it."],
    [
      "Larger charts",
      largePlot,
      "On a narrow measure, each value gets a line and the bars turn sideways.",
    ],
  ]);
  await board(browser, out, "away", "When the phone loses the hub", [
    ["While away", away, "The old list stays to read. The timer knows when it ends."],
    [
      "Back online",
      back,
      "Basil was ticked on the shrimp while the phone was away. It catches up.",
    ],
    [
      "Both sources removed",
      gone,
      "The report stays readable. The live controls leave with their data.",
    ],
  ]);
} finally {
  await browser?.close();
  await hub.stop();
  rmSync(dir, { recursive: true, force: true });
}
