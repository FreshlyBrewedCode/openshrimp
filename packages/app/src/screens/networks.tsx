import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import { passwordProblem, ssidProblem, WIFI_MAX, type NetworkAction } from "../hub/networks.ts";
import { HubError } from "../hub/types.ts";
import { useNav } from "../nav/router.tsx";
import type { RemoteStep } from "../nav/routes.ts";
import { useColumn } from "../ui/columns.tsx";
import { Icon, type LineIcon } from "../ui/icons.tsx";
import { Key, Pane, Screen, Seg, Sheet, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

/**
 * A shrimp's networks (#383, ADR 0019; Shrimps › Desk › Networks): the Wi-Fi it has saved, and
 * remote access over Tailscale on a board that can. Saved is not joined: a network may be out of
 * reach, and the one the shrimp is on is never changed from here, so it can't be cut off by a
 * typing mistake. Every change is one request; none goes out again by itself.
 */

/** While signing in is under way the page asks this often (and when you come back to it). */
export const ENROL_POLL_MS = 3000;

/**
 * Saved networks opened from the list, by a word made up in this run: an address keeps the word,
 * so no network's name lands in the browser's history. Opened cold, the word means nothing.
 */
const picks = new Map<string, string>();
export function pickOf(ssid: string): string {
  for (const [k, v] of picks) if (v === ssid) return k;
  const k = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  picks.set(k, ssid);
  return k;
}

const words = (e: unknown) => (e instanceof HubError ? e.fix : "That did not work. Try again.");
/**
 * A change whose answer never came may have been made all the same. The hub says so itself when
 * it lost the shrimp; when the phone lost the hub, it is said here.
 */
const changeWords = (e: unknown) =>
  e instanceof HubError &&
  !e.fix.includes("may have") &&
  (e.code === "timeout" || /link dropped|did not reach/.test(e.fix))
    ? `${e.fix.replace(/ Try again\.$/, "")} The change may have been made: look at the list before you try again.`
    : words(e);

/** The shrimp, its board's last answer, and whether it can be asked now. */
function useNetworks(id: string) {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const s = useLive(hub.shrimps).find((x) => x.id === id);
  const live = useMemo(() => hub.networks(id), [hub, id]);
  const value = useLive(live);
  const [asking, setAsking] = useState(false);
  const [fix, setFix] = useState<string | null>(null);
  const known = hub.can?.("networks") ?? true;
  const ready = info.link.kind === "connected" && known && s?.networks === true;
  // Under a sheet the page rests: the sheet's own request is the only one.
  const front = nav.route.name === "networks";
  const load = useCallback(
    () =>
      hub.changeNetworks(id, { kind: "list" }).then(
        () => setFix(null),
        (e: unknown) => setFix(words(e)),
      ),
    [hub, id],
  );
  const refresh = async () => {
    setAsking(true);
    await load();
    setAsking(false);
  };
  const missing = value === null;
  useEffect(() => {
    if (ready && (front || missing)) void load();
  }, [ready, front, missing, load]);
  // Back from the sign-in page or the camera: what the shrimp says now.
  useEffect(() => {
    if (!ready || !front) return;
    const on = () => document.visibilityState !== "hidden" && void load();
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [ready, front, load]);
  const state = value?.tailnet.state;
  const moving = state === "waiting" || state === "login" || state === "connecting";
  useEffect(() => {
    if (!ready || !front || !moving) return;
    const t = setInterval(
      () => document.visibilityState !== "hidden" && void load(),
      ENROL_POLL_MS,
    );
    return () => clearInterval(t);
  }, [ready, front, moving, load]);
  /** Why nothing can be changed now, when it is the shrimp's or the hub's doing. */
  const away = !s
    ? null
    : !known
      ? `${info.name} can't manage networks yet. Update your hub.`
      : info.link.kind === "connected" && !s.networks
        ? s.online
          ? `${s.name} can't do this with the firmware it runs. Update it, then come back.`
          : `${s.name} is offline. Its networks can be changed once it is back.`
        : null;
  return { hub, info, s, value, ready, away, asking, fix, refresh };
}

function Gone({ title = "Not here", sub }: { title?: string; sub: string }) {
  return <Screen kind="device" name="Shrimps" title={title} sub={sub} strip={<Strip />} />;
}

const NOT_PAIRED = "This shrimp is not paired any more.";

function Line({ alt, icon, children }: { alt?: boolean; icon: LineIcon; children: ReactNode }) {
  return (
    <Pane alt={alt} minHeight={84}>
      <Icon name={icon} size={28} stroke={2.4} />
      <div className="col d ink" style={{ padding: "14px 0" }}>
        {children}
      </div>
    </Pane>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p className="d ink" role="alert" style={{ padding: "16px 28px 0" }}>
      {children}
    </p>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <h2 className="lab" style={{ padding: "0 28px 10px" }}>
      {children}
    </h2>
  );
}

/** The page: Wi-Fi first, then remote access. */
export function NetworksPage({ id }: { id: string }) {
  const nav = useNav();
  const n = useNetworks(id);
  const list = useColumn() === "list";
  const { s, value } = n;
  if (!s) return <Gone sub={NOT_PAIRED} />;
  const full = (value?.wifi.length ?? 0) >= WIFI_MAX;
  return (
    <Screen
      kind="device"
      name={s.name}
      right={value ? `${value.wifi.length} of ${WIFI_MAX} saved` : undefined}
      title="Networks"
      sub={`${s.name} joins a saved network when it finds one. Save the next one before you leave.`}
      strip={
        <Strip>
          {n.ready && !list && (
            <button
              className="key round"
              type="button"
              aria-label="Refresh"
              aria-busy={n.asking}
              onClick={() => void n.refresh()}
            >
              <Icon name="refresh" />
            </button>
          )}
          <Key
            disabled={!n.ready || !value || full}
            onClick={() => nav.push({ name: "network-add", id })}
          >
            Add
          </Key>
        </Strip>
      }
    >
      {n.away && (
        <output className="d ink" style={{ padding: "0 28px 20px" }}>
          {n.away}
        </output>
      )}
      {n.ready && n.fix && (
        <p className="d ink" role="alert" style={{ padding: "0 28px 20px" }}>
          {n.fix}
          {value ? " This is its last answer." : ""}
        </p>
      )}
      {!value && n.ready && !n.fix && (
        <output className="d big" style={{ padding: "0 28px" }}>
          Asking {s.name}…
        </output>
      )}
      {value && (
        <>
          <Label>Wi-Fi</Label>
          {value.wifi.length === 0 && (
            <Pane alt minHeight={84}>
              <div className="col d ink">No network is saved.</div>
            </Pane>
          )}
          {value.wifi.map((w, i) => {
            const detail = w.current
              ? n.ready
                ? "Connected now"
                : "Connected when last seen"
              : w.secured
                ? "Saved"
                : "Saved, no password";
            const body = (
              <>
                <Icon name={w.secured ? "lock" : "wifi"} size={28} stroke={2.4} />
                <div className="col" style={{ padding: "14px 0" }}>
                  <div className="n">
                    <bdi className="ssid">{w.ssid}</bdi>
                  </div>
                  <div className={`d${w.current ? " ink" : ""}`}>{detail}</div>
                </div>
                {w.current ? (
                  <span className="disc fill" aria-hidden="true">
                    <Icon name="check" size={22} stroke={3} />
                  </span>
                ) : (
                  n.ready && <Icon name="chev" />
                )}
              </>
            );
            return w.current || !n.ready ? (
              <Pane key={w.ssid} alt={i % 2 === 0} minHeight={88}>
                {body}
              </Pane>
            ) : (
              <Pane
                key={w.ssid}
                alt={i % 2 === 0}
                minHeight={88}
                label={`${w.ssid}: ${detail}. Change or forget`}
                onClick={() => nav.push({ name: "network", id, pick: pickOf(w.ssid) })}
              >
                {body}
              </Pane>
            );
          })}
          <p className="d" style={{ padding: "14px 28px 28px" }}>
            {full ? `All ${WIFI_MAX} places are taken. Forget a network to add another. ` : ""}
            The network it is on can only be changed over USB, on your hub's computer, so a typing
            mistake never cuts it off.
          </p>
          <Remote id={id} n={n} />
        </>
      )}
    </Screen>
  );
}

/** Remote access: the switch, and where it stands. Orange only while the shrimp's code waits. */
function Remote({ id, n }: { id: string; n: ReturnType<typeof useNetworks> }) {
  const nav = useNav();
  const s = n.s!;
  const { tailnet: t, remoteAvailable } = n.value!;
  const label = <Label>Remote access</Label>;
  if (!t.supported)
    return (
      <>
        {label}
        <Pane alt minHeight={84}>
          <div className="col d ink" style={{ padding: "14px 0" }}>
            This board can't use Tailscale. On another network it works only where it can reach{" "}
            {n.info.name} directly.
          </div>
        </Pane>
      </>
    );
  const login = t.enabled && t.state === "login" && n.ready;
  const [title, detail] = remoteWords(s.name, n.info.name, t);
  return (
    <>
      {label}
      <Pane alt={!login} need={login} minHeight={96}>
        <output className="col" style={{ padding: "16px 0" }} aria-live="polite">
          <span className="n" style={{ display: "block" }}>
            {title}
          </span>
          <span className="d" style={{ display: "block", marginTop: 2 }}>
            {!t.enabled && !remoteAvailable ? notReady(n.info.name) : detail}
          </span>
        </output>
        <Seg
          label="Remote access"
          value={t.enabled ? "on" : "off"}
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          disabled={!n.ready || (!t.enabled && !remoteAvailable)}
          onChange={(v) => nav.push({ name: "remote", id, step: v })}
        />
      </Pane>
      {t.enabled && !remoteAvailable && (
        <p className="d ink" style={{ padding: "14px 28px" }}>
          {n.info.name} isn't taking remote connections now. Until it does, {s.name} works only on
          your hub's network.
        </p>
      )}
      <Pane
        minHeight={84}
        label={`Remove ${s.name}'s Tailscale sign-in`}
        {...(n.ready
          ? { onClick: () => nav.push({ name: "remote", id, step: "remove" as const }) }
          : {})}
      >
        <div className="col" style={{ padding: "14px 0" }}>
          <div className="t">Remove its sign-in</div>
          <div className="d">Off alone keeps the Tailscale key on {s.name}.</div>
        </div>
        {n.ready && <Icon name="chev" />}
      </Pane>
    </>
  );
}

const notReady = (hub: string) =>
  `${hub} isn't ready for this. On its computer, start it with --tailnet and check that Tailscale is running.`;

function remoteWords(
  name: string,
  hub: string,
  t: { enabled: boolean; state: string; route: string },
): [string, string] {
  if (!t.enabled) return ["Off", `Reach ${hub} from other networks, over Tailscale.`];
  switch (t.state) {
    case "login":
      return [
        `Scan the code on ${name}`,
        "Point your phone's camera at its screen and sign in to Tailscale. The code shows only there.",
      ];
    case "connecting":
      return ["Connecting…", "Signed in. Joining your tailnet."];
    case "connected":
      return t.route === "tailnet"
        ? ["In use", `${name} reaches ${hub} over Tailscale now.`]
        : ["Ready", `${name} is on your hub's network now. Away from it, it uses Tailscale.`];
    case "error":
      return [
        "Not working",
        "Tailscale did not connect. Check this device in your Tailscale admin console, or switch it off and on again.",
      ];
    default:
      return ["Getting ready…", `${name} is starting Tailscale. A code to scan may follow.`];
  }
}

/** One change from a sheet: once at a time, its failure in the sheet, its success on the page. */
function useChange(id: string) {
  const hub = useHub();
  const nav = useNav();
  const say = useSay();
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState<string | null>(null);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => void (open.current = false);
  }, []);
  const change = async (action: NetworkAction, done: string) => {
    if (busy) return;
    setBusy(true);
    setFix(null);
    try {
      await hub.changeNetworks(id, action);
      say(done);
      if (open.current) nav.back();
    } catch (e) {
      if (!open.current) return say(changeWords(e));
      setFix(changeWords(e));
      setBusy(false);
    }
  };
  return { busy, fix, change };
}

