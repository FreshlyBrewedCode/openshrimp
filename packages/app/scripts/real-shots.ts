// The phone app on a real hub, end to end, in pictures (390 × 844, light and dark): a hub in this
// process (hub-kit.ts: temp dirs, a scripted brain, a simulator waiting to pair), nix Chromium
// with a fake camera that films the enrolment QR code `openshrimp device invite` drew. Per theme: add the
// phone (the screen, the typed code, the scan), the first run, pair the simulator by its digits,
// home on real data, the reconnecting strip, an ask from the brain answered on the phone, the
// sign-in sheet with the pasted address, a phone removed at the hub. Every console error (a
// refused script, style or connection under the hub's content security policy) is reported.
//
//   OPENSHRIMP_CONFIG_DIR=… OPENSHRIMP_DATA_DIR=… OPENSHRIMP_STATE_DIR=… (throwaway; the kit uses temp dirs)
//   nix develop -c bun run app:build
//   nix develop -c bun packages/app/scripts/real-shots.ts <out dir> [port, default 7977]
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encode } from "uqr";
import { launch, type Cdp } from "./cdp.ts";
import { timerSpec } from "../src/hub/fixtures.ts";
import { startKit, until } from "./hub-kit.ts";

const out = process.argv[2] ?? "";
const port = Number(process.argv[3] ?? 7977);
const CDP = Number(process.env.CDP_PORT ?? 7978);
if (!out) {
  console.error("usage: real-shots.ts <out dir> [hub port]");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
const appDir = join(import.meta.dir, "..", "dist");

/**
 * A camera's view of the computer's screen with the QR code (Y4M, what Chromium's fake camera
 * plays in a loop): first the code half out of view (nothing to read: the "scanning" picture),
 * then all of it.
 */
function cameraFilm(file: string, text: string) {
  const W = 640;
  const H = 480;
  const m = encode(text, { ecc: "L", border: 3 }).data;
  const scale = Math.floor(400 / m.length);
  const size = m.length * scale;
  const frame = (dx: number) => {
    const y = new Uint8Array(W * H).fill(150);
    const x0 = Math.floor((W - size) / 2) + dx;
    const y0 = Math.floor((H - size) / 2);
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++) {
        const x = x0 + c;
        if (x < 0 || x >= W) continue;
        y[(y0 + r) * W + x] = m[Math.floor(r / scale)]![Math.floor(c / scale)] ? 20 : 230;
      }
    const uv = new Uint8Array((W / 2) * (H / 2) * 2).fill(128);
    return [new TextEncoder().encode("FRAME\n"), y, uv];
  };
  const parts: Uint8Array[] = [
    new TextEncoder().encode(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`),
  ];
  // Its left third out of the picture: no finder patterns on that side, nothing to read yet.
  const aside = -Math.round((W - size) / 2 + size * 0.34);
  for (let i = 0; i < 60; i++) parts.push(...frame(aside));
  for (let i = 0; i < 30; i++) parts.push(...frame(0));
  writeFileSync(file, Buffer.concat(parts));
}

const report: string[] = [];
const files: string[] = [];

async function run(theme: "light" | "dark") {
  const kit = await startKit({ port, shrimp: "waiting", appDir });
  const phoneName = theme === "light" ? "pixel" : "pixel-dark";
  const w = await kit.phone({ name: phoneName });
  const film = join(out, `camera-${theme}.y4m`);
  cameraFilm(film, w.link);
  const { cdp, stop } = await launch(CDP, [
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-video-capture=${film}`,
  ]);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: theme }],
    });
    const js = <T>(expr: string) => evaluate<T>(cdp, expr);
    const h1 = () => js<string>(`document.querySelector("dialog h1, h1")?.textContent ?? ""`);
    const waitFor = async (expr: string, ms = 10_000) => {
      const end = Date.now() + ms;
      while (!(await js<boolean>(expr))) {
        if (Date.now() > end) throw new Error(`${theme}: timed out on ${expr} (h1: ${await h1()})`);
        await Bun.sleep(100);
      }
    };
    const shot = async (name: string) => {
      const width = await js<number>("document.documentElement.scrollWidth");
      if (width > 390) report.push(`${name} (${theme}): scrolls sideways, ${width}`);
      const s = await cdp.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const file = join(out, `real-${name}-${theme}.png`);
      writeFileSync(file, Buffer.from(s.data, "base64"));
      files.push(file);
      console.log(`${file}  ${(await h1()).replace(/\s+/g, " ")}`);
    };
    const click = (name: string) =>
      js(
        `(() => { const el = [...document.querySelectorAll("dialog button, dialog a, button, a")].find((e) => (e.getAttribute("aria-label") ?? e.textContent).trim() === ${JSON.stringify(name)} || (e.getAttribute("aria-label") ?? "").startsWith(${JSON.stringify(name)})); if (!el) throw new Error("no " + ${JSON.stringify(name)}); el.click(); })()`,
      );
    const type = (sel: string, value: string) =>
      js(
        `(() => { const i = document.querySelector(${JSON.stringify(sel)}); const p = i instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, "value").set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event("input", { bubbles: true })); })()`,
      );
    const go = (hash: string) => js(`location.hash = ${JSON.stringify(hash)}`);

    // Adding this phone: the screen, the typed code, the scan.
    await cdp.send("Page.navigate", { url: `${kit.origin}/app/?theme=${theme}&inset=54,34#/` });
    await waitFor(`document.querySelector("h1")?.textContent === "Add this phone"`);
    await Bun.sleep(300);
    await shot("enrol");
    // The person allows the camera (the browser's prompt): from now on the scan starts by itself.
    await cdp.send("Browser.grantPermissions", {
      origin: kit.origin,
      permissions: ["videoCapture"],
    });
    await click("Type it");
    await type(".join-input", w.code);
    await Bun.sleep(150);
    await shot("enrol-code");
    await click("Back");
    await waitFor(`!!document.querySelector(".viewfinder video")?.videoWidth`);
    await Bun.sleep(250);
    await shot("enrol-scanning");
    // The film moves the code into view: the app reads it and adds the phone.
    await waitFor(`location.hash.includes("welcome")`, 15_000);
    await Bun.sleep(1200);
    await shot("first-run");

    // Pairing the waiting simulator from the phone, by the six digits it shows.
    await go("#/pair/code?first");
    await until(() => kit.sim?.getState().pairing?.step === "code", 15_000);
    const p = kit.sim!.getState().pairing;
    if (p?.step !== "code") throw new Error("the simulator shows no code");
    await type(".code-input", p.code);
    await waitFor(
      `document.querySelector("h1")?.textContent === "Continue on your shrimp's screen"`,
      15_000,
    );
    await click("Done");
    await waitFor(`document.querySelector("h1")?.textContent === "All calm"`);
    // Something on the shrimp's screen, as an agent would show it: the thumbnail is live.
    kit.serving.hub.show(timerSpec("Pasta", Date.now() + 760_000, "Ends at 18:52"), {
      owner: "token:try",
    });
    await Bun.sleep(1500);
    await shot("home");

    // The link drops and stays down a moment: the strip says so; the screen stays readable.
    await go("#/apps");
    await waitFor(`document.querySelector("h1")?.textContent === "Apps"`);
    const holding = setInterval(() => kit.serving.owner.disconnectAll(), 60);
    await Bun.sleep(700);
    await shot("reconnecting");
    clearInterval(holding);
    await waitFor(`!document.querySelector(".strip .state")`, 15_000);

    // An ask from the brain, answered on the phone.
    await go("#/");
    kit.ask();
    await waitFor(`!!document.querySelector(".pane.need")`);
    await Bun.sleep(300);
    await shot("home-ask");
    await click("Your assistant asks");
    await waitFor(`!!document.querySelector(".screen.need")`);
    await shot("ask");
    await click("Yes");
    await Bun.sleep(350);
    await shot("ask-yes");
    await until(() => kit.brain.approvals.length > 0);

    // Signing in: the provider's page, then the address the browser ended on, pasted.
    await go("#/connections/mail/sign-in");
    await waitFor(`!!document.querySelector("dialog h1")`);
    await click("Sign in");
    await waitFor(`!!document.querySelector("dialog a.key")`);
    await shot("sign-in-paste");
    const url = await js<string>(`document.querySelector("dialog a.key").href`);
    const back = await kit.oauth.authorize(url);
    await type(".paste-input", back);
    await Bun.sleep(150);
    await shot("sign-in-pasted");
    await click("Finish");
    await waitFor(`document.querySelector("h1")?.textContent === "Approvals"`, 15_000);
    await Bun.sleep(300);
    await shot("signed-in");

    // The phone removed at the hub (openshrimp device remove). The camera is put away first, or
    // the film's old code would be read again at once.
    await cdp.send("Browser.resetPermissions");
    kit.store.remove(phoneName);
    await waitFor(`document.querySelector("h1")?.textContent === "This phone was removed"`);
    await Bun.sleep(300);
    await shot("removed");

    if (cdp.errors.length) report.push(`${theme}: ${cdp.errors.splice(0).join(" | ")}`);
  } finally {
    cdp.close();
    stop();
    await kit.stop();
  }
}

async function evaluate<T>(cdp: Cdp, expression: string): Promise<T> {
  const r = await cdp.send<{
    result: { value?: T };
    exceptionDetails?: { exception?: { description?: string } };
  }>("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? expression);
  return r.result.value as T;
}

for (const theme of ["light", "dark"] as const) await run(theme);
console.log(
  report.length
    ? report.join("\n")
    : "no page scrolls sideways, no errors in the console (CSP included)",
);
process.exit(report.length ? 1 : 0);
