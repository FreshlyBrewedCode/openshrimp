import { color } from "./tokens.ts";

/**
 * The phone app's surfaces (design round 6, "A · Ember" refined; `docs/design/README.md#phone`),
 * as colour roles over the palette in `tokens.json`, so the phone and the shrimp share one set of
 * colours. Light and dark follow the phone's setting; `need` is the orange surface of something
 * that waits for you (an ask), the same in both. Orange is never text: a surface with black on
 * it, or a dot.
 */
export const PHONE_ROLES = [
  "bg",
  "bg2",
  "fg",
  "dim",
  "off",
  "inv",
  "onInv",
  "inset",
  "bar",
] as const;
export type PhoneRole = (typeof PHONE_ROLES)[number];
export type PhoneTheme = Record<PhoneRole, string>;

/** Colour token names per role: the calm tones, ink, detail text, the off colour, the filled key. */
export const PHONE_THEMES = {
  light: {
    bg: "warmWhite",
    inset: "pageInset",
    bar: "pageBar",
    bg2: "warmWhite2",
    fg: "black",
    dim: "dimOnWhite",
    off: "offOnWhite",
    inv: "black",
    onInv: "warmWhite",
  },
  dark: {
    bg: "black",
    inset: "pageInsetDark",
    bar: "pageBarDark",
    bg2: "calm2",
    fg: "warmWhite",
    dim: "dim",
    off: "dimOnWhite",
    inv: "warmWhite",
    onInv: "black",
  },
  need: {
    bg: "orange",
    inset: "pageInset",
    bar: "pageBar",
    bg2: "trackOnOrange",
    fg: "black",
    dim: "black",
    off: "trackOnOrange",
    inv: "black",
    onInv: "orange",
  },
} as const satisfies Record<string, Record<PhoneRole, string>>;

export type PhoneThemeName = keyof typeof PHONE_THEMES;

/** A theme's roles resolved to hex. */
export function phoneTheme(name: PhoneThemeName): PhoneTheme {
  const t = PHONE_THEMES[name];
  return Object.fromEntries(PHONE_ROLES.map((r) => [r, color(t[r])])) as PhoneTheme;
}
