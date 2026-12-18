import { describe, expect, test } from "bun:test";
import { PHONE_THEMES, phoneTheme } from "./phone.ts";

// WCAG relative luminance and contrast.
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe("the phone's themes", () => {
  test("every role resolves to a colour of the palette", () => {
    for (const name of Object.keys(PHONE_THEMES) as (keyof typeof PHONE_THEMES)[])
      for (const v of Object.values(phoneTheme(name))) expect(v).toMatch(/^#[0-9A-F]{6}$/);
  });

  test("round 13's labels and bars read on the inset", () => {
    for (const name of ["light", "dark"] as const) {
      const t = phoneTheme(name);
      expect(contrast(t.fg, t.inset)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.bar, t.inset)).toBeGreaterThanOrEqual(3);
    }
  });

  test("round 6's colours: warm white light, the device's dark", () => {
    expect(phoneTheme("light")).toMatchObject({ bg: "#F4EFE8", bg2: "#E9E3DA", dim: "#5A5652" });
    expect(phoneTheme("dark")).toMatchObject({ bg: "#000000", bg2: "#1A1816", dim: "#8A8580" });
  });

  test("text reads on both calm tones (4.5 : 1), ink on the filled key too", () => {
    for (const name of ["light", "dark", "need"] as const) {
      const t = phoneTheme(name);
      for (const bg of [t.bg, t.bg2]) {
        expect(contrast(t.fg, bg)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(t.dim, bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(t.onInv, t.inv)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
