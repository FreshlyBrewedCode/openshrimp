import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeImageChunk,
  toBase64url,
  type FirmwareTrust,
  type UpdateRequest,
  type UpdateState,
} from "@openshrimp/protocol";
import { FakeReceiver, GO_BACK_MS } from "./fake-receiver.ts";

// The core's recorded exchange (crates/shrimp-core/src/update/exchange.json): the same offers,
// chunks, cancels, dropped link and clock, played against the hub's test double. It must say what
// `shrimp_core::update` said, so the end-to-end tests here run against what the board does.
const script = JSON.parse(
  readFileSync(
    join(import.meta.dir, "../../../../crates/shrimp-core/src/update/exchange.json"),
    "utf8",
  ),
);
const hex = (s: string) => new Uint8Array(Buffer.from(s, "hex"));

describe("the fake receiver and the core", () => {
  test("say the same to every step of the core's recorded exchange", () => {
    const image = hex(script.image);
    const manifest = toBase64url(hex(script.manifest));
    const rx = new FakeReceiver({
      hubKey: hex(script.device.hubKey),
      running: script.device.running,
      floor: script.device.floor,
    });
    let said: UpdateState[] = [];
    rx.connected((m) => m.t === "update-state" && said.push(m));
    for (const step of script.steps) {
      said = [];
      switch (step.do) {
        case "offer":
          rx.offer({ t: "update", id: step.id, manifest, origin: step.origin });
          break;
        case "chunk":
          rx.chunk(encodeImageChunk(step.id, step.at, image.subarray(step.at, step.at + 4096)));
          break;
        case "cancel":
          rx.cancel(step.id);
          break;
        case "link-lost":
          rx.disconnected();
          rx.connected((m) => m.t === "update-state" && said.push(m));
          break;
        case "tick":
          rx.tick(step.ms);
          break;
        default:
          throw new Error(step.do);
      }
      expect({ step, said }).toEqual({ step, said: step.says });
    }
  });

  // The core's recorded trust exchange (crates/shrimp-core/src/update/trust-exchange.json): the
  // hub's offers, the panel's presses, "Forget hub" and a restart. After each step the double must
  // have said, asked and kept what `shrimp_core::update::trust` did.
  test("end every step of the core's recorded trust exchange as the core did", () => {
    const trust = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/trust-exchange.json"),
        "utf8",
      ),
    );
    const rx = new FakeReceiver();
    let said: FirmwareTrust[] = [];
    const listen = () => rx.connected((m) => m.t === "firmware-trust" && said.push(m));
    listen();
    for (const step of trust.steps) {
      said = [];
      switch (step.do) {
        case "offer":
          rx.firmwareKey(step.key, step.via);
          break;
        case "press":
          rx.press(step.yes);
          break;
        case "forget":
          rx.forgetHub();
          break;
        case "restart":
          rx.restart();
          listen();
          break;
        default:
          throw new Error(step.do);
      }
      const now = {
        says: said,
        question: rx.question,
        kept: rx.hubKey ? toBase64url(rx.hubKey) : null,
      };
      expect({ step: step.do, ...now }).toEqual({
        step: step.do,
        says: step.says,
        question: step.question,
        kept: step.kept,
      });
    }
  });
  // The core's recorded lifeline exchange (crates/shrimp-core/src/update/lifeline-exchange.json):
  // the hub's `lifeline`, the panel's inputs on "Your hub is older" and its question (with the
  // guard), the Yes and its `update-request`, the hub's offer of its firmware up to the install,
  // and a Yes the hub turns down in words. After each step the double must show and say what
  // the core did.
  test("end every step of the core's recorded lifeline exchange as the core did", () => {
    const x = JSON.parse(
      readFileSync(
        join(import.meta.dir, "../../../../crates/shrimp-core/src/update/lifeline-exchange.json"),
        "utf8",
      ),
    );
    expect(GO_BACK_MS).toBe(x.goBackMs);
    const image = hex(x.image);
    const manifest = toBase64url(hex(x.manifest));
    const rx = new FakeReceiver({
      board: x.device.board,
      hubKey: hex(x.device.hubKey),
      running: x.device.running,
      runningRelease: x.device.release,
      floor: x.device.floor,
    });
    let said: (UpdateState | UpdateRequest)[] = [];
    rx.connected((m) => m.t !== "firmware-trust" && said.push(m));
    for (const step of x.steps) {
      said = [];
      switch (step.do) {
        case "lifeline":
          rx.lifeline(step.message, x.device.spoken, step.at);
          break;
        case "input":
          rx.olderInput(step, step.at);
          break;
        case "lapse":
          rx.olderLapse(step.at);
          break;
        case "refused":
          rx.updateRefused(step.words, step.at);
          break;
        case "offer":
          rx.offer({ t: "update", id: step.id, manifest, origin: step.origin });
          break;
        case "chunk":
          rx.chunk(encodeImageChunk(step.id, step.at, image.subarray(step.at, step.at + 4096)));
          break;
        default:
          throw new Error(step.do);
      }
      const o = rx.older;
      const screen =
        o === null
          ? null
          : o.page === "older"
            ? {
                page: "older",
                headline: o.headline,
                detail: o.detail,
                word: o.word,
                versions: o.versions,
                back: o.back?.image ?? null,
              }
            : { page: "go-back", question: o.question, back: o.back?.image ?? null };
      expect({ step: step.do, at: step.at, screen, says: said }).toEqual({
        step: step.do,
        at: step.at,
        screen: step.screen,
        says: step.says,
      });
    }
  });
});
