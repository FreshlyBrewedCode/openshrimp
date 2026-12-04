import { tokens } from "@openshrimp/schema";
import w500 from "../../fonts/space-grotesk-latin-500-normal.woff2";
import w600 from "../../fonts/space-grotesk-latin-600-normal.woff2";
import w700 from "../../fonts/space-grotesk-latin-700-normal.woff2";

/**
 * Space Grotesk is bundled with the lab (OFL, `fonts/OFL.txt`), so it works offline. Layout
 * measures text, so the faces must be loaded before the first layout: await `loadFonts()`.
 */
export const FONT_FAMILY = tokens.font.family;

const FACES: [string, string][] = [
  ["500", w500],
  ["600", w600],
  ["700", w700],
];

let loading: Promise<void> | undefined;

export function loadFonts(): Promise<void> {
  loading ??= Promise.all(
    FACES.map(async ([weight, url]) => {
      const face = new FontFace(FONT_FAMILY, `url(${url}) format("woff2")`, { weight });
      document.fonts.add(await face.load());
    }),
  ).then(() => undefined);
  return loading;
}
