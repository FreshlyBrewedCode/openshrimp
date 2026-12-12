import { decodeQr, preloadDecoder } from "./decode.ts";

/**
 * The camera for the scan. The screen explains before the browser asks; a camera that is denied,
 * missing, or not allowed on this address (it needs a secure context: https, or localhost in
 * development) leads to the typed code.
 */
export type CameraState =
  /** Not asked yet: the screen says why it wants the camera, then asks. */
  | "explain"
  | "asking"
  | "on"
  | "denied"
  | "unavailable"
  /** Not a secure context: the browser offers no camera at all. */
  | "insecure";

/** What the browser already knows, so a granted camera starts without the explanation. */
export async function cameraPermission(): Promise<"granted" | "denied" | "prompt" | "unknown"> {
  if (typeof window !== "undefined" && !window.isSecureContext) return "denied";
  try {
    const p = await navigator.permissions?.query({ name: "camera" as PermissionName });
    return p?.state ?? "unknown";
  } catch {
    return "unknown";
  }
}

/** The state a failed `getUserMedia` leaves. */
export function stateOfError(e: unknown): CameraState {
  const name = (e as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  return "unavailable";
}

export async function openCamera(): Promise<MediaStream> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
    throw Object.assign(new Error("no camera here"), { name: "InsecureContext" });
  preloadDecoder().catch(() => {});
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
  });
}

/** Reads frames from `video` about eight times a second until `found` returns true. */
export function scan(video: HTMLVideoElement, found: (text: string) => boolean): () => void {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  let stopped = false;
  let busy = false;
  const t = setInterval(async () => {
    if (stopped || busy || !ctx || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    // At most 640 on the long side: enough for a version 6 code that fills part of the view.
    const k = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * k);
    canvas.height = Math.round(video.videoHeight * k);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const text = await decodeQr(img).catch(() => null);
    busy = false;
    if (!stopped && text !== null && found(text)) stop();
  }, 120);
  const stop = () => {
    stopped = true;
    clearInterval(t);
  };
  return stop;
}
