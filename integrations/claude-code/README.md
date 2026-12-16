# OpenShrimp for Claude Code

A Claude Code plugin: hooks that report each session (its project, a headline from its title or
your prompt, and working, needs you, done or failed) and its subagents (shown as a count on the
session) to your local OpenShrimp hub, so it shows up on the screen. Talks only to the hub on
127.0.0.1. FSL-1.1-ALv2.

What it sends, per hook event, in full: the session id, the project directory's name, the state,
`"source":"claude-code"`, a short hint of the tool (its name and a program, file or host name),
once per turn a headline of at most 40 characters (the session's title or your prompt's first
line; `headline=off` keeps it and Claude's questions in the session), your whole prompt only
when the hub asks for it, and for a subagent its id, its session as the parent and its type
(`Explore`). Never file contents, commands' arguments, tool output, Claude's answers, a
subagent's prompt, description or result.

- `hooks/report.sh`: the one script every hook runs (POSIX sh, curl, awk).
- `hooks/hooks.json`: which events run it.
- `.claude-plugin/plugin.json`; the marketplace is `.claude-plugin/marketplace.json` at the
  repository root.

Setup, what is reported and privacy: [docs/agents/claude-code.md](../../docs/agents/claude-code.md).
Start with `openshrimp connect claude-code`.
