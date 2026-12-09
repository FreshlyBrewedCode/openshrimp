# Spike #93: the user's own brain over ACP (Claude Code first)

Never merges. The verdict and the numbers are on issue #93.

A Bun script drives Claude Code's ACP adapter (`@agentclientprotocol/claude-agent-acp`, which
wraps the Claude Agent SDK and the Claude Code CLI that the SDK ships) as an ACP client, the way
the hub's ACP provider would. A tiny MCP server (`reply-mcp.ts`) stands in for the hub's tools:
`reply(text, done)` (the speech bubble), `remind(text, at)` (a tool that needs approval) and
`schedule_wakeup(in_seconds, note)` (the agent asks the hub for a later turn).

```sh
cd spike/acp-brain && bun install
bun run.ts hello      # cold start, "Say hello in five words", the init message
bun run.ts reply      # the shrimp brain: instructions, no built-in tools, reply tool, Yes/No asks
bun run.ts resume     # a new adapter process resumes the last session (a hub restart)
bun run.ts cancel     # session/cancel during a streaming turn
bun run.ts warm 6 [haiku]   # warm turns with one tool call each, context growth, memory
bun run.ts idle 90    # CPU and memory of an idle session
bun run.ts model      # the model per session (_meta at creation, config option later)
bun run.ts tools      # built-in tools: none; Bash only (a write asks, a read-only command does not)
bun run.ts wakeup     # "report back later": hub-scheduled turn; harness background task
bun run.ts http       # the reply tool over streamable HTTP with a bearer token (like the hub's /mcp)
```

It uses whatever login the machine's Claude Code already has (`~/.claude`), never reads or
copies the credentials, and loads none of the user's settings (`settingSources: []`: no
plugins, hooks or CLAUDE.md). Claude Code still writes the session transcripts to
`~/.claude/projects/<the throwaway cwd>/`. Everything else lands in `work/` (git-ignored).
