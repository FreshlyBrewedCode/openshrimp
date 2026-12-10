import { useEffect, useRef, useState } from "react";
import { useHub, useLive } from "../hub/react.tsx";
import {
  HubError,
  type Connection,
  type SignInStart,
  type Tool,
  type ToolMode,
} from "../hub/types.ts";
import { openableSignIn } from "../hub/sign-in.ts";
import { useNav } from "../nav/router.tsx";
import { Icon, KindIcon, type LineIcon } from "../ui/icons.tsx";
import { Chips, Key, Pane, Screen, Seg, Sheet, Strip } from "../ui/kit.tsx";
import { useSay } from "../ui/undo.tsx";

const failed = (e: unknown) =>
  e instanceof HubError ? e.fix : "That did not reach your hub. Try again.";

/** What your shrimp may reach: a pane each, a disc that adds one or says it is connected. */
export function Connections() {
  const hub = useHub();
  const nav = useNav();
  const info = useLive(hub.hub);
  const list = useLive(hub.connections);
  const n = list.filter((c) => c.state === "connected").length;
  return (
    <Screen
      kind="plug"
      name={info.name}
      right={`${n} connected`}
      title="Connections"
      sub="What your shrimp may reach."
      strip={<Strip />}
    >
      {list.map((c, i) => (
        <ConnectionPane
          key={c.id}
          c={c}
          alt={i % 2 === 0}
          onClick={() =>
            nav.push(
              c.state === "connected"
                ? { name: "connection", id: c.id }
                : { name: "sign-in", id: c.id },
            )
          }
        />
      ))}
      <Pane
        alt={list.length % 2 === 0}
        minHeight={78}
        onClick={() => nav.push({ name: "other" })}
        label="Something else: paste an MCP server's address"
      >
        <KindIcon kind="plug" size={34} cut={list.length % 2 === 0 ? "var(--bg2)" : "var(--bg)"} />
        <div className="col" style={{ padding: "12px 0" }}>
          <div className="n">Something else</div>
          <div className="d">Paste an MCP server's address</div>
        </div>
        <Icon name="chev" size={26} />
      </Pane>
    </Screen>
  );
}

function ConnectionPane({ c, alt, onClick }: { c: Connection; alt: boolean; onClick: () => void }) {
  const need = c.state === "signed-out";
  const detail =
    c.state === "connected"
      ? `Connected · ${c.tools.length} tools`
      : need
        ? "Signed out: sign in again"
        : (c.problem ?? c.what);
  return (
    <Pane
      alt={alt && !need}
      need={need}
      minHeight={78}
      onClick={onClick}
      label={`${c.name}: ${detail}`}
    >
      <KindIcon kind={c.kind} size={34} cut={alt && !need ? "var(--bg2)" : "var(--bg)"} />
      <div className="col" style={{ padding: "12px 0" }}>
        <div className="n">{c.name}</div>
        <div className="d">{detail}</div>
      </div>
      {c.state === "connected" ? (
        <div className="disc fill">
          <Icon name="check" size={22} stroke={3} />
        </div>
      ) : need ? (
        <div className="disc fill">
          <Icon name="arrow" size={22} />
        </div>
      ) : (
        <div className="disc">
          <Icon name="plus" size={22} />
        </div>
      )}
    </Pane>
  );
}

/**
 * The login step, as a sheet over the list: three statements (where you sign in, what asks,
 * where the key stays) and one action, which starts the sign-in at the hub. Then the provider's
 * page opens in the browser (a real link the person taps: a page opened after a request's await
 * would be blocked). The provider sends the browser back to the hub's own address, which the
 * phone can't load, so the sheet says so in two lines and takes the address the browser ended on
 * (pasted, sent once, never kept). The hub's word ends it either way, also when the sign-in was
 * finished at the hub's computer. A connection that signs in with a key, not at a provider, is
 * set up at the hub's computer for now: the sheet says how.
 */
