import { useState } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import { HubError } from "../hub/types.ts";
import { useNav } from "../nav/router.tsx";
import { Thumb } from "../ui/device.tsx";
import { Icon } from "../ui/icons.tsx";
import { Key, Pane, Screen, Sheet, Strip } from "../ui/kit.tsx";
import { shrimpLabel } from "./home.tsx";

/** The shrimps, in their own order; one that asks is orange, as its screen is. Pair another. */
export function Shrimps() {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const shrimps = useLive(hub.shrimps);
  return (
    <Screen
      kind="device"
      name={info.name}
      right={`${shrimps.length}`}
      title="Shrimps"
      strip={
        <Strip>
          <Key onClick={() => nav.push({ name: "pair", first: false })}>Pair</Key>
        </Strip>
      }
    >
      {shrimps.length === 0 && (
        <div className="d big" style={{ padding: "0 28px" }}>
          No shrimp is paired with {info.name}. Pair one to see what your AI is doing.
        </div>
      )}
      {shrimps.map((s, i) => (
        <Pane
          key={s.id}
          alt={!s.asks && i % 2 === 0}
          need={s.asks}
          minHeight={164}
          to={{ name: "shrimp", id: s.id }}
          label={`${s.name}, ${s.where}${s.battery !== undefined ? `, battery ${s.battery}%` : ""}: ${s.showing}`}
        >
          <Thumb shrimp={s.id} px={116} label={shrimpLabel(s)} />
          <div className="col" style={{ padding: "16px 0" }}>
            <div className="n big">{s.name}</div>
            <div className="d" style={{ marginTop: 2 }}>
              {s.where}
              {s.firmware && /^\d/.test(s.firmware.version) ? ` · ${s.firmware.version}` : ""}
              {s.battery !== undefined ? ` · ${s.battery}%` : ""}
              {s.online ? "" : s.updatesOnly ? " · connected for updates only" : " · offline"}
            </div>
            <div
              className="t"
              style={{ fontSize: "1.0625rem", lineHeight: "1.375rem", marginTop: 8 }}
            >
              {s.showing}
            </div>
          </div>
        </Pane>
      ))}
    </Screen>
  );
}

/** One shrimp: its screen, live, larger; what it is; forget it. */
export function ShrimpPage({ id }: { id: string }) {
  const hub = useHub();
  const nav = useNav();
  const s = useLive(hub.shrimps).find((x) => x.id === id);
  if (!s) return <Gone />;
  // A board or a hub from before #383 can't: nothing is offered then.
  const networks = s.networks && (hub.can?.("networks") ?? true);
  const facts: [string, string][] = [
    ["Where", s.where],
    // One name, one number (round 10): the hash only where builds are told apart.
    ...(s.firmware
      ? ([
          ["Firmware", `${s.firmware.version}${s.firmware.hash ? ` · ${s.firmware.hash}` : ""}`],
        ] as [string, string][])
      : []),
    ...(s.battery !== undefined ? ([["Battery", `${s.battery}%`]] as [string, string][]) : []),
    ["On its screen", s.showing],
  ];
  return (
    <Screen
      kind="device"
      name="Shrimps"
      right={s.online ? "Online" : s.updatesOnly ? "Updates only" : "Offline"}
      title={s.name}
      strip={
        <Strip>
          <Key variant="line" onClick={() => nav.push({ name: "forget", id })}>
            Forget
          </Key>
        </Strip>
      }
    >
      <Pane alt={!s.asks} need={s.asks} style={{ justifyContent: "center", padding: "24px 28px" }}>
        <Thumb shrimp={s.id} px={240} label={shrimpLabel(s)} />
      </Pane>
      {networks && (
        <Pane
          minHeight={92}
          to={{ name: "networks", id }}
          label="Networks: Wi-Fi and remote access"
        >
          <Icon name="wifi" size={32} stroke={2.4} />
          <div className="col" style={{ padding: "14px 0" }}>
            <div className="n">Networks</div>
            <div className="d">Wi-Fi and remote access</div>
          </div>
          <Icon name="chev" />
        </Pane>
      )}
      {facts.map(([label, value], i) => (
        <Pane key={label} alt={i % 2 === (networks ? 0 : 1)} minHeight={78}>
          <div className="col" style={{ padding: "12px 0" }}>
            <div className="lab">{label}</div>
            <div className="t" style={{ marginTop: 4 }}>
              {value}
            </div>
          </div>
        </Pane>
      ))}
    </Screen>
  );
}

/** Forget a shrimp: a short sheet that says what happens, then does it. */
export function Forget({ id }: { id: string }) {
  const hub = useHub();
  const nav = useNav();
  const s = useLive(hub.shrimps).find((x) => x.id === id);
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState<string | null>(null);
  if (!s) return <Gone />;
  const forget = async () => {
    setBusy(true);
    try {
      await hub.forgetShrimp(id);
      nav.reset({ name: "shrimps" });
    } catch (e) {
      setFix(e instanceof HubError ? e.fix : "That did not work. Try again.");
      setBusy(false);
    }
  };
  return (
    <Sheet short under={<ShrimpPage id={id} />}>
      <Screen
        kind="device"
        name={s.name}
        title={`Forget ${s.name}?`}
        sub={`It stops showing what your AI does, and your hub stops trusting it, until you pair it again.`}
        strip={
          <Strip inline>
            <Key onClick={forget} disabled={busy}>
              {busy ? "Forgetting…" : "Forget"}
            </Key>
          </Strip>
        }
      >
        {fix && (
          <p className="d ink" role="alert" style={{ padding: "0 28px 12px" }}>
            {fix}
          </p>
        )}
      </Screen>
    </Sheet>
  );
}

function Gone() {
  return (
    <Screen
      kind="device"
      name="Shrimps"
      title="Not here"
      sub="This shrimp is not paired any more."
      strip={<Strip />}
    />
  );
}
