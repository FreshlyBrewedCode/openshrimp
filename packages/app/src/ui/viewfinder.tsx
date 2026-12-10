import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  cameraPermission,
  openCamera,
  scan,
  stateOfError,
  type CameraState,
} from "../qr/camera.ts";

/**
 * The camera's view for a scan (a shrimp's pairing code, or the hub's enrolment code): explained
 * before the browser asks, started at once when the camera is allowed already; a camera that is
 * denied, missing or not offered on this address says so and the screen's strip offers typing.
 * `found` gets every code read and returns true when it takes it (the scan stops).
 */
export function Viewfinder({
  explain,
  found,
  busy,
  onState,
}: {
  /** Why the camera, before the browser asks. */
  explain: string;
  found: (text: string) => boolean;
  /** Drawn over the view while the code is used ("Found it. Pairing…"). */
  busy?: ReactNode;
  onState?: (s: CameraState) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [camera, setCamera] = useState<CameraState>(() =>
    window.isSecureContext ? "explain" : "insecure",
  );
  // The scan loop calls the newest `found` (it closes over the screen's state).
  const take = useRef(found);
  useEffect(() => {
    take.current = found;
  });
  useEffect(() => onState?.(camera), [camera, onState]);

  const start = async () => {
    setCamera("asking");
    try {
      stream.current = await openCamera();
      setCamera("on");
    } catch (e) {
      setCamera((e as { name?: string }).name === "InsecureContext" ? "insecure" : stateOfError(e));
    }
  };

  // A camera already allowed starts without the explanation; a blocked one goes to typing.
  useEffect(() => {
    let live = true;
    if (window.isSecureContext)
      void cameraPermission().then((p) => {
        if (!live) return;
        if (p === "granted") void start();
        if (p === "denied") setCamera("denied");
      });
    return () => {
      live = false;
      stream.current?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react/exhaustive-deps
  }, []);

  useEffect(() => {
    if (camera !== "on" || !video.current || !stream.current) return;
    const v = video.current;
    v.srcObject = stream.current;
    void v.play().catch(() => {});
    return scan(v, (text) => take.current(text));
  }, [camera]);

  const inside: Record<CameraState, ReactNode> = {
    explain: (
      <>
        <p className="t">{explain}</p>
        <div>
          <button type="button" className="key fill on-dark" onClick={start}>
            Use the camera
          </button>
        </div>
      </>
    ),
    asking: <p className="t">Allow the camera when your phone asks.</p>,
    on: null,
    denied: <p className="t">The camera is off for this app. Type the code instead.</p>,
    unavailable: <p className="t">This phone has no camera to use here. Type the code instead.</p>,
    insecure: (
      <p className="t">The camera needs a secure address (https). Type the code instead.</p>
    ),
  };

  return (
    <div className="viewfinder">
      {camera === "on" && <video ref={video} muted playsInline aria-label="The camera's view" />}
      {(inside[camera] || busy) && (
        <div className={`inside${camera === "on" ? " over" : ""}`}>{busy ?? inside[camera]}</div>
      )}
    </div>
  );
}

/** The camera can't be used: the strip's "Type it" becomes the screen's action. */
export const blocked = (s: CameraState) =>
  s === "denied" || s === "unavailable" || s === "insecure";
