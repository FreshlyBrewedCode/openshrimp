# Home: lights for the assistant and saved apps

The built-in Home plugin ([ADR 0020](../adr/0020-home.md)) turns lights the owner selected into
tools of a [connection](hub.md#connections-openshrimp-connection). Code: `packages/hub/src/home/`.
It has no automation rules, scenes or groups. No provider ships yet, so a hub can't be set up
with one; the Hue and Home Assistant adapters plug in below.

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
- The hub asks the source for its lights before every read and set. The kept list
  (`connection tools <name>`) only shows what it last saw.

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
nix develop -c bun run hub connection tools hue       # its lights, as the running hub last saw them
nix develop -c bun run hub connection allow hue light_…_set   # runs without asking
nix develop -c bun run hub connection remove hue      # its grants end; secrets stay in the store
```

## Adding a provider

Implement `HomeAdapter` (`home/plugin.ts`) and register a factory under the provider's name in
the hub's `HomeProviders` (`ServeOptions.connections.home`):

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
