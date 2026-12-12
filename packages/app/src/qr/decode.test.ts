import { describe, expect, test } from "bun:test";
import { qrModules } from "@openshrimp/lab/src/sim/splash.ts";
import { pairingAddress, parsePairingAddress } from "./address.ts";
import { decodeQr, type Pixels } from "./decode.ts";

/**
 * The QR codes a shrimp draws (version 6, level M, as `qrModules` makes them for the simulator and
 * the core draws them on the panel), painted as a camera would deliver them: pixels, with a quiet
 * zone, at a scale, optionally turned, blurred a little, dimmed and with noise.
 */
function paint(
  modules: boolean[][],
  o: { scale?: number; quiet?: number; turn?: boolean; noise?: number; light?: number } = {},
): Pixels {
  const scale = o.scale ?? 4;
  const quiet = o.quiet ?? 4;
  const n = modules.length;
  const size = (n + 2 * quiet) * scale;
  const data = new Uint8ClampedArray(size * size * 4);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [mx, my] = o.turn ? [y, size - 1 - x] : [x, y];
      const r = Math.floor(my / scale) - quiet;
      const c = Math.floor(mx / scale) - quiet;
      const dark = r >= 0 && c >= 0 && r < n && c < n && modules[r]![c]!;
      const v = (dark ? 20 : (o.light ?? 235)) + (o.noise ?? 0) * rnd();
      const i = (y * size + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
  return { data, width: size, height: size };
}

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 29 + 3) & 255);
const SECRET = Uint8Array.from({ length: 16 }, (_, i) => (i * 71) & 255);

describe("the QR decoder reads a shrimp's pairing address", () => {
  test("the vector, drawn as the device draws it", async () => {
    const a =
      "openshrimp:pair?v=1&k=11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo&s=AAECAwQFBgcICQoLDA0ODw";
    const read = await decodeQr(paint(qrModules(a)));
    expect(read).toBe(a);
    expect(parsePairingAddress(read!)).not.toBeNull();
  });

  test("generated addresses, at several scales, turned, dim and noisy", async () => {
    for (let seed = 0; seed < 6; seed++) {
      const k = KEY.map((b) => b ^ (seed * 13));
      const s = SECRET.map((b) => b ^ (seed * 7));
      const a = pairingAddress(k, s);
      const m = qrModules(a);
      for (const o of [
        { scale: 3 },
        { scale: 6, turn: true },
        { scale: 5, noise: 40, light: 170 },
      ]) {
        const read = await decodeQr(paint(m, o));
        expect(read).toBe(a);
        const p = parsePairingAddress(read!)!;
        expect([...p.secret]).toEqual([...s]);
      }
    }
  });

  test("a picture without a code reads nothing; another code is not a shrimp's", async () => {
    expect(await decodeQr(paint([[false]], { scale: 40 }))).toBeNull();
    const other = await decodeQr(paint(qrModules("https://example.com/hello")));
    expect(other).toBe("https://example.com/hello");
    expect(parsePairingAddress(other!)).toBeNull();
  });
});
