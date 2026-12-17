import { useEffect, useRef, useState } from "react";
import { parseJoin, type JoinInput } from "@openshrimp/protocol";
import type { CameraState } from "../qr/camera.ts";
import type { Marker } from "../phone/store.ts";
import { thisDevice, type Support } from "../phone/support.ts";
import { Key, Screen, Strip } from "../ui/kit.tsx";
import { blocked, Viewfinder } from "../ui/viewfinder.tsx";

/**
 * Adding this phone to the hub (ADR 0014, section 2): the app's first screen while it has no
 * key. On the hub's computer `openshrimp device invite` shows a QR code and, under it, the same secret as
 * a code to type; the app scans the one with its own camera and decoder, or takes the other typed
 * (or a pasted link). A link the app was opened with is used at once, except in an iPhone's
 * Safari tab: there the installed app is a phone of its own, so the screen says so first and adds
 * the tab only when asked.
 *
 * - `new`: never added (or forgotten on purpose).
 * - `lost`: the browser dropped the key (the marker says it was added before); the hub still
 *   lists the old one, so the text names `openshrimp device remove`.
 * - `removed`: the hub said it doesn't know this phone any more.
 */
export type EnrolReason = "new" | "lost" | "removed";

export interface EnrolProps {
  reason: EnrolReason;
  /** The names the app knew before (lost, removed). */
  marker: Marker | null;
  /** The enrolment the app was opened with (`#join=…`), if any. */
  join: JoinInput | null;
  /** An iPhone or iPad, and whether this is the installed app or a Safari tab. */
  ios: boolean;
  installed: boolean;
  /** Add the phone; throws with the sentence to show. */
  add: (join: JoinInput) => Promise<void>;
}

type Step = "scan" | "code" | "adding" | "tab";

export function Enrol({ reason, marker, join, ios, installed, add }: EnrolProps) {
  const iosTab = ios && !installed;
  const [step, setStep] = useState<Step>(() => (join ? (iosTab ? "tab" : "adding") : "scan"));
  const [note, setNote] = useState<string | null>(null);
  const before = useRef<Step>("scan");

  const go = (j: JoinInput, from: Step) => {
    before.current = from;
    setStep("adding");
    setNote(null);
    add(j).catch((e: unknown) => {
      setNote(e instanceof Error ? e.message : String(e));
      setStep(from === "tab" ? "scan" : from);
    });
  };

  // Opened with a link (not in an iPhone's tab): add at once.
  const started = useRef(false);
  useEffect(() => {
    if (join && !iosTab && !started.current) {
      started.current = true;
      go(join, "scan");
    }
    // eslint-disable-next-line react/exhaustive-deps
  }, []);

  if (step === "adding")
    return (
      <Screen
        kind="agent"
        name="OpenShrimp"
        right="Adding…"
        title={`Adding this ${thisDevice()}`}
        sub="Your hub checks the code. This takes a moment."
        strip={false}
      />
    );
  if (step === "tab")
    return (
      <Screen
        kind="agent"
        name="OpenShrimp"
        title="Add it in the app"
        sub="On an iPhone, OpenShrimp on your Home Screen keeps its own key, apart from Safari."
        strip={
          <Strip back={false}>
            <Key variant="line" onClick={() => join && go(join, "tab")}>
              Use this tab
            </Key>
          </Strip>
        }
      >
        <p className="d big" style={{ padding: "0 28px" }}>
          In Safari: Share, then Add to Home Screen. Open OpenShrimp from there and scan the code on
          your computer again.
        </p>
      </Screen>
    );
  if (step === "code")
    return (
      <TypedCode
        note={note}
        onBack={() => {
          setNote(null);
          setStep("scan");
        }}
        onAdd={(j) => go(j, "code")}
      />
    );
  return (
    <ScanJoin
      reason={reason}
      marker={marker}
      iosTab={iosTab}
      note={note}
      setNote={setNote}
      onType={() => {
        setNote(null);
        setStep("code");
      }}
      onFound={(j) => go(j, "scan")}
    />
  );
}

/** The words for each reason the screen is shown. */
export function enrolHead(
  reason: EnrolReason,
  marker: Marker | null,
  device: "phone" | "browser" = thisDevice(),
): { title: string; sub: string } {
  // A browser on a computer opens the link `openshrimp device invite` shows, or types its code.
  const scan =
    device === "phone" ? "scan its code" : "open its link in this browser, or type its code";
  switch (reason) {
    case "new":
      return {
        title: `Add this ${device}`,
        sub:
          device === "phone"
            ? "On your hub's computer, run openshrimp device invite. Scan the code it shows."
            : "On your hub's computer, run openshrimp device invite. Open its link in this browser, or type its code.",
      };
    case "lost":
      return {
        title: `Add this ${device} again`,
        sub: `This ${device} lost its key, so your hub doesn't know it any more. Run openshrimp device invite on your hub's computer and ${scan}.`,
      };
    case "removed":
      return {
        title: `This ${device} was removed`,
        sub: `${marker?.hub ?? "Your hub"} doesn't know it any more. To add it again, run openshrimp device invite on your hub's computer and ${scan}.`,
      };
  }
}

