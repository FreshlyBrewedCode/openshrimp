# Home: devices and sensors for the assistant and saved apps

The built-in Home plugin ([ADR 0020](../adr/0020-home.md)) turns the lights, switches and sensors
the owner selected into tools of a [connection](hub.md#connections-openshrimp-connection). Code:
`packages/hub/src/home/`. It has no automation rules, scenes, groups or general service calls. The
providers are [Home Assistant](#home-assistant) and a [Philips Hue bridge](#philips-hue);
[another one](#adding-a-provider) plugs in below.

## What an entity looks like

One source is one connection (transport `home`) with its own name. Two sources are two
connections. Select a connection by name to search only that source. Each shared entity has one of
four kinds, and a tool per operation:

| Tool                      | Arguments                       | Default | Answer                              |
| ------------------------- | ------------------------------- | ------- | ----------------------------------- |
| `light_<id>_read`         | `{}`                            | runs    | `{ on, brightness? }`               |
| `light_<id>_set`          | `{ on, brightness? }`, 1 to 100 | asks    | `{ accepted: true }`                |
| `switch_<id>_read`        | `{}`                            | runs    | `{ on }`                            |
| `switch_<id>_set`         | `{ on }`                        | asks    | `{ accepted: true }`                |
| `sensor_<id>_read`        | `{}`                            | runs    | `{ value, unit?, deviceClass? }`    |
| `binary_sensor_<id>_read` | `{}`                            | runs    | `{ value, deviceClass?, meaning? }` |

- `on` is required and `brightness` goes with `on: true` only, for a light that can be dimmed.
  Anything else is refused before anyone is asked. `accepted` means that the source took the
  command; read again for the state.
- **A sensor is only read.** There is no tool that sets one, and an adapter can't offer one. A
  sensor's `value` is a finite number, a binary sensor's is true or false. `deviceClass` is what
  it measures, in Home Assistant's words (`temperature`, `door`), and `meaning` what the value
  says (`open`, `no motion`), where the class is known. A sensor without a reading is a problem,
  not a value.
- `<id>` comes from the source's id and the export's. A new name keeps it. An entity shared
  again, or a source removed and added again, gets a new one, so an old grant reaches nothing. The
  kind is in the name too: a grant for a switch never covers a light.
- People and models find an entity by its name, its kind or what it measures
  (`connection_tools {query: "temperature"}`). Two of one name get a short suffix (`Desk #a3f2`).
- The hub asks the source what it shares before every read and set. The CLI asks Hue
  directly. For Home Assistant, `connection tools <name>` shows the last list the hub saw.

When `connection_tools` includes input schemas, each Home result also includes an `entity`
descriptor. Read and set tools for the same entity share an opaque id, kind, display name and
capabilities. Use the returned tool names for calls. The id alone grants no access. For example,
a temperature sensor can appear as follows.

```json
{
  "id": "0123456789abcdef0123",
  "kind": "sensor",
  "name": "Study",
  "capabilities": {
    "value": { "read": true, "write": false, "deviceClass": "temperature", "unit": "°C" }
  }
}
```

The assistant uses `connection_call`, a saved app `tools.mcp.call("hue", "sensor_…_read", {})`:
the same [grants, approvals, caps and audit lines](apps.md#connections-toolsmcp) as for any
connection.

**Other agents get nothing of the home.** A token with the compose grant has no connection tools. It
also can't call, test, change, pause or remove an app that names an entity or was approved for one, nor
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

A sensor reads the same way: `reading.data.value` with its `unit`, or `door.data.meaning`.

Supply a read sample in `mcpSamples` for preview. Keep the app, review its access with
`openshrimp app show <id>` and approve it with `openshrimp app approve <id>`. The set
action still asks by default. Switching provider means replacing the two tool references
and approving the new grants. See the [complete test app](../../packages/hub/src/home/home.test.ts).

## CLI

```sh
nix develop -c bun run hub connection list            # sources
nix develop -c bun run hub connection tools hue       # its tools now (Home Assistant: as the hub last saw them)
nix develop -c bun run hub connection allow hue light_…_set   # runs without asking
nix develop -c bun run hub connection remove hue      # its grants end; a Hue bridge's key is deleted too
```

## Home Assistant

Our component ([integrations/home-assistant](../../integrations/home-assistant/README.md)) runs in
Home Assistant and calls the hub. The hub holds no account for that home and can't reach it on its
own. The owner chooses what to share there. The hub's end is `home/home-assistant.ts`.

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
4. Configure, on the integration: the lights, switches, sensors and binary sensors it **may read**,
   and the lights and switches among them it **may also control**. Then
   `openshrimp connection tools study` lists them.

In this example, the hub can read Desk, Fan, Temperature and Window. It can control Desk and Fan.

![Linking Home Assistant to the hub](images/ha-link.png)
![Four entities shared for reading and two for control](images/ha-lights.png)

`openshrimp connection remove study` revokes the code at once. Home Assistant then asks for a new
one (Reauthenticate). That is a new source, so saved apps need a new approval.

**How it works:**

- One request of the component always waits at the hub (`POST /api/home-assistant/poll`, up to
  25 s). The hub answers it with an ask: `list`, `read` one entity, or `set` one light or switch to
  `on` and, for a light, an optional `brightness`. The answer comes in a request of its own
  (`/answer`). Nothing else is sent: no states unasked, no entity ids, no service names.
- **Every state is read when asked for.** The hub keeps none. Without a waiting request for 2 s, or
  once its connection closes, a call fails with "Home Assistant is not connected to the hub".
- **No command is queued or repeated.** An ask has to start in Home Assistant within 3 s. The hub
  drops one it can't hand over in that time, and the component refuses one that arrives later. When
  the link breaks after a `set` went out, the answer says that it may still have changed.
- **Both ends speak one version** of this (`HA_PROTOCOL`, 2 since switches and sensors). The hub
  refuses another one with 426, and the integration's form and log say to update both.
- The first Home Assistant with a code keeps the link while it lives. A second one with the same
  code (a restored backup) gets 409 until then.

**A share** is a record in the integration's options: an opaque export id, the entity registry's id
of the entity, its kind, and whether it may be set. The component looks all of it up again for each ask.

- A renamed entity keeps its share. One that takes over an old entity id gets nothing.
- Another access (read only, or also set) and an entity chosen again get a new export id.
- An entity removed from the registry loses its share for good, even though Home Assistant gives it
  its old registry id when it comes back. This needs the integration loaded: one removed and added
  again while the integration is disabled keeps its share.
- Entities without a registry entry (YAML without `unique_id`) and groups can't be shared.
- Of the sensors, those of numbers can: with a unit or a state class, or a number as their state.
  Dates, texts and choices can't. While a shared one is unavailable or has no number, its tool stays
  and a read fails.
- The only services ever called are `turn_on` and `turn_off` of `light` and `switch`, on one entity.
- Lights shared before the other kinds existed keep their export ids (minor version 2 of the
  entry), so their approvals and settings stay.

**Tests:** the hub's end is in `home/home-assistant.test.ts` (part of the gate). The component's
tests run a real Home Assistant core in memory with demo devices against a real hub. They are not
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
openshrimp connection entities hue                   # lights, plugs, sensors: ids, and which are shared
openshrimp connection share hue <id>                 # read only
openshrimp connection share hue <id> --control       # also switch a light or plug, dim a light
openshrimp connection tools hue                      # the tools of what is shared
openshrimp connection unshare hue <id>               # take one back (works while the bridge is off)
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
itself could control everything on the bridge; the hub is what limits it to what is shared.
`remove` deletes the hub's copy. The bridge still knows the key: OpenShrimp can't withdraw it there.

`connection lights` is an older name of `connection entities`.

**A share** is an opaque export id, the resource's V2 id, its type and whether it may be set, in
`home.json`.

- A renamed device keeps its share. Another access, and one shared again, get a new export id, so
  saved apps need a new approval. The others keep theirs.
- What is gone from the bridge gives no tools. A lamp the bridge knows under another V2 id is
  another light, even with the same name.
- Lights shared before the other types existed keep their export ids.

**What it does:**

| On the bridge | Shared as       | Reading                              |
| ------------- | --------------- | ------------------------------------ |
| light         | `light`         | power, and brightness while it is on |
| plug          | `switch`        | power                                |
| motion        | `binary_sensor` | `motion`: true while it sees motion  |
| contact       | `binary_sensor` | `opening`: true while open           |
| temperature   | `sensor`        | `temperature` in °C                  |
| light level   | `sensor`        | `illuminance` in lx, converted       |

- No color, scenes, rooms, zones or groups. Sensors are only read (`--control` is refused).
- One motion sensor device has three sensors, each shared on its own.
- The bridge reports a plug as a light. It is a plug by its archetype, which people can change in the
  Hue app. When that turns a shared light into a plug, or back, its tools end until it is shared
  again. Check in `connection entities` that a device is what you think before granting control.
- A sensor that is switched off, or has no valid report, has no reading.
- Each request has a connection of its own. Redirects are not followed and nothing is sent twice.
- A read asks the bridge now, also whether it reaches the device. Without power there is no state.
- A `set` answers once the bridge accepted it. When the bridge reports a doubt, or the link breaks after
  the command went out, the answer says that it may still have changed.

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
  list(signal: AbortSignal): Promise<readonly HomeEntity[]>;
  read(id: string, signal: AbortSignal): Promise<HomeState>; // the shape of its kind
  set(id: string, to: HomeTarget, signal: AbortSignal): Promise<void>; // { on, brightness? }
  close?(): void | Promise<void>;
}
type HomeAdapterFactory = (ctx: HomeAdapterContext) => HomeAdapter;

// Each with { export, name }:
//   { kind: "light", dimmable, writable }         read: { on, brightness? }
//   { kind: "switch", writable }                  read: { on }
//   { kind: "sensor", unit?, deviceClass? }       read: { value: number, unit?, deviceClass? }
//   { kind: "binary_sensor", deviceClass? }       read: { value: boolean, deviceClass? }
```

The shapes are exact. A sensor that says it is writable, or a reading of another kind's shape, fails
the call.

- **`export`** is an opaque id made with `mintId()` when the owner shares the entity (16 to 64
  letters, digits, `-` or `_`). Never the provider's own id, and never reused. Resolve it to the
  provider's stable identity, not to a name or an entity id.
- **`list`** runs before every call: keep it cheap and current. Throw when the source can't be
  reached; don't answer from memory. At most 64 entities.
- **`read`** throws for an unavailable entity, and for a sensor without a reading. Take a value and
  its unit from one state. **`set`** sends one absolute command and resolves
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