export function SignIn({ id }: { id: string }) {
  const hub = useHub();
  const nav = useNav();
  const c = useLive(hub.connections).find((x) => x.id === id);
  const secrets = useLive(hub.settings).secrets;
  const [state, setState] = useState<"ready" | "starting" | "away" | "finishing">("ready");
  const [started, setStarted] = useState<SignInStart | null>(null);
  const [opened, setOpened] = useState(false);
  const [address, setAddress] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const live = useRef(true);
  const current = useRef<SignInStart | null>(null);
  useEffect(
    () => () => {
      live.current = false;
      // Left before the hub said it is done: give the attempt up.
      current.current?.cancel?.();
    },
    [],
  );
  // Signed in another way meanwhile (at the hub's computer): done here too.
  const connected = c?.state === "connected";
  useEffect(() => {
    if (connected && (state === "away" || state === "finishing")) {
      current.current = null;
      nav.replace({ name: "connection", id });
    }
  }, [connected, state, nav, id]);
  if (!c) return <Missing />;
  if (c.auth === "secret" || c.auth === "none") return <AtTheHub c={c} />;
  const again = c.state === "signed-out";
  const done = (r: { ok: true } | { ok: false; fix: string }) => {
    if (!live.current) return;
    if (r.ok) {
      current.current = null;
      nav.replace({ name: "connection", id });
    } else {
      current.current = null;
      setStarted(null);
      setState("ready");
      setNote(r.fix);
    }
  };
  const start = async () => {
    setState("starting");
    setNote(null);
    try {
      const st = await hub.signIn(id);
      if (!live.current) return st.cancel?.();
      // The app opens only a secure address (https, or this computer's own): anything else is
      // given up and done at the hub instead.
      if (!openableSignIn(st.url)) {
        st.cancel?.();
        setState("ready");
        setNote(
          `Your hub gave an address that isn't secure. Sign in at the hub's computer: openshrimp connection login ${id}.`,
        );
        return;
      }
      current.current = st;
      setStarted(st);
      setOpened(false);
      setAddress("");
      setState("away");
      void st.finished.then(done);
    } catch (e) {
      setState("ready");
      setNote(failed(e));
    }
  };
  const finish = async () => {
    const st = current.current;
    if (!st?.finish) return;
    setState("finishing");
    setNote(null);
    try {
      const r = await st.finish(address.trim());
      if (r.ok) return done(r);
      setState("away");
      setNote(r.fix);
    } catch (e) {
      setState("away");
      setNote(failed(e));
    }
  };
  const line = (alt: boolean, icon: LineIcon, text: string) => (
    <Pane alt={alt} minHeight={108}>
      <Icon name={icon} size={32} stroke={2.4} />
      <div className="col t" style={{ padding: "14px 0" }}>
        {text}
      </div>
    </Pane>
  );
  const away = (state === "away" || state === "finishing") && started;
  const site = started?.site || c.signIn.site;
  const action = !away ? (
    <Key onClick={start} disabled={state !== "ready"}>
      {state === "ready" ? (again ? "Sign in again" : "Sign in") : "Starting…"}
    </Key>
  ) : address.trim() ? (
    <Key onClick={finish} disabled={state === "finishing"}>
      {state === "finishing" ? "Finishing…" : "Finish"}
    </Key>
  ) : (
    <a
      className={`key ${opened ? "line" : "fill"}`}
      href={started.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={() => setOpened(true)}
    >
      {opened ? "Open again" : `Open ${site}`}
    </a>
  );
  return (
    <Sheet under={<Connections />}>
      <Screen
        kind={c.kind}
        name={c.name}
        right={again ? "Signed out" : away ? "Signing in" : "2 of 3"}
        title={
          <>
            Sign in
            <br />
            to {c.name}
          </>
        }
        strip={<Strip>{action}</Strip>}
      >
        {away ? (
          <>
            {line(true, "globe", `Sign in on ${site}. Your password never comes here.`)}
            {line(
              false,
              "eye",
              "Your browser then ends on a page that doesn't load. That's expected: copy that page's address.",
            )}
            {started.finish && (
              <label style={{ display: "block", padding: "18px 0 0" }}>
                <span className="lab" style={{ padding: "0 28px" }}>
                  Paste the address from the browser
                </span>
                <input
                  className="paste-input"
                  type="url"
                  inputMode="url"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={address}
                  placeholder={started.redirect ? `${started.redirect}?code=…` : "https://…"}
                  onChange={(e) => setAddress(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && address.trim() && void finish()}
                />
              </label>
            )}
          </>
        ) : (
          <>
            {line(
              true,
              "globe",
              `You sign in on ${c.signIn.site}. Your password never comes here.`,
            )}
            {line(false, "eye", c.signIn.defaults)}
            {line(true, "lock", `The key stays in your hub: ${secrets.store}, ${secrets.bound}.`)}
          </>
        )}
        {note && (
          <output className="d ink" role="alert" style={{ padding: "18px 28px 0" }}>
            {note}
          </output>
        )}
      </Screen>
    </Sheet>
  );
}

/** A connection that signs in with a key: entered at the hub's computer for now. */
function AtTheHub({ c }: { c: Connection }) {
  return (
    <Sheet short under={<Connections />}>
      <Screen
        kind={c.kind}
        name={c.name}
        title={`Set up ${c.name}`}
        sub={
          c.problem
            ? `${c.problem}. Its key is entered on your hub's computer for now:`
            : "Its key is entered on your hub's computer for now:"
        }
        strip={<Strip inline />}
      >
        <div className="cmd">
          <code className="t">openshrimp connection list</code>
        </div>
        <p className="d" style={{ padding: "14px 28px 8px" }}>
          It names the secret {c.name} needs; openshrimp secret set enters it. Then it shows here
          with its tools.
        </p>
      </Screen>
    </Sheet>
  );
}

/** "Something else": a server by its address. Not from the phone yet. */
export function Other() {
  return (
    <Sheet short under={<Connections />}>
      <Screen
        kind="plug"
        name="Connections"
        title="Something else"
        sub="A server by its address (MCP) is added on your hub's computer for now:"
        strip={<Strip inline />}
      >
        <div className="cmd">
          <code className="t">openshrimp connection add</code>
        </div>
        <p className="d" style={{ padding: "14px 28px 8px" }}>
          It then shows here with its tools, ready for approvals.
        </p>
      </Screen>
    </Sheet>
  );
}

type Filter = "all" | ToolMode;

/**
 * Approvals per tool: the tools in the server's order, in two panes that never change (what only
 * reads, what changes things); a Runs | Asks control on every row; chips filter. Tightening and
 * loosening both apply at once (a paired phone is trusted, #104); a loosening offers the undo. A
 * loosening the agent asked for is an ordinary ask: its row is orange where it stands and opens it.
 */
export function Approvals({ id }: { id: string }) {
  const hub = useHub();
  const nav = useNav();
  const say = useSay();
  const c = useLive(hub.connections).find((x) => x.id === id);
  const [filter, setFilter] = useState<Filter>("all");
  // What the person just set, shown at once while the hub confirms it.
  const [pending, setPending] = useState<Record<string, ToolMode>>({});
  if (!c) return <Missing />;
  const modeOf = (t: Tool) => pending[t.id] ?? t.mode;
  const tools = c.tools;
  const asks = tools.filter((t) => modeOf(t) === "asks").length;

  const set = async (t: Tool, mode: ToolMode, undoable = true) => {
    const before = modeOf(t);
    setPending((p) => ({ ...p, [t.id]: mode }));
    try {
      await hub.setApproval(c.id, t.id, mode);
      if (undoable && mode === "runs")
        say(`“${t.title}” runs without asking now.`, () => void set(t, before, false));
    } catch (e) {
      say(failed(e));
    } finally {
      setPending((p) => {
        const { [t.id]: _, ...rest } = p;
        return rest;
      });
    }
  };

  const row = (t: Tool) => (
    <div className="row">
      <div className="t">{t.title}</div>
      <Seg
        label={t.title}
        value={modeOf(t)}
        options={[
          { value: "runs", label: "Runs" },
          { value: "asks", label: "Asks" },
        ]}
        onChange={(m) => void set(t, m)}
      />
    </div>
  );
  const shown = (t: Tool) => filter === "all" || modeOf(t) === filter;
  const block = (alt: boolean, label: string, list: Tool[]) =>
    list.some(shown) && (
      <div
        className={`pane${alt ? " alt" : ""}`}
        style={{ display: "block", padding: "12px 28px 6px" }}
      >
        <h2 className="lab" style={{ marginBottom: 4 }}>
          {label} · {list.length}
        </h2>
        {list.filter(shown).map((t) =>
          t.request ? (
            <div
              key={t.id}
              className="need"
              style={{
                margin: "0 -28px",
                padding: "8px 28px 12px",
                background: "var(--bg)",
                color: "var(--fg)",
              }}
            >
              {row(t)}
              <button
                type="button"
                className="row"
                style={{ width: "100%", textAlign: "left" }}
                onClick={() => nav.push({ name: "ask", id: t.request! })}
              >
                <span className="d" style={{ flex: 1 }}>
                  Your assistant asks to let it run without asking.
                </span>
                <span className="disc fill">
                  <Icon name="arrow" size={22} />
                </span>
              </button>
            </div>
          ) : (
            <div key={t.id}>{row(t)}</div>
          ),
        )}
      </div>
    );
  const out = c.state === "signed-out";
  return (
    <Screen
      kind={c.kind}
      name={c.name}
      right={`${tools.length} tools`}
      title="Approvals"
      sub={out ? "Signed out: it reaches nothing until you sign in again." : undefined}
      strip={
        <Strip>
          {out && <Key onClick={() => nav.push({ name: "sign-in", id: c.id })}>Sign in</Key>}
        </Strip>
      }
    >
      <Chips
        label="Show"
        value={filter}
        onChange={setFilter}
        items={[
          { value: "all", label: `All ${tools.length}` },
          { value: "asks", label: `Asks ${asks}` },
          { value: "runs", label: `Runs ${tools.length - asks}` },
        ]}
      />
      {block(
        true,
        "Only reads",
        tools.filter((t) => !t.changes),
      )}
      {block(
        false,
        "Changes things",
        tools.filter((t) => t.changes),
      )}
      {!tools.some(shown) && (
        <p className="d" style={{ padding: "8px 28px" }}>
          {tools.length ? "None of its tools does that." : "No tools yet."}
        </p>
      )}
    </Screen>
  );
}

function Missing() {
  return (
    <Screen
      kind="plug"
      name="Connections"
      title="Not here"
      sub="Your hub does not know this connection."
      strip={<Strip />}
    />
  );
}
