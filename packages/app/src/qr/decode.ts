/**
 * The app's own QR decoder (iOS has none a web page can use): jsQR (Apache-2.0, pinned exactly in
 * package.json), loaded only when the scan screen first decodes, so the shell does not carry it.
 * Everything else talks to `decodeQr`; swapping the library is this file.
 */

/** Pixels as `ImageData` holds them: RGBA, row by row. */
export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

type JsQr = typeof import("jsqr").default;
let decoder: Promise<JsQr> | undefined;

/** Starts loading the decoder (the scan screen calls it while the camera is asked for). */
export function preloadDecoder(): Promise<JsQr> {
  decoder ??= import("jsqr").then((m) => m.default);
  return decoder;
}

/** The text of the QR code in `img`, or null when none is read. */
export async function decodeQr(img: Pixels): Promise<string | null> {
  const jsQR = await preloadDecoder();
  // The shrimp draws dark modules on a light pane; a phone camera sees that the right way round.
  // "attemptBoth" also reads a code drawn light on dark, at about twice the cost per frame.
  const found = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
  return found ? found.data : null;
}