function ScanJoin({
  reason,
  marker,
  iosTab,
  note,
  setNote,
  onType,
  onFound,
}: {
  reason: EnrolReason;
  marker: Marker | null;
  iosTab: boolean;
  note: string | null;
  setNote: (n: string | null) => void;
  onType: () => void;
  onFound: (j: JoinInput) => void;
}) {
  const [camera, setCamera] = useState<CameraState>("explain");
  const head = enrolHead(reason, marker);
  const found = (text: string) => {
    const j = parseJoin(text);
    if (!j) {
      setNote("That isn't your hub's code. Scan the one openshrimp device invite shows.");
      return false;
    }
    onFound(j);
    return true;
  };
  const hint = iosTab
    ? "On an iPhone, do this in the installed app: Share, then Add to Home Screen, and open OpenShrimp from there. A Safari tab is a phone of its own."
    : reason === "lost" && marker
      ? `Your hub still lists the old one: openshrimp device remove ${marker.phone} takes it off.`
      : null;
  return (
    <Screen
      kind="agent"
      name="OpenShrimp"
      right={reason === "new" ? undefined : (marker?.hub ?? undefined)}
      title={head.title}
      sub={head.sub}
      strip={
        <Strip back={false}>
          <Key variant={blocked(camera) ? "fill" : "line"} onClick={onType}>
            Type it
          </Key>
        </Strip>
      }
    >
      <Viewfinder
        explain="The camera reads the code on your computer's screen. Nothing is recorded."
        found={found}
        onState={setCamera}
      />
      <output className="d big" style={{ padding: "26px 28px 0" }}>
        {note ?? hint ?? ""}
      </output>
    </Screen>
  );
}

function TypedCode({
  note,
  onBack,
  onAdd,
}: {
  note: string | null;
  onBack: () => void;
  onAdd: (j: JoinInput) => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const j = parseJoin(text);
  const typed = text.replace(/[\s-]/g, "").length;
  const line =
    note ??
    (j
      ? "That's a whole code."
      : typed >= 26
        ? "That code isn't right. Check it against your computer's screen."
        : "Letters and digits; dashes, spaces and case don't matter.");
  return (
    <Screen
      kind="agent"
      name="OpenShrimp"
      title="Type the code"
      sub="The code under the QR code, in groups of four. A pasted link works too."
      strip={
        <Strip onBack={onBack}>
          <Key disabled={!j} onClick={() => j && onAdd(j)}>
            Add
          </Key>
        </Strip>
      }
    >
      <textarea
        ref={input}
        className="join-input"
        rows={2}
        value={text}
        placeholder="XXXX-XXXX-XXXX-…"
        autoCapitalize="characters"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        aria-label="The code openshrimp device invite shows, or its link"
        aria-describedby="join-note"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (j) onAdd(j);
          }
        }}
      />
      <output id="join-note" className="d" style={{ padding: "16px 28px 0" }}>
        {line}
      </output>
    </Screen>
  );
}

/** The browser can't hold the key: why, plainly, with what helps. */
export function Unsupported({ why }: { why: Extract<Support, { ok: false }>["why"] }) {
  const device = thisDevice();
  const words = {
    insecure: {
      title: "This address isn't secure",
      sub: "OpenShrimp opens only over https://, or on your hub's own computer. Use the address openshrimp device invite gives you.",
    },
    "no-ed25519": {
      title: "This browser is too old",
      sub: `OpenShrimp keeps this ${device}'s key in the browser, where no page can read it. That needs Safari 17 (iOS 17), Chrome 137 or Firefox 130, or newer. Update it, then open OpenShrimp again.`,
    },
    "no-storage": {
      title: "This window keeps nothing",
      sub: `OpenShrimp keeps this ${device}'s key in the browser, and this window keeps no data (a private window?). Open it in a normal one.`,
    },
  }[why];
  return (
    <Screen kind="agent" name="OpenShrimp" title={words.title} sub={words.sub} strip={false} />
  );
}

/** A tab the provider sent back to after a sign-in: the app that asked has the address now. */
export function SignInReturned({ handed }: { handed: boolean }) {
  return (
    <Screen
      kind="plug"
      name="OpenShrimp"
      title={handed ? "Back to the app" : "Signed in elsewhere"}
      sub={
        handed
          ? "OpenShrimp has the sign-in now. You can close this tab."
          : "Copy this page's address and paste it in OpenShrimp's sign-in sheet."
      }
      strip={false}
    />
  );
}
