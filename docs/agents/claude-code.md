# Claude Code on the desk

Your real Claude Code sessions show up on the OpenShrimp screen: one agent widget per session,
working (grey), needs you (orange, peeks in), done (a quiet white "Done"). The plugin in
[`integrations/claude-code/`](../../integrations/claude-code/) reports each session to the hub;
the hub builds the widget (see [the agents API](hub.md#the-agents-api-for-harness-integrations)),
so every harness looks the same. As the **shrimp assistant**, Claude can also compose the screen on
purpose through the hub's MCP tools ([ADR 0006](../adr/0006-assistant-and-agent-roles.md)).

## Two roles

`connect` asks which role Claude Code gets (or take it from `--role`, for scripts):

- **assistant** (the shrimp assistant): the token gets the compose grant and Claude Code gets the
  MCP server in every session: instructions that make it the shrimp assistant, the screen tools
  `show`, `update`, `ask`, `dismiss`, `list`, `guide` (`show` carries a brief of the design
  language; `guide` returns the whole catalog when a model is about to compose), and the apps:
  Reminders' actions (`reminders_add`, …), `app_list` / `app_call` and the tools to build and keep
  apps. All of it comes to about 2,500 tokens per session ([hub.md](hub.md#what-a-session-carries)
  has the table; [apps.md](apps.md#the-mcp-tools) the apps part, about 1,300). "Remind me at 7 to
  take out the trash" is one `reminders_add`. Sessions still report their status.
- **watched**: the hooks only. The token has no grants and no MCP server is added (one left from an
  earlier assistant setup is removed), so nothing lands in Claude's context and no session can
  compose the screen. The usual choice for coding sessions.

Change the role by running `connect` again with the other one. Without `--role` and without a
terminal to ask on, `connect` stops and asks for the flag.

## Set it up (two commands)

```sh
nix develop -c bun run hub connect claude-code   # once: asks the role; token, client file, plugin, (assistant) MCP server
nix develop -c bun run demo                      # builds the lab, starts the hub: open http://127.0.0.1:7970/
```

`demo` builds the design lab and starts the hub, which serves the simulator at its own address
and opens it in **Hub mode**: the simulator connects as a device and shows what your sessions
report ([lab.md](lab.md#hub-mode-the-simulator-as-a-device)). One tab, one URL. To watch it from
your phone or another machine on a private network, see
[hub.md](hub.md#behind-a-reverse-proxy---allow-host) (an explicit opt-in).

Then start `claude` in any project. New sessions only: a session that was already running keeps
the hooks it started with. `/reload-plugins` in a running session picks up the plugin's hooks
(status reports start), but not the MCP server `connect` added at user scope: the `openshrimp`
tools only appear in a new session. `connect` prints what it did, step by step:

1. creates a token named `claude-code` with the role's grants (hashed in `tokens.json`; running
   it again replaces it);
2. writes `~/.config/openshrimp/claude-code.env` (mode 600; `url=` and `token=`), which the hooks
   and the MCP entry read;
3. assistant: adds the hub's MCP server to Claude Code, user scope, as `openshrimp` (via `claude mcp
add-json`). The entry holds no secret: a one-line helper reads the token from the client file.
   Watched: removes that entry if an earlier setup added it;
4. adds this repository as a plugin marketplace and installs the plugin `openshrimp@openshrimp`
   (user scope; from a checkout Claude Code reads the plugin straight from it, so `git pull` updates it).

Options: `--role assistant|watched`, `--port <n>` (the hub's port, default 7970), `--config-dir <dir>`,
`--no-mcp` (leave the MCP entry alone), `--no-plugin` (MCP only). A custom config dir needs `OPENSHRIMP_CONFIG_DIR` set where Claude Code
starts, because the hooks look in the default one otherwise (connect says so). The hub does not
have to be running while you connect; connect asks `/health` on that port and either says the
hub is already running there or how to start it. Without `claude` on PATH, connect still creates the token and
the file and prints the manual commands.

**Upgrading from before roles:** the `claude-code` token an earlier `connect` made has no grants,
so it now counts as watched: the hooks keep working, the MCP tools disappear (an empty tool
list). Run `connect claude-code` again and pick the role.

**Undo everything:** `openshrimp disconnect claude-code` revokes the token, deletes the client file,
removes the MCP entry, uninstalls the plugin and removes the marketplace. Nothing else is left.

For development without installing anything, load the plugin for one run only:

```sh
claude --plugin-dir integrations/claude-code     # hooks only; needs the client file or the env below
```

## What each hook reports

One agent per session id. The label is the project directory name and the git branch
(`openshrimp · main`; in a git worktree the main repository's name; from the directory Claude Code
was started in, so it doesn't jump when Claude `cd`s). The hooks run `hooks/report.sh`; the hub
shows the **state** and a short **detail** with the elapsed time of that step.

| Claude Code event                                                                  | State         | Detail                                                                                                         |
| ---------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------- |
| SessionStart                                                                       | nothing       | not registered: calm until the first prompt (principle 9)                                                      |
| UserPromptSubmit                                                                   | working       | `Thinking`                                                                                                     |
| PreToolUse                                                                         | working       | the tool made human: `Bash · bun test`, `Edit · server.ts`, `WebFetch · docs.example.com`, `openshrimp · show` |
| PreToolUse of AskUserQuestion / ExitPlanMode                                       | **needs you** | `Question` / `Review plan`                                                                                     |
| PermissionRequest (the moment Claude asks for permission)                          | **needs you** | `Allow Bash`                                                                                                   |
| Notification `permission_prompt` (about 6 s later, or a sandboxed network request) | **needs you** | keeps the detail it has                                                                                        |
| Notification `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`   | **needs you** | `Question`, `Input`                                                                                            |
| Notification `idle_prompt` (waiting 60 s after a finished turn)                    | done          | keeps it: a done session does not turn orange again; it also ends a turn that was interrupted (Esc)            |
| PostToolUse, PostToolUseFailure                                                    | working       | `Thinking` (this is how an answered prompt turns grey again)                                                   |
| PostToolUseFailure after an interrupt                                              | done          | `Interrupted`                                                                                                  |
| Stop                                                                               | done          | none: a white "Done", the OS lets it go calm after five minutes                                                |
| StopFailure (an API error ended the turn)                                          | done          | `Error · rate limit`                                                                                           |
| SessionEnd                                                                         | removed       |                                                                                                                |

Subagents report under their session's id (their tool calls show as that session's detail);
SubagentStop and PreCompact are not registered because they would not change what the screen
says. Other notification types (`auth_success`, `quota_auto_resume_*`, …) are ignored.

A session that dies without a SessionEnd (a closed terminal, a crash) is dropped by the hub after
six hours of silence.

## Privacy: what leaves the session

Only to the hub on 127.0.0.1 (the script refuses any other URL, so the token cannot be sent
elsewhere). Per hook one small JSON: the session id, the project directory's **name** and git
**branch**, the state, and the detail above. The detail is deliberately thin:

- **Bash**: the program, plus the subcommand of well-known tools (`git`, `bun`, `npm`, `cargo`,
  `docker`, …): `Bash · git push`, never arguments, paths, URLs, variables or output.
- **Files** (Edit, Write, Read, NotebookEdit): the file _name_, unless it looks secret (`.env`,
  `*secret*`, `*token*`, `id_rsa`, keys, …); never the content or the directory.
- **WebFetch**: the host only. **Search, Grep, Glob**: just the tool name. **Agent**: the subagent type.
- **MCP tools**: `server · tool`.

Never sent: prompts, Claude's answers, file contents, tool results, paths, commands'
arguments, the transcript. The token goes to `curl` on stdin, not on its command line (`ps` can't
see it). The test suite checks these cases.

## How it stays out of the way

The hooks must never slow down or break a session, so `hooks/report.sh` is POSIX `sh` + `curl` +
`awk` (nothing to install: no node, bun or jq). It exits 0 and prints nothing whatever happens
(hub not running, no token, odd input), reads only the first 16 KB of the event, and sends in the
background with a 1 s connect and 2 s total timeout. Only SessionEnd waits (at most 1 s, while
the session closes), so a late "done" can never undo the removal. Measured on a VM (100 runs, a real event): a hook takes about 5 ms wall time, about 2 ms more
than an empty `sh -c true` costs there, whether the hub is running or not, and also with a 300 KB
tool result as input. SessionEnd about 6 ms.

Without a client file the hooks do nothing. `OPENSHRIMP_URL` and `OPENSHRIMP_TOKEN` in the
environment override the file (for tests and odd setups).

## Try it safely (a scratch project)

Never point test sessions at real projects. In a temp dir, with a throw-away config dir and a
free port from `LOCAL.md`:

```sh
cfg=$(mktemp -d); nix develop -c bun run hub token create --name claude-code --config-dir $cfg   # watched; note the token
printf 'url=http://127.0.0.1:7972\ntoken=osh_…\n' > $cfg/claude-code.env
nix develop -c bun run hub serve --port 7972 --config-dir $cfg &
mkdir /tmp/shrimp-scratch && cd /tmp/shrimp-scratch && git init -q -b main && echo hi > a.txt
OPENSHRIMP_CONFIG_DIR=$cfg claude -p "Read a.txt and say ok" --model haiku --no-session-persistence \
  --setting-sources project --plugin-dir <repo>/integrations/claude-code
```

Watch the agent appear in the simulator at `http://127.0.0.1:7972/` (after `bun run lab:build`;
the hub serves it, in Hub mode), or with any WebSocket client on `ws://127.0.0.1:7972/device`. To see a needs-you, run `claude` interactively with
`--permission-mode default` and ask for a Bash command: the orange widget appears the moment the
prompt does. In `-p` mode a permission prompt cannot be answered, but the hook still fires and
the call is denied. The hook script's mapping is unit-tested without Claude Code
(`packages/hub/src/claude-code-hook.test.ts`), `connect` against a stubbed `claude`
(`packages/hub/src/connect.test.ts`).

## Known limits

- Answering a permission prompt from the device is out of scope for now (follow-up).
- A turn the user interrupts with Esc fires no Stop; the session turns to Done at the
  `idle_prompt` notification (60 s) instead, or at once when the interrupt reaches a tool.
- A sandboxed command's network-permission prompt shows "Needs you" only after about 6 s (it only
  has the notification).
- Reports are fire-and-forget: if the hub is restarted mid-session, an agent shows up again with
  its next event, not before.
- MCP tools add their descriptions to Claude's context (the `show` tool carries the design rules);
  the watched role adds none. The plugin itself adds nothing to Claude's context.
- The role is per machine (one `claude-code` token, user scope): every session is the assistant,
  or none is. A watched agent cannot yet leave a note on its own widget (ADR 0006: a spike first).
