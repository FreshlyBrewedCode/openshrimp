import {
  PLAYBACK_VOICES,
  type PlaybackLanguage,
  type PlaybackState,
  type PlaybackVoice,
} from "@openshrimp/protocol";
import { useState } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import { HubError, type PlaybackChoice } from "../hub/types.ts";
import { Pane, Screen, Seg, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

// When text is enlarged, give the switch its own line before a label breaks.
const row = { flexWrap: "wrap", rowGap: 10, paddingBlock: 16 } as const;
const label = { flexBasis: "8rem" };
const LANGUAGES: Record<PlaybackLanguage, string> = { de: "German", en: "English" };
const VOICES: Record<PlaybackVoice, string> = {
  thorsten: "Thorsten",
  kerstin: "Kerstin",
  ljspeech: "LJ Speech",
  norman: "Norman",
};

/** The line under "Spoken replies" in Settings: the voice, or that it is missing. */
export const playbackDetail = (p: PlaybackState) =>
  `${LANGUAGES[p.language]}, ${VOICES[p.voice]}${p.ready ? "" : " · not installed"}`;

/**
 * Spoken replies (an experiment; Settings › Spoken replies): off by default, a language and one
 * of its two voices. Each choice applies at once; what shows is always the hub's own state, so
 * a refused change leaves the old choice standing.
 */
export function PlaybackPage() {
  const hub = useHub();
  const say = useSay();
  const info = useLive(hub.hub);
  const p = useLive(hub.settings).playback;
  const [busy, setBusy] = useState<"enabled" | "language" | "voice" | null>(null);
  if (!p) return <Screen kind="settings" name="Settings" title="Not here" strip={<Strip />} />;
  const set = async (what: NonNullable<typeof busy>, patch: Partial<PlaybackChoice>) => {
    if (busy) return;
    setBusy(what);
    try {
      await hub.setPlayback({
        enabled: p.enabled,
        language: p.language,
        voice: p.voice,
        ...patch,
      });
    } catch (e) {
      say(e instanceof HubError ? e.fix : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const [first, second] = PLAYBACK_VOICES[p.language];
  return (
    <Screen
      kind="settings"
      name="Settings"
      title="Spoken replies"
      sub="Hear the reply when you ask by voice."
      strip={<Strip />}
    >
      <Pane alt minHeight={108} style={row}>
        <div className="col" style={label}>
          <div className="n">Speak replies</div>
          <div className="d" style={{ marginTop: 4 }}>
            {busy === "enabled" ? "Saving…" : "Anyone nearby can hear your shrimp’s replies."}
          </div>
        </div>
        <Seg
          label="Speak replies"
          value={p.enabled ? "on" : "off"}
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          disabled={busy !== null}
          onChange={(v) => void set("enabled", { enabled: v === "on" })}
        />
      </Pane>
      <Pane minHeight={96} style={row}>
        <div className="col" style={label}>
          <div className="n">Language</div>
          {busy === "language" && <div className="d">Saving…</div>}
        </div>
        <Seg
          label="Language"
          value={p.language}
          options={[
            { value: "de", label: LANGUAGES.de },
            { value: "en", label: LANGUAGES.en },
          ]}
          disabled={busy !== null}
          // A voice speaks one language: the other language starts with its first voice.
          onChange={(language) =>
            void set("language", { language, voice: PLAYBACK_VOICES[language][0] })
          }
        />
      </Pane>
      <Pane alt minHeight={96} style={row}>
        <div className="col" style={label}>
          <div className="n">Voice</div>
          {busy === "voice" && <div className="d">Saving…</div>}
        </div>
        <Seg
          label="Voice"
          value={p.voice}
          options={[
            { value: first, label: VOICES[first] },
            { value: second, label: VOICES[second] },
          ]}
          disabled={busy !== null}
          onChange={(voice) => void set("voice", { voice })}
        />
      </Pane>
      {!p.ready && (
        <div style={{ padding: "18px 0 4px" }}>
          <p className="d ink" style={{ padding: "0 28px 12px" }}>
            {VOICES[p.voice]} is unavailable. To set up speech on {info.name}, install espeak-ng and
            run the command below.
          </p>
          <div className="cmd">
            <code className="t">openshrimp voice playback-setup</code>
          </div>
        </div>
      )}
      <Pane alt={!p.ready} minHeight={110} style={p.ready ? undefined : { marginTop: 18 }}>
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="lab">Where it works</div>
          <div className="d ink" style={{ marginTop: 5 }}>
            {info.name} generates speech locally. Only the ESP32-S3 shrimp you spoke to plays the
            reply. Other models still show it on screen.
          </div>
        </div>
      </Pane>
    </Screen>
  );
}