/** Nothing suggested, corrected or remembered, as far as the browser goes along. */
const PLAIN = {
  autoComplete: "off",
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
  // Password managers' own marks for "not one of yours".
  "data-1p-ignore": "",
  "data-lpignore": "true",
  "data-bwignore": "",
} as const;

/** The password, or the choice of none: open is never what an empty field means. */
function Secret({
  password,
  open,
  busy,
  onPassword,
  onOpen,
  onEnter,
}: {
  password: string;
  open: boolean;
  busy: boolean;
  onPassword: (v: string) => void;
  onOpen: (v: boolean) => void;
  onEnter: () => void;
}) {
  const [shown, setShown] = useState(false);
  const problem = password ? passwordProblem(password) : null;
  return (
    <>
      <div className="field-row" style={{ marginTop: 18 }}>
        <span className="t">Password</span>
        <Seg
          label="Does this network have a password?"
          value={open ? "none" : "password"}
          options={[
            { value: "password", label: "Has one" },
            { value: "none", label: "Open" },
          ]}
          disabled={busy}
          onChange={(v) => {
            onPassword("");
            setShown(false);
            onOpen(v === "none");
          }}
        />
      </div>
      {open ? (
        <p className="d ink" style={{ padding: "8px 28px 0" }}>
          Anyone nearby can join an open network, and set up another with the same name. What your
          shrimp and hub say to each other stays encrypted.
        </p>
      ) : (
        <>
          <input
            {...PLAIN}
            type={shown ? "text" : "password"}
            className="paste-input"
            aria-label="Password"
            aria-describedby="wifi-password-about"
            aria-invalid={problem !== null}
            value={password}
            disabled={busy}
            enterKeyHint="done"
            onChange={(e) => onPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onEnter()}
          />
          <div className="field-row" style={{ alignItems: "flex-start", marginTop: 8 }}>
            <p className={`d${problem ? " ink" : ""}`} id="wifi-password-about">
              {problem ?? "8 characters or more."}
            </p>
            <button
              type="button"
              className="chip"
              aria-pressed={shown}
              onClick={() => setShown(!shown)}
            >
              Show
            </button>
          </div>
        </>
      )}
      {!open && (
        <p className="d" style={{ padding: "14px 28px 0" }}>
          It goes through your hub to the shrimp, which keeps it unencrypted. The app can't show it
          again and does not keep it.
        </p>
      )}
    </>
  );
}

