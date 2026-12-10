import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { RISE_MS } from "@openshrimp/lab/src/sim/splash.ts";
import { useHub, useLive, useReducedMotion } from "../hub/react.tsx";
import {
  HubError,
  type HubClient,
  type PairingSession,
  type PairOutcome,
  type PairProof,
} from "../hub/types.ts";
import { useNav } from "../nav/router.tsx";
import { parsePairingAddress } from "../qr/address.ts";
import {
  cameraPermission,
  openCamera,
  scan,
  stateOfError,
  type CameraState,
} from "../qr/camera.ts";
import { Stage } from "../ui/device.tsx";
import { Icon } from "../ui/icons.tsx";
import { Key, Screen, Strip } from "../ui/kit.tsx";

/**
 * Pairing a shrimp: the scan (the app's own QR decoder) or the six digits (the system's number
 * pad, big digits over bars as on the device; it pairs at the sixth), then "Paired" and the
 * hand-over. The shrimp is on the phone only here: the first time on the scan, and at the end of
 * every pairing, where it sinks off the phone and comes up on the device.
 */

/** One pairing window while the phone is on the pairing screens; `App` closes it on leaving. */
export class PairingKeeper {
  private session: Promise<PairingSession> | null = null;
  constructor(private readonly hub: HubClient) {}
  get(): Promise<PairingSession> {
    this.session ??= this.hub.pair();
    // A window that would not open is tried again next time.
    this.session.catch(() => (this.session = null));
    return this.session;
  }
  async submit(proof: PairProof): Promise<PairOutcome> {
    const o = await (await this.get()).submit(proof);
    if (!o.ok && (o.reason === "paused" || o.reason === "no-shrimp")) this.close();
    return o;
  }
  close(): void {
    this.session?.then((s) => s.close()).catch(() => {});
    this.session = null;
  }
}

const KeeperCtx = createContext<PairingKeeper | null>(null);
export const PairingProvider = ({
  keeper,
  children,
}: {
  keeper: PairingKeeper;
  children: ReactNode;
}) => <KeeperCtx.Provider value={keeper}>{children}</KeeperCtx.Provider>;
const useKeeper = () => {
  const k = useContext(KeeperCtx);
  if (!k) throw new Error("useKeeper outside <PairingProvider>");
  return k;
};

/** What the screen says after an outcome that did not pair. */
export function outcomeWords(o: PairOutcome): string {
  if (o.ok) return "Paired.";
  switch (o.reason) {
    case "wrong-code":
      return o.triesLeft === 1
        ? "Wrong code. Your shrimp shows a new one: type that. One try left."
        : "Wrong code. Your shrimp shows a new one: type that.";
    case "paused":
      return "Too many wrong codes, so your shrimp paused pairing. Wait a minute, then start again on the shrimp.";
    case "no-shrimp":
      return "No shrimp is waiting to pair. Put yours in pairing mode, then try again.";
  }
}

const failed = (e: unknown) =>
  e instanceof HubError ? e.fix : "That did not reach your hub. Try again.";

// ---- the scan -----------------------------------------------------------------------------------

export function Scan({ first }: { first: boolean }) {
  const nav = useNav();
  const keeper = useKeeper();
  const video = useRef<HTMLVideoElement>(null);
  const [camera, setCamera] = useState<CameraState>(() =>
    window.isSecureContext ? "explain" : "insecure",
  );
  const [note, setNote] = useState<string | null>(null);
  const [pairing, setPairing] = useState(false);
  const stream = useRef<MediaStream | null>(null);

  // Open the window as the screen opens: the shrimp starts showing its code.
  useEffect(() => {
    keeper.get().catch((e: unknown) => setNote(failed(e)));
  }, [keeper]);

  const start = async () => {
    setCamera("asking");
    try {
      stream.current = await openCamera();
      setCamera("on");
    } catch (e) {
      setCamera((e as { name?: string }).name === "InsecureContext" ? "insecure" : stateOfError(e));
    }
  };

  // A camera already allowed starts without the explanation; a blocked one goes to the code.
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
    return scan(v, (text) => {
      const address = parsePairingAddress(text);
      if (!address) {
        setNote("That is not a shrimp's code. Point the camera at the code on your shrimp.");
        return false;
      }
      setPairing(true);
      setNote(null);
      keeper
        .submit({ kind: "qr", address })
        .then((o) => {
          if (o.ok) nav.replace({ name: "paired", id: o.shrimp.id, first });
          else {
            setPairing(false);
            setNote(outcomeWords(o));
          }
        })
        .catch((e: unknown) => {
          setPairing(false);
          setNote(failed(e));
        });
      return true;
    });
  }, [camera, keeper, nav, first]);

  const blocked = camera === "denied" || camera === "unavailable" || camera === "insecure";
  const inside: Record<CameraState, ReactNode> = {
    explain: (
      <>
        <p className="t">
          The camera reads the code on your shrimp. Nothing is recorded or sent anywhere.
        </p>
        <div>
          <button type="button" className="key fill" style={camLight} onClick={start}>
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
    <Screen
      kind="device"
      name="Pair a shrimp"
      right="1 of 2"
      title="Scan the code"
      strip={
        <Strip>
          <Key
            variant={blocked ? "fill" : "line"}
            onClick={() => nav.replace({ name: "pair-code", first })}
          >
            Type it
          </Key>
        </Strip>
      }
      over={first ? <Stage size={132} rise={0.6} say="Show me the code." small /> : undefined}
    >
      <div className="viewfinder">
        {camera === "on" && <video ref={video} muted playsInline aria-label="The camera's view" />}
        {(inside[camera] || pairing) && (
          <div
            className="inside"
            style={camera === "on" ? { background: "rgb(0 0 0 / 0.55)" } : undefined}
          >
            {pairing ? <p className="t">Found it. Pairing…</p> : inside[camera]}
          </div>
        )}
      </div>
      <output className="d big" style={{ padding: "30px 28px 0" }}>
        {note ?? (first ? "" : "Your shrimp shows it for five minutes.")}
      </output>
    </Screen>
  );
}

