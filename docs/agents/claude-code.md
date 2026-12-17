# Claude Code on the desk

Your real Claude Code sessions show up on the OpenShrimp screen: one agent widget per session.
It says **what the session is doing** in plain words (the headline: the session's title, else the
first line of your last prompt), with the **project** in the byline beside the shrimp and the
time since the state began: working (grey), needs you (orange, peeks in; Claude's question as the
headline), done (white, the check badge), failed (black, the cross). A finished session leaves the
screen ten minutes later. The plugin in
[`integrations/claude-code/`](../../integrations/claude-code/) reports each session to the hub;
the hub builds the widget (see [the agents API](hub.md#the-agents-api-for-harness-integrations)),
so every harness looks the same. As the **shrimp assistant**, Claude can also compose the screen on
purpose through the hub's MCP tools ([ADR 0006](../adr/0006-assistant-and-agent-roles.md)).
With `openshrimp serve --agents-view grid` (env `OPENSHRIMP_AGENTS_VIEW=grid`) the sessions of
one project share **one grid widget** instead, one grid per project, and a session that needs you
gets its ask widget beside it ([the agents grid](hub.md#the-agents-grid)). As the assistant,
Claude can show any other live view ("show me this project's agents", a session's subagents)
with `show_agents`.

## Two roles

`connect` asks which role Claude Code gets (or take it from `--role`, for scripts):

- **assistant** (the shrimp assistant): the token gets the compose grant and Claude Code gets the
  MCP server in every session: instructions that make it the shrimp assistant, the screen tools
  `show`, `update`, `ask`, `put_away`, `bring_back`, `show_agents`, `list`, `guide` (`show` carries a brief of the
  design language; `guide` returns the whole catalog when a model is about to compose), and the
  apps: Reminders' actions (`reminders_add`, …), `app_list` / `app_call` and the tools to build and
  keep apps. All of it comes to about 2,580 tokens per session
  ([hub.md](hub.md#what-a-session-carries) has the table; [apps.md](apps.md#the-mcp-tools) the apps
  part, about 1,300). "Remind me at 7 to take out the trash" is one `reminders_add`. Sessions still
  report their status.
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

Options: `--headline on|off` (whether a headline and Claude's questions leave the session; see
[privacy](#privacy-what-leaves-the-session); running connect again keeps the choice), `--role assistant|watched`, `--port <n>` (the hub's port, default 7970), `--config-dir <dir>`,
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

One agent per session id. The **project** is the directory's name (in a git worktree the main
repository's name; from the directory Claude Code was started in, so it doesn't jump when Claude
`cd`s); no branch. The hooks run `hooks/report.sh`; the hub shows the **headline** big, the
project and the time since the state began in the byline, and the **detail** (which tool) at
full screen only.

**The headline**, sent once per turn (at UserPromptSubmit; the hub keeps it until the next):

1. a headline command, if one is set (below): the first line it prints;
2. else **the session's title**, if the transcript has one: the title you (or the app Claude
   Code runs in) gave it (`{"type":"custom-title","customTitle":…}`), else the one Claude Code
   generated (`{"type":"ai-title","aiTitle":…}`). Only the transcript's last 256 KB is read
   (`tail -c`), so a title buried under a huge tool result is missed (then 3.);
3. else **the first line of your prompt** that says something (blank lines and fenced code
   skipped), in plain words: markdown marks go (headings, quotes, bullets, emphasis, code ticks;
   links keep their text), a URL becomes its host, `"` becomes `'`, and it is cut at a word
   boundary to 40 characters with "…".

Nothing found: the hub's stand-in ("On it", "Turn complete", …). Claude Code's hook input
carries no title field (checked against Claude Code 2.1: the common fields are `session_id`,
`transcript_path`, `cwd`, `permission_mode`, `hook_event_name`; UserPromptSubmit adds `prompt`),
which is why the transcript is read.

**The hub writes a short one from your whole prompt** (#209): with a cheap role configured
(`brain.json`), the hook first asks the hub what it wants (`GET /api/agents`) and, when the hub
says `"prompt"`, sends your **whole prompt** with the headline (one line, at most 8,000
characters, the start kept and "…" where it was cut). The cheap model writes a short headline from
it (never Claude's question: what you answer keeps its words), in plain words and the prompt's
language, **without the project's name** (the byline shows it already), shown once it arrives (a
second or two); until then, and whenever the model is slow or not there, the text above shows. A
prompt of 28 characters or fewer needs no job: the text above shows (or a short one made from a
long title). The hub's `brain.json` says what of the prompt it takes (`"agentHeadlineSource"`:
`"prompt"`, the default; `"first-line"`, only the headline above, as before #209; `"off"`, not
even the first line) and can add a few words of your own to the job's style
(`"agentHeadlineStyle"`); see [hub.md](hub.md#agent-headlines-from-the-cheap-role-185). The hook
follows the hub's answer at every prompt, so changing the file and restarting the hub is enough:
no new plugin, no new `connect`.

**The headline command** (an alternative inside the session; unset by default): `headline_cmd=<command>` in `claude-code.env` or `OPENSHRIMP_HEADLINE_CMD`. It runs at
each prompt in the background (the session never waits), gets the hook's JSON on stdin, and the
first line it prints is the headline (cleaned and cut like a prompt); empty output falls back to 2. and 3. A headline from the command goes without the prompt: the hub shortens it if it is long.

| Claude Code event                                                                  | State         | Headline / detail                                                                                                      |
| ---------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------- |
| SessionStart                                                                       | nothing       | not registered: calm until the first prompt (principle 9)                                                              |
| UserPromptSubmit                                                                   | working       | the turn's **headline** (above), the whole prompt when the hub asks for it; detail `Thinking`                          |
| PreToolUse                                                                         | working       | detail: the tool made human: `Bash · bun test`, `Edit · server.ts`, `WebFetch · docs.example.com`, `openshrimp · show` |
| PreToolUse of AskUserQuestion                                                      | **needs you** | the first question's first line as the headline; detail `Question`                                                     |
| PreToolUse of ExitPlanMode                                                         | **needs you** | detail `Review plan`                                                                                                   |
| PermissionRequest (the moment Claude asks for permission)                          | **needs you** | detail `Allow Bash`                                                                                                    |
| Notification `permission_prompt` (about 6 s later, or a sandboxed network request) | **needs you** | keeps the detail it has                                                                                                |
| Notification `elicitation_dialog`, `elicitation_url_dialog`, `agent_needs_input`   | **needs you** | detail `Question`, `Input`                                                                                             |
| Notification `idle_prompt` (waiting 60 s after a finished turn)                    | done          | keeps it: a done session does not turn orange again (nor come back after it left); it also ends an interrupted turn    |
| PostToolUse, PostToolUseFailure                                                    | working       | detail `Thinking` (this is how an answered prompt turns grey again)                                                    |
| PostToolUseFailure after an interrupt                                              | done          | detail `Interrupted`                                                                                                   |
| Stop                                                                               | done          | the turn's headline with the check; leaves the screen ten minutes later                                                |
| StopFailure (an API error ended the turn)                                          | **failed**    | black with the cross; detail `Error · rate limit`                                                                      |
| SubagentStart (a subagent of the session starts; #306)                             | working       | the subagent, as an agent of its own with the session as its parent: its **type** as its headline (`Explore`)          |
| PreToolUse inside a subagent                                                       | working       | also the subagent's: its tool as its detail (it is heard from, see below)                                              |
| SubagentStop                                                                       | removed       | the subagent                                                                                                           |
| SessionEnd                                                                         | removed       | the session, and its subagents with it                                                                                 |

**Subagents** (#306): Claude Code's own (its Agent tool), in the foreground or the background,
nested ones too. The screen shows them as a count in their session's byline, **"openshrimp +2"**:
how many work now. They never get a widget of their own, never wake the screen and
never ask (a subagent's permission prompt or question is reported on the session, as before).
Their tool calls still report to the session too, so its detail shows them as before. How the
plugin tells them apart (checked against Claude Code 2.1.346 and its hooks reference): every
event inside a subagent carries `agent_id` and `agent_type`; the main thread's carry no
`agent_id`, also with `--agent` (which sets `agent_type` only). The script reads both only before
`tool_input` (Claude Code writes its own fields first), so a tool argument with that name is never
taken for them. SubagentStart carries the type, not the description or the prompt; a nested
subagent's start names no outer subagent, so it counts on the session. An internal agent (no
type: a prompt suggestion, `/btw`) is not reported. A background subagent works on after its
session's turn ended (Stop says done): its tool calls report on the session as all tool calls do,
so the session is working again, "+1", while it works, and stays working until the session's next
Stop (the end of the turn that takes the subagent's result). A stop that never
came (the session interrupted, a crash) is covered by the hub: the subagent goes with its session
(SessionEnd, six hours of silence), or after 30 minutes without a tool call of its own.

PreCompact is not registered because it would not change what the screen says. Other
notification types (`auth_success`, `quota_auto_resume_*`, …) are ignored.

A session that dies without a SessionEnd (a closed terminal, a crash) is dropped by the hub after
six hours of silence. The hub's side is in [hub.md](hub.md#the-agents-api-for-harness-integrations).

## Privacy: what leaves the session

Only to the hub on 127.0.0.1 (the script refuses any other URL, so the token cannot be sent
elsewhere). Per hook one small JSON: the session id, the project directory's **name**, the state,
`"source":"claude-code"`, the detail below and, once per turn, the **headline** (with where it came from: `title`,
`prompt` or `command`) and, **when the hub asks for it, your whole prompt**.

**The headline is your words.** The session's title or the first line of your prompt (at most 40
characters, a URL cut to its host) and Claude's questions leave the session: they are shown
on the screen on your desk and to anything that can read the hub's screen (the MCP `list` tool,
every paired device, the simulator). The hub never writes them to its log.

**Your whole prompt, for the headline only** (#209, the default with a cheap role). At each prompt
the hook asks the hub what of it to send (`GET /api/agents`). When the hub has a cheap role
(`brain.json`), headlines on, and `"agentHeadlineSource"` is `"prompt"` (the default for a cheap
role that is Claude Code on the hub's machine; a direct API as the cheap role gets the first line
unless `brain.json` says `"prompt"` by name), the hook
sends the whole prompt (one line, at most 8,000 characters; `"` becomes `'`, backslashes and
control characters go), and the hub sends it on to that model (Claude Code with `haiku` over the
hub machine's own Claude Code login: so to its provider, the same one your session already sent
it to) to write the headline. The hub **uses it for that job and keeps it nowhere**: not in the
agent's state or its document in the data dir, not in the brain log (that keeps where the job's
text came from, its size and the headline that came back), not in the hub's log, not in anything
a device or the phone app reads; the job, and the prompt with it, is dropped once it ran or was
skipped (the headline cache keeps a digest of each job, never its text). Otherwise the hook does
not send it at all (a hub that does not answer, an older one, one without a cheap role, or one
set to `"first-line"`: the headline above goes on to the model when it is longer than 28
characters, as before #209; with `"off"` not even the first line leaves: a title or the headline
command still does). A prompt the hub did not ask for is dropped by the hub at once.

What the review of #210 confirmed, and what it did not: the cheap role runs Claude Code with
`persistSession: false`, so a headline job writes no transcript under Claude Code's projects
folder. **Not verified:** whether Claude Code writes anything else in that mode, and an error
message of the adapter that quoted its input would reach the hub's log, cut to 300 characters
(the hub logs the last lines of the adapter's error output when it fails).

Ways to keep more in the session: `"agentHeadlineSource": "first-line"` or `"off"` in the hub's
`brain.json` (restart the hub; the hook follows it at the next prompt), or the same in the phone app, Settings › Cheap model › Headlines (#213: no restart; each choice there says what it sends and where), `"agentHeadlines": false`
(nothing goes to the cheap model; the headline still shows), or the headline off here:
`openshrimp connect claude-code --headline off` (writes `headline=off` to the client file) or
`OPENSHRIMP_HEADLINE=off` in the environment: no headline, prompt or question leaves the session,
the hook does not even ask the hub, and the screen shows plain stand-ins ("On it", "Turn
complete"). `connect` says at setup what of the prompt goes, as the hub's `brain.json` says then.

The detail is deliberately thin:

- **Bash**: the program, plus the subcommand of well-known tools (`git`, `bun`, `npm`, `cargo`,
  `docker`, …): `Bash · git push`, never arguments, paths, URLs, variables or output.
- **Files** (Edit, Write, Read, NotebookEdit): the file _name_, unless it looks secret (`.env`,
  `*secret*`, `*token*`, `id_rsa`, keys, …); never the content or the directory.
- **WebFetch**: the host only. **Search, Grep, Glob**: just the tool name. **Agent**: the subagent type.
- **MCP tools**: `server · tool`.
- **Subagents** (#306): Claude Code's id for the subagent, the session id as its parent, its
  **type** (`Explore`, a plugin's `my-plugin:reviewer`) as its headline, and the detail above for
  each of its tool calls. Never its description, its prompt or its result. The type goes out with
  the headline off too: the detail `Agent · Explore` said it already. No project: a hub from
  before #306 refuses such a report, so it never shows a subagent as a session of its own.

Never sent: Claude's answers, file contents, tool results, paths, commands' arguments, the
transcript; the prompt beyond its first line only when the hub asks for it (above). The token and
the body (with the prompt) go to `curl` on stdin, piped from `printf` (a shell builtin), never on
a command line (`ps` can't see them) and never through a here-document (bash writes those to a
temp file). The test suite checks these cases.

## How it stays out of the way

The hooks must never slow down or break a session, so `hooks/report.sh` is POSIX `sh` + `curl` +
`awk` (nothing to install: no node, bun or jq). Every `awk` and `tr` runs with `LC_ALL=C`, so the
user's locale changes nothing (#91: gawk under a UTF-8 locale rejected the script's byte range
and the hook sent nothing); the tests run it under `C`, `C.UTF-8` and `en_US.UTF-8`. It exits 0 and prints nothing whatever happens
(hub not running, no token, odd input), sends a subagent's report in the background as it does
the session's, reads only the first 32 KB of the event (and at a prompt the transcript's last 256 KB, for the title), and sends in the
background with a 1 s connect and 2 s total timeout (at a prompt the background part first asks the hub what to send, 1 s at most). Only SessionEnd waits (at most 1 s, while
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

- Answering a permission prompt or Claude's question from the device is out of scope for now
  (follow-up): the hooks cannot answer the session, so the plugin sends no `choices` and the
  device shows the question without buttons.
- A slow hub can reorder a turn's first reports: the prompt's report waits for the hub's answer
  to `GET /api/agents` (in the background), so the first tool call's report can arrive before it,
  and the prompt's report then sets the detail back to "Thinking" until the next tool call. The
  hooks are separate processes with no order between them (follow-up: an order the hub can
  check, or sending the headline at once and the prompt in a second call that changes nothing
  else).
- A turn's short headline is written from its prompt only when the prompt arrives: a job that
  could not run then (a cap, no device connected, the model resting) is not tried again later in
  the turn, because the prompt is gone by then; the report's own headline shows. A short
  follow-up prompt ("yes, go on") is no job either: the title or the first line shows.
- The prompt goes on to the cheap model as one line: line breaks and the structure of lists and
  code blocks are spaces there (the headline needs the gist, not the layout).
- A session's first turn usually shows the prompt: Claude Code writes its generated title after
  that turn starts, and the headline changes at most once per turn.
- A turn the user interrupts with Esc fires no Stop; the session turns to Done at the
  `idle_prompt` notification (60 s) instead, or at once when the interrupt reaches a tool.
- A sandboxed command's network-permission prompt shows "Needs you" only after about 6 s (it only
  has the notification).
- A subagent's count changes as its reports arrive: a subagent that starts and stops within a
  second may never show, and a start that arrives after its stop (a stalled hub) shows it until
  its 30 minutes of silence or its session's end.
- Reports are fire-and-forget. A hub with a data dir keeps the agents across a restart
  ([hub.md](hub.md#the-data-dir)); without one, an agent shows up again with its next event.
- MCP tools add their descriptions to Claude's context (the `show` tool carries the design rules);
  the watched role adds none. The plugin itself adds nothing to Claude's context.
- The role is per machine (one `claude-code` token, user scope): every session is the assistant,
  or none is. A watched agent cannot yet leave a note on its own widget (ADR 0006: a spike first).