/** What stands between a sheet and its action, when it isn't the person's typing. */
function Blocked({ n }: { n: ReturnType<typeof useNetworks> }) {
  if (n.away) return <Alert>{n.away}</Alert>;
  return !n.value && n.fix ? <Alert>{n.fix}</Alert> : null;
}

/** Add a network: its name, then its password or that it has none. */
export function AddNetwork({ id }: { id: string }) {
  const n = useNetworks(id);
  const { busy, fix, change } = useChange(id);
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [open, setOpen] = useState(false);
  if (!n.s) return <Gone sub={NOT_PAIRED} />;
  const wifi = n.value?.wifi ?? [];
  const same = wifi.find((w) => w.ssid === ssid);
  const problem = !ssid
    ? null
    : (ssidProblem(ssid) ??
      (same?.current
        ? `${n.s.name} is on this network now. It can only be changed over USB.`
        : !same && wifi.length >= WIFI_MAX
          ? `All ${WIFI_MAX} places are taken. Forget a network first.`
          : null));
  const hint =
    problem ??
    (/^\s|\s$/.test(ssid)
      ? "This name starts or ends with a space. Keep it only if the network's name really does."
      : same
        ? "Already saved. Saving replaces its password."
        : "Exactly as the network is called, capitals too. It need not be in reach.");
  const can =
    n.ready &&
    n.value !== null &&
    !busy &&
    ssid !== "" &&
    !problem &&
    (open || !passwordProblem(password));
  const save = () => {
    if (can)
      void change(
        { kind: "save", ssid, password: open ? "" : password },
        `Saved. ${n.s!.name} joins it when it needs it and finds it.`,
      );
  };
  return (
    <Sheet under={<NetworksPage id={id} />}>
      <Screen
        kind="device"
        name={n.s.name}
        title="Add a network"
        sub={`${n.s.name} stays on the network it is on.`}
        strip={
          <Strip>
            <Key disabled={!can} onClick={save}>
              {busy ? "Saving…" : "Save"}
            </Key>
          </Strip>
        }
      >
        <label className="t" htmlFor="wifi-name" style={{ padding: "0 28px" }}>
          Name
        </label>
        <input
          {...PLAIN}
          type="text"
          id="wifi-name"
          className="paste-input"
          value={ssid}
          disabled={busy}
          aria-describedby="wifi-name-about"
          aria-invalid={problem !== null}
          enterKeyHint="next"
          onChange={(e) => setSsid(e.target.value)}
        />
        <p
          className={`d${problem ? " ink" : ""}`}
          id="wifi-name-about"
          style={{ padding: "8px 28px 0" }}
        >
          {hint}
        </p>
        <Secret
          password={password}
          open={open}
          busy={busy}
          onPassword={setPassword}
          onOpen={setOpen}
          onEnter={save}
        />
        <Blocked n={n} />
        {fix && <Alert>{fix}</Alert>}
      </Screen>
    </Sheet>
  );
}

