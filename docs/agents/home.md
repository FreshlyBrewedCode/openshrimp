# Home: lights for the assistant and saved apps

The built-in Home plugin ([ADR 0020](../adr/0020-home.md)) turns lights the owner selected into
tools of a [connection](hub.md#connections-openshrimp-connection). Code: `packages/hub/src/home/`.
It has no automation rules, scenes or groups. The providers are [Home Assistant](#home-assistant)
and a [Philips Hue bridge](#philips-hue); [another one](#adding-a-provider) plugs in below.

## What a light looks like

One source is one connection (transport `home`) with its own name. Two sources are two
connections. Select a connection by name to search only that source.

| Tool              | Arguments                       | Default | Answer                |
| ----------------- | ------------------------------- | ------- | --------------------- |
| `light_<id>_read` | `{}`                            | runs    | `{ on, brightness? }` |
| `light_<id>_set`  | `{ on, brightness? }`, 1 to 100 | asks    | `{ accepted: true }`  |

- `on` is required and `brightness` goes with `on: true` only. Anything else is refused before
  anyone is asked. `accepted` means that the source took the command; read again for the state.
- `<id>` comes from the source's id and the export's. A new name keeps it. A light shared again,
  or a source removed and added again, gets a new one, so an old grant reaches nothing.
- People and models find a light by its name (`connection_tools {query: "desk"}`). Two lights of
  one name get a short suffix (`Desk #a3f2`).
- The hub asks the source for its lights before every read and set. The CLI asks Hue
  directly. For Home Assistant, `connection tools <name>` shows the last list the hub saw.

The assistant uses `connection_call`, a saved app `tools.mcp.call("hue", "light_…_read", {})`:
the same [grants, approvals, caps and audit lines](apps.md#connections-toolsmcp) as for any
connection.

**Other agents get no light.** A token with the compose grant has no connection tools. It also
can't call, test, change, pause or remove an app that names a light or was approved for one, nor
rewrite its widgets (`AppRuntime.usesHome`). It can still see what such an app shows on the
screen (`list`), and talk to the assistant (`/api/say`), which then follows the settings above: a
set tool the owner allowed to run without asking runs for that sentence too.

## Example for a saved app

Ask the assistant to find the desk lamp with `connection_tools`. Copy the exact connection
and tool names into the app's code as literals. Here the owner named the connection `study`.
A status action can read the power and a reading action can request 30% brightness.

```js
const lamp = await tools.mcp.call("study", "light_0123456789abcdef0123_read", {});
return lamp.data.on ? "On" : "Off";
```

```js
return (
  await tools.mcp.call("study", "light_0123456789abcdef0123_set", {
    on: true,
    brightness: 30,
  })
).data;
```

Supply a read sample in `mcpSamples` for preview. Keep the app, review its access with
`openshrimp app show <id>` and approve it with `openshrimp app approve <id>`. The set
action still asks by default. Switching provider means replacing the two tool references
and approving the new grants. See the [complete test app](../../packages/hub/src/home/home.test.ts).

## CLI

```sh
nix develop -c bun run hub connection list            # sources
nix develop -c bun run hub connection tools hue       # its lights now (Home Assistant: as the hub last saw them)
nix develop -c bun run hub connection allow hue light_…_set   # runs without asking
nix develop -c bun run hub connection remove hue      # its grants end; a Hue bridge's key is deleted too
```

## Home Assistant

Our component ([integrations/home-assistant](../../integrations/home-assistant/README.md)) runs in
Home Assistant and calls the hub. The hub holds no account for that home and can't reach it on its
own. The owner chooses the lights there. The hub's end is `home/home-assistant.ts`.

**Set it up:**

1. `openshrimp connection add study --home-assistant` prints a code, once. Each connection has its
   own code and source. The hub keeps the code's SHA-256 in `home.json`.
2. Copy `custom_components/openshrimp` into Home Assistant's config folder and restart it.
3. There: Settings, Devices & services, Add integration, OpenShrimp. Enter the hub's address and
   the code.
   - Hub on the same machine: `http://127.0.0.1:7970`. Only a literal loopback address may use HTTP.
   - Otherwise: `https://…` of a [reverse proxy](hub.md#behind-a-reverse-proxy---allow-host) in
     front of the hub, its name given with `--allow-host`. It must send `X-Forwarded-Proto: https`
     (`tailscale serve` does) and let a request wait for 30 s. The component follows no redirect.
4. Configure, on the integration: the lights it **may read**, and those it **may also switch and
   dim**. Then `openshrimp connection tools study` lists them.

The example shares two lights for reading. Only the desk lamp can be changed.

![Linking Home Assistant to the hub](images/ha-link.png)
![Desk and Hall shared, with control of Desk only](images/ha-lights.png)

`openshrimp connection remove study` revokes the code at once. Home Assistant then asks for a new
one (Reauthenticate). That is a new source, so saved apps need a new approval.

**How it works:**

- One request of the component always waits at the hub (`POST /api/home-assistant/poll`, up to
  25 s). The hub answers it with an ask: `list`, `read` one light, or `set` one light to `on` and an
  optional `brightness`. The answer comes in a request of its own (`/answer`). Nothing else is sent:
  no states of lights unasked, no entity ids, no service names.
- **Every state is read when asked for.** The hub keeps none. Without a waiting request for 2 s, or
  once its connection closes, a call fails with "Home Assistant is not connected to the hub".
- **No command is queued or repeated.** An ask has to start in Home Assistant within 3 s. The hub
  drops one it can't hand over in that time, and the component refuses one that arrives later. When
  the link breaks after a `set` went out, the answer says that the light may still have changed.
- The first Home Assistant with a code keeps the link while it lives. A second one with the same
  code (a restored backup) gets 409 until then.

**A share** is a record in the integration's options: an opaque export id, the entity registry's id
of the light, and whether it may be set. The component looks all of it up again for each ask.

- A renamed light keeps its share. A light that takes over an old entity id gets nothing.
- Another access (read only, or also set) and a light chosen again get a new export id.
- A light removed from the registry loses its share for good, even though Home Assistant gives it
  its old registry id when it comes back. This needs the integration loaded: a light removed and
  added again while the integration is disabled keeps its share.
- Lights without a registry entry (YAML without `unique_id`) and groups can't be shared.

**Tests:** the hub's end is in `home/home-assistant.test.ts` (part of the gate). The component's
tests run a real Home Assistant core in memory with demo lights against a real hub. They are not
part of the gate, since they need Python 3.14 and Home Assistant. In a network namespace of their
own they reach nothing else:

```sh
uv venv --python 3.14 .local/ha-venv      # once
uv pip install --python .local/ha-venv/bin/python homeassistant==2026.12.3 pytest pytest-asyncio
unshare -Urn sh -c 'ip link set lo up && exec "$@"' sh \
  .local/ha-venv/bin/python -m pytest -c integrations/home-assistant/pytest.ini
```

## Philips Hue

The hub calls the bridge's local V2 API over HTTPS, without a Hue account or the cloud. The adapter
is `home/hue.ts`, the setup `home/hue-cli.ts`. It needs a bridge with the V2 API (the square ones,
up to date).

**Set it up** on the hub's machine:

```sh
openshrimp connection add hue --hue 192.0.2.7        # check who it is, then press its button
openshrimp connection lights hue                     # every light, its id and whether it is shared
openshrimp connection share hue <light id>           # read only
openshrimp connection share hue <light id> --control # also switch and dim
openshrimp connection tools hue                      # the tools of the shared lights
openshrimp connection unshare hue <light id>         # take one back (works while the bridge is off)
openshrimp connection remove hue                     # take all back, delete the key
```

The address is in the Hue app or in the router. The hub does not search for bridges. Give the
bridge a fixed address in the router: at another one it has to be added again.

**Who the bridge is.** No public authority signs a bridge's certificate. `add` shows the bridge's id
and the certificate's SHA-256, checks that the certificate names that id, and asks. The label on
the bridge shows the id's last six characters. After the yes the hub keeps the fingerprint and
compares it on every connection before it sends anything, the pairing included. The id alone could be
copied by something else on the network, so do the first `add` on a network you trust. A bridge
with another certificate (new, reset, or a renewed certificate) gets nothing until it is added
again.

**The key** goes from the bridge into the [secret store](hub.md#secrets-openshrimp-secret) as
`home/<connection>/<source>`. It is never printed and is in no file of the hub's settings. The key
itself could control everything on the bridge; the hub is what limits it to the shared lights.
`remove` deletes the hub's copy. The bridge still knows the key: OpenShrimp can't withdraw it there.

**A share** is an opaque export id, the light's V2 id and whether it may be set, in `home.json`.

- A renamed light keeps its share. Another access, and a light shared again, get a new export id, so
  saved apps need a new approval. The other lights keep theirs.
- A light that is gone from the bridge gives no tools. A lamp the bridge knows under another V2 id is
  another light, even with the same name.

**What it does:**

- Power, and brightness while the light is on. No color, scenes, rooms, zones or groups.
- Hue can report a smart plug as a light. OpenShrimp skips those identified as plugs by their
  light archetype. Check that the selected device is a lamp before granting control.
- Each request has a connection of its own. Redirects are not followed and nothing is sent twice.
- A read asks the bridge now, also whether it reaches the light. Without power there is no state.
- A `set` answers once the bridge accepted it. When the bridge reports a doubt, or the link breaks after
  the command went out, the answer says that the light may still have changed.

**Tests:** `home/hue.test.ts` (part of the gate) makes a bridge of its own on loopback. With
`HUESIM` it also runs the whole path against the `huesim` program of
[hue-sim](https://github.com/cB-Sigma/hue-sim) (v0.3.0), in a network namespace that reaches nothing
else:

```sh
HUESIM=<path to huesim> unshare -Urn sh -c \
  'ip link set lo up && exec bun test packages/hub/src/home/hue.test.ts'
```

## Adding a provider

Implement `HomeAdapter` (`home/plugin.ts`) and register a factory under the provider's name in
the hub's `HomeProviders` (in `server.ts`; tests use `ServeOptions.connections.home`):

```ts
interface HomeAdapter {
  list(signal: AbortSignal): Promise<readonly HomeLight[]>; // { export, name, dimmable, writable }
  read(light: string, signal: AbortSignal): Promise<LightState>; // { on, brightness? }
  set(light: string, to: LightState, signal: AbortSignal): Promise<void>;
  close?(): void | Promise<void>;
}
type HomeAdapterFactory = (ctx: HomeAdapterContext) => HomeAdapter;
```

- **`export`** is an opaque id made with `mintId()` when the owner shares the light (16 to 64
  letters, digits, `-` or `_`). Never the provider's own id, and never reused. Resolve it to the
  provider's stable identity, not to a name or an entity id.
- **`list`** runs before every call: keep it cheap and current. Throw when the source can't be
  reached; don't answer from memory. At most 64 lights.
- **`read`** throws for an unavailable light. **`set`** sends one absolute command and resolves
  when the source accepted it. Honour `signal`, never queue or retry a command, and map
  brightness to 1 to 100.
- **Errors:** throw a `ConnectionProblem(what, fix)` for what the owner can fix: the assistant
  sees its words, so no address or key. Any other error becomes "its source failed", with the
  detail in the hub's log. The list and the read or set together have 10 s.
- **Setup** writes the connection, which a running hub picks up on its next use:

  ```ts
  const conn = homeConnection("hue", {
    settings: {/* checked by the adapter, never a secret */},
    secrets: { key: "home/hue/key" }, // read with ctx.secret("key")
  });
  await updateConnections(configDir, (f) => void (f.connections.hue = conn));
  ```

  It is kept in `home.json` next to `connections.json`, which a hub from before Home could
  otherwise not read ([stored data](releases.md#before-a-release-stored-data)). When only
  `settings` change, keep `source`: it is what the grants are bound to. A changed
  connection closes its adapter; the next use makes a new one.

Tests use an adapter in memory (`home/home.test.ts`), never a real home.