// The explanation sits on the black of the viewfinder: the key in warm white.
const camLight = {
  background: "var(--dark-fg)",
  color: "var(--dark-bg)",
  borderColor: "var(--dark-fg)",
  marginTop: 4,
};

// ---- the typed code ------------------------------------------------------------------------------

export function Code({ first }: { first: boolean }) {
  const nav = useNav();
  const keeper = useKeeper();
  const [code, setCode] = useState("");
  const [state, setState] = useState<"typing" | "checking" | "stopped">("typing");
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    keeper.get().catch((e: unknown) => setNote(failed(e)));
    input.current?.focus({ preventScroll: true });
  }, [keeper]);

  const submit = async (c: string) => {
    setState("checking");
    setNote("Checking…");
    try {
      const o = await keeper.submit({ kind: "code", code: c });
      if (o.ok) return nav.replace({ name: "paired", id: o.shrimp.id, first });
      setNote(outcomeWords(o));
      setCode("");
      setState(o.reason === "wrong-code" ? "typing" : "stopped");
      if (o.reason === "wrong-code") input.current?.focus({ preventScroll: true });
    } catch (e) {
      setNote(failed(e));
      setCode("");
      setState("typing");
    }
  };

  const change = (v: string) => {
    const digits = v.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (note && state === "typing") setNote(null);
    if (digits.length === 6) void submit(digits);
  };

  return (
    <Screen
      kind="device"
      name="Pair a shrimp"
      right="1 of 2"
      title="Type the code"
      strip={
        <Strip>
          <Key variant="line" onClick={() => nav.replace({ name: "pair", first })}>
            Scan it
          </Key>
        </Strip>
      }
    >
      <p className="d big" style={{ padding: "0 28px", marginTop: -6 }}>
        Your shrimp shows six digits.
      </p>
      <div className="digits">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div className="digit" key={i} aria-hidden="true">
            <b>{code[i] ?? ""}</b>
            <i
              className={
                i < code.length ? "on" : i === code.length && state === "typing" ? "next" : ""
              }
            />
          </div>
        ))}
        <input
          ref={input}
          className="code-input"
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="one-time-code"
          enterKeyHint="go"
          maxLength={6}
          value={code}
          disabled={state !== "typing"}
          onChange={(e) => change(e.target.value)}
          aria-label="The six digits your shrimp shows"
          aria-describedby="code-note"
        />
      </div>
      <output id="code-note" className="d" style={{ textAlign: "center", margin: "22px 28px 0" }}>
        {note ?? "It pairs at the sixth digit."}
      </output>
    </Screen>
  );
}

// ---- paired, and the hand-over ---------------------------------------------------------------------

/** How long "Paired" stays with the shrimp up (round 6: two seconds, then it goes by itself). */
export const PAIRED_MS = 2000;
/** The beat with no shrimp anywhere: the hub raises it on the device meanwhile. */
export const BEAT_MS = 300;

type Phase = "up" | "sinking" | "beat" | "over";

/**
 * "Paired" as a success screen (no copy of the shrimp's screen, the user's change), the shrimp
 * saying goodbye; then it sinks below the phone's edge in 640 ms (the device's rise), a 300 ms
 * beat with no shrimp, and the phone says to continue on the shrimp. With reduced motion the
 * shrimp goes without moving; the timing stays.
 */
export function Paired({ id, first }: { id: string; first: boolean }) {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<Phase>("up");
  const [fix, setFix] = useState<string | null>(null);
  const handed = useRef(false);

  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (ms: number, f: () => void) => timers.push(setTimeout(f, ms));
    const sink = reduced ? 0 : RISE_MS;
    at(PAIRED_MS, () => {
      setPhase(reduced ? "beat" : "sinking");
      if (!handed.current) {
        handed.current = true;
        hub.handOver(id).catch((e: unknown) => setFix(failed(e)));
      }
    });
    at(PAIRED_MS + sink, () => setPhase("beat"));
    at(PAIRED_MS + sink + BEAT_MS, () => setPhase("over"));
    return () => timers.forEach(clearTimeout);
  }, [hub, id, reduced]);

  if (phase === "over")
    return (
      <Screen
        key="over"
        kind="device"
        name="Pair a shrimp"
        right="2 of 2"
        title="Continue on your shrimp's screen"
        sub={
          fix ??
          `It is paired with ${info.name}. What the two say to each other is encrypted from here on.`
        }
        strip={
          <Strip back={false}>
            <Key onClick={() => nav.reset({ name: "home" })}>Done</Key>
          </Strip>
        }
      />
    );
  return (
    <Screen
      kind="device"
      name="Pair a shrimp"
      right="2 of 2"
      title="Paired"
      sub="Your shrimp and your hub know each other now."
      strip={false}
      over={
        phase === "beat" ? undefined : (
          <Stage
            size={200}
            rise={phase === "up" ? 0.6 : 0}
            say={
              phase === "up" ? (
                <>
                  Found it. See you
                  <br />
                  over there!
                </>
              ) : undefined
            }
          />
        )
      }
    >
      <div style={{ display: "flex", justifyContent: "center", paddingTop: 24 }}>
        <div
          className="disc fill"
          style={{ width: 96, height: 96, borderRadius: 48 }}
          aria-hidden="true"
        >
          <Icon name="check" size={48} stroke={3} />
        </div>
      </div>
      {first && <span className="sr-only">Your first shrimp.</span>}
    </Screen>
  );
}