const NO_PICK = "Choose the network again from the list.";

/** The saved network a sheet is about; null when it is gone, or the sheet was opened cold. */
function usePicked(n: ReturnType<typeof useNetworks>, pick: string) {
  const ssid = picks.get(pick);
  return n.value?.wifi.find((w) => w.ssid === ssid && !w.current) ?? null;
}

function NoPick({ id }: { id: string }) {
  return (
    <Sheet short under={<NetworksPage id={id} />}>
      <Screen
        kind="device"
        name="Networks"
        title="Not here"
        sub={NO_PICK}
        strip={<Strip inline />}
      />
    </Sheet>
  );
}

/** A saved network: a new password for it, or forget it. The old password is never shown. */
export function SavedNetwork({ id, pick }: { id: string; pick: string }) {
  const nav = useNav();
  const n = useNetworks(id);
  const { busy, fix, change } = useChange(id);
  const w = usePicked(n, pick);
  const [password, setPassword] = useState("");
  const [open, setOpen] = useState<boolean | null>(null);
  if (!n.s) return <Gone sub={NOT_PAIRED} />;
  if (!w) return <NoPick id={id} />;
  const none = open ?? !w.secured;
  // An open network left open is no change.
  const can = n.ready && !busy && (none ? w.secured : !passwordProblem(password));
  const save = () => {
    if (can)
      void change(
        { kind: "save", ssid: w.ssid, password: none ? "" : password },
        "Saved. The network it is on stays the same.",
      );
  };
  return (
    <Sheet under={<NetworksPage id={id} />}>
      <Screen
        kind="device"
        name={n.s.name}
        right="Saved"
        title={<bdi className="ssid">{w.ssid}</bdi>}
        sub={
          w.secured
            ? "Type its new password if it changed. The saved one is never shown."
            : "Saved as an open network. If it has a password now, type it here."
        }
        strip={
          <Strip>
            <Key
              variant="line"
              disabled={!n.ready || busy}
              onClick={() => nav.replace({ name: "network-forget", id, pick })}
            >
              Forget
            </Key>
            <Key disabled={!can} onClick={save}>
              {busy ? "Saving…" : "Save"}
            </Key>
          </Strip>
        }
      >
        <Secret
          password={password}
          open={none}
          busy={busy}
          onPassword={setPassword}
          onOpen={setOpen}
          onEnter={save}
        />
        <Blocked n={n} />
        {fix && <Alert>{fix}</Alert>}
      </Screen>
    </Sheet>
  );
}

