# OpenShrimp for Claude Code

A Claude Code plugin: hooks that report each session (its project, a headline from its title or
your prompt, and working, needs you, done or failed) to your local
OpenShrimp hub, so it shows up on the screen. Talks only to the hub on 127.0.0.1. FSL-1.1-ALv2.

- `hooks/report.sh`: the one script every hook runs (POSIX sh, curl, awk).
- `hooks/hooks.json`: which events run it.
- `.claude-plugin/plugin.json`; the marketplace is `.claude-plugin/marketplace.json` at the
  repository root.

Setup, what is reported and privacy: [docs/agents/claude-code.md](../../docs/agents/claude-code.md).
Start with `openshrimp connect claude-code`.
