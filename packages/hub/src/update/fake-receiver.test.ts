import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  encodeImageChunk,
  toBase64url,
  type FirmwareTrust,
  type UpdateState,
} from "@openshrimp/protocol";
import { FakeReceiver } from "./fake-receiver.ts";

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
});