/** Forget a saved network: what happens, then the button. */
export function ForgetNetwork({ id, pick }: { id: string; pick: string }) {
  const n = useNetworks(id);
  const { busy, fix, change } = useChange(id);
  const w = usePicked(n, pick);
  if (!n.s) return <Gone sub={NOT_PAIRED} />;
  if (!w) return <NoPick id={id} />;
  return (
    <Sheet short under={<NetworksPage id={id} />}>
      <Screen
        kind="device"
        name={n.s.name}
        title={
          <>
            Forget <bdi className="ssid">{w.ssid}</bdi>?
          </>
        }
        sub={`${n.s.name} no longer joins it. To use it again you ${w.secured ? "need its password" : "add it again"}. The network it is on stays the same.`}
        strip={
          <Strip inline>
            <Key
              disabled={!n.ready || busy}
              onClick={() => void change({ kind: "forget", ssid: w.ssid }, "Forgotten.")}
            >
              {busy ? "Forgetting…" : "Forget"}
            </Key>
          </Strip>
        }
      >
        <Blocked n={n} />
        {fix && <Alert>{fix}</Alert>}
      </Screen>
    </Sheet>
  );
}

/** Remote access on, off, or its key gone: each says what it means before it happens. */
export function RemoteSheet({ id, step }: { id: string; step: RemoteStep }) {
  const n = useNetworks(id);
  const { busy, fix, change } = useChange(id);
  if (!n.s) return <Gone sub={NOT_PAIRED} />;
  const { name } = n.s;
  const hub = n.info.name;
  const t = n.value?.tailnet;
  const on = step === "on";
  const allowed = n.ready && t?.supported === true && (!on || n.value!.remoteAvailable);
  const cutsOff = t?.enabled && t.route === "tailnet";
  const act = () => {
    if (on) return change({ kind: "enable" }, `Turning on. Watch ${name}'s screen.`);
    if (step === "off") return change({ kind: "disable" }, "Remote access is off.");
    return change(
      { kind: "logout" },
      `Removed from ${name}. Remove it in the Tailscale admin console too.`,
    );
  };
  const title = on
    ? "Turn on remote access?"
    : step === "off"
      ? "Turn off remote access?"
      : "Remove its Tailscale sign-in?";
  const [key, doing] = on
    ? ["Turn on", "Turning on…"]
    : step === "off"
      ? ["Turn off", "Turning off…"]
      : ["Remove", "Removing…"];
  const loss = cutsOff
    ? `${name} is using it right now. It goes offline at once, and this app can't reach it until it is back on your hub's network.`
    : `Away from your hub's network, ${name} can't reach ${hub} any more, and this app can't turn it back on from there.`;
  return (
    <Sheet short={!on} under={<NetworksPage id={id} />}>
      <Screen
        kind="device"
        name={name}
        title={title}
        sub={
          on
            ? `${name} then reaches ${hub} from other networks, over your own Tailscale network. On your hub's network it connects directly.`
            : loss
        }
        strip={
          <Strip inline={!on}>
            <Key disabled={!allowed || busy} onClick={() => void act()}>
              {busy ? doing : key}
            </Key>
          </Strip>
        }
      >
        {on ? (
          <>
            <Line alt icon="eye">
              {name} may show a QR code. Scan it with your phone and sign in to Tailscale. Do this
              while {name} is with you.
            </Line>
            <Line icon="globe">
              It asks to join as <b>tag:shrimp</b>. In your Tailscale access rules, let that tag
              reach only your hub's shrimp port.
            </Line>
            <Line alt icon="lock">
              Its Tailscale key is stored on {name} unencrypted. If you lose it, remove it in the
              Tailscale admin console and forget it here.
            </Line>
          </>
        ) : (
          <p className="d ink" style={{ padding: "0 28px 14px" }}>
            {step === "off"
              ? `${name} keeps its Tailscale key, so turning it on again may need no new sign-in. Saved Wi-Fi stays.`
              : `This turns remote access off and deletes the key from ${name}. It stays in your tailnet's list until you remove it in the Tailscale admin console: do that too.`}
          </p>
        )}
        <Blocked n={n} />
        {on && n.ready && n.value && !n.value.remoteAvailable && <Alert>{notReady(hub)}</Alert>}
        {fix && <Alert>{fix}</Alert>}
      </Screen>
    </Sheet>
  );
}
