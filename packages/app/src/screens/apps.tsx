import { useHub, useLive } from "../hub/react.tsx";
import { HubError } from "../hub/types.ts";
import { KindIcon } from "../ui/icons.tsx";
import { Pane, Screen, Seg, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

/** The apps, a pane each, on or off with the control of the approvals. */
export function Apps() {
  const hub = useHub();
  const info = useLive(hub.hub);
  const apps = useLive(hub.apps);
  const say = useSay();
  const set = (id: string, on: boolean) =>
    hub
      .setAppOn(id, on)
      .catch((e: unknown) => say(e instanceof HubError ? e.fix : "That did not work. Try again."));
  return (
    <Screen kind="app" name={info.name} right={`${apps.length}`} title="Apps" strip={<Strip />}>
      {apps.map((a, i) => (
        <Pane key={a.id} alt={i % 2 === 0} minHeight={128}>
          <KindIcon kind={a.kind} size={40} cut={i % 2 === 0 ? "var(--bg2)" : "var(--bg)"} />
          <div className="col" style={{ padding: "16px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div className="n big" style={{ flex: 1, minWidth: 0 }}>
                {a.name}
              </div>
              <Seg
                label={a.name}
                value={a.on ? "on" : "off"}
                options={[
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => void set(a.id, v === "on")}
              />
            </div>
            <div className="d" style={{ marginTop: 4 }}>
              {a.on ? [a.state, a.next.toLowerCase()].filter(Boolean).join(" · ") : a.next}
            </div>
            <div className="d">{a.by}</div>
          </div>
        </Pane>
      ))}
      <Pane alt={apps.length % 2 === 0} minHeight={104}>
        <div className="col">
          <div className="lab">A new app</div>
          <div className="d ink" style={{ marginTop: 5 }}>
            Say “keep this” to your shrimp and an answer becomes an app.
          </div>
        </div>
      </Pane>
    </Screen>
  );
}
