# Two places to answer one Claude Code question (#319)

**Go for a narrow interactive pilot.** On Claude Code 2.1.346 in default mode,
a foreground `PermissionRequest` command hook got **AskUserQuestion itself**,
including every question and option. While the hook waited, the normal terminal
dialog was visible and usable. A hook answer closed the dialog. A terminal
submission finished the tool even with the hook still blocked. Claude Code
selected one result. This also worked for a Bash permission.

Proceed with [#318](https://github.com/FreshlyBrewedCode/openshrimp/issues/318)
(read and Later) independently. Then try native answering for explicitly
identified interactive sessions. **Keep permission Allow off** until the
safeguards below are verified. No changes to the shipped integration in this
spike. See [round 12](../../design/rounds/round-12-questions.md) and
[the current plugin](../../agents/claude-code.md).

## Reproduce

Linux with unprivileged user, PID, mount and network namespaces enabled.
Tested on NixOS with Bash, util-linux, iproute2, native `claude` 2.1.346 on
PATH, Python 3.13, pyte 0.8.2 and wcwidth 0.6.0. Run from this directory.

```sh
nix-shell -p python3 python3Packages.pyte --run './run.sh'
# Or pick cases, e.g.
nix-shell -p python3 python3Packages.pyte --run './run.sh pre ask local timeout'
```

For the two optional SDK cases also put Node 24 on PATH and point
`SDK_MJS` at the trusted, standalone `sdk.mjs` of
`@anthropic-ai/claude-agent-sdk` 0.3.337 (the workspace lock version). For
a checkout with dependencies installed by Bun, run the following.

```sh
export SDK_MJS=$(realpath ../../../node_modules/.bun/@anthropic-ai+claude-agent-sdk@0.3.337*/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs)
nix-shell -p python3 python3Packages.pyte --run './run.sh sdk-batch sdk-bash'
```

Use [run.sh](run.sh). It fails if isolation or the version check fails. No
account or hub needed. The wrapper empties the environment, hides home and
runtime directories, mounts a private temporary filesystem, and brings up only
loopback in a new network namespace. The native executable is bound read-only.
Each case gets an empty project outside Git, fresh home and configuration, all
three OpenShrimp directories, a dummy credential, project-only settings sources
and strict MCP configuration. Only the test commands are registered. No
installed plugin or login is needed. A synthetic Stop goes to the test receiver
before the CLI runs. The fixture listens on port 7975 on private loopback.
Use trusted binaries and dependencies. The namespaces isolate sessions and
traffic. The rest of the filesystem may still be accessible.

[probe.py](probe.py) serves a synthetic streaming Messages response requesting
one tool and inspects the tool result on the next request. The same fixture
holds the hook response until the test releases it. It checks a VT screen
(120 × 42), hook inputs and order, result count and content, and the number
of marker writes in the scratch project. PTY keys simulate a human **only in
the tests**. All remote answers travel through a hook, MCP or [the SDK
callback](host.mjs). No saved transcripts, credentials, IDs or screen dumps.
A failed assertion exits nonzero. The cases print synthetic outcomes and hook
names only.

## What ran

| Cases                                | What the person saw while the decision waited                        | What Claude received or did                                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `pre`, `pre-text`, `pre-batch`       | Running PreToolUse, no answer controls                               | Plum, free text “Peach tart”, or Plum plus “Rice, Peas” in one result                                                            |
| `pre-bash`, `pre-bash-deny`          | Command preview, no permission dialog                                | One marker write on allow, none on deny                                                                                          |
| `ask`, `text`, `batch`               | Native choice including Other, or tabs for both questions and Submit | Same three remote answers as above. Each matched PostToolUse and the next model request                                          |
| `local`, `local-text`, `local-batch` | Same dialog, usable before releasing the hook                        | Terminal Pear, “Apple pie”, or Pear and Rice. The conflicting late reply changed nothing                                         |
| `draft-text`, `draft-batch`          | Apple pie typed, or Pear and Rice selected on the review screen      | Remote answer replaced the **unsubmitted** local draft. No merge                                                                 |
| `esc`, `bash-no`                     | Native question or Bash dialog                                       | Interrupt with reason `permission_denied`, no PostToolUse or model result in the observation window, no write despite late allow |
| `timeout`                            | Question still open after a 1 s hook timeout and late answer         | Terminal Pear still worked                                                                                                       |
| `bash`, `bash-deny`                  | Exact command and Yes/No dialog                                      | One write on remote allow. Deny returned “Not now” as a tool error, zero writes                                                  |
| `bash-local`                         | Yes at the terminal                                                  | One write before late remote deny                                                                                                |
| `race`, `bash-race`                  | Dialog open at concurrent release and Enter                          | One answer or one verdict. Opponents were Pear vs Plum, Yes vs deny                                                              |

A “first” answer means **first complete decision accepted by the harness**.
The order of physical presses across a network cannot be established here.
Two competing submissions can be arbitrarily close. The test allows either
winner in that case, checks for a single outcome and does not prove atomicity
for every interleaving. Remote-first tests check that the controls disappear.
They deliberately avoid pressing Enter on whatever comes next.

### Wire details

[Anthropic's hooks reference](https://code.claude.com/docs/en/hooks#permissionrequest)
documents the two different envelopes. PreToolUse precedes the UI. Its
[programmatic answer](https://code.claude.com/docs/en/hooks#pretooluse-decision-control)
uses `hookSpecificOutput.hookEventName = "PreToolUse"`,
`permissionDecision = "allow"` and sibling `updatedInput`. A bare allow
is insufficient for AskUserQuestion. For the parallel path, the probe returned
the following shape in JavaScript notation.

```js
({
  hookSpecificOutput: {
    hookEventName: "PermissionRequest",
    decision: {
      behavior: "allow",
      updatedInput: {
        ...tool_input,
        answers: { "Which fruit?": "Plum", "Which sides?": "Rice, Peas" },
      },
    },
  },
});
```

Preserve the exact input locally. The map keys are original questions. Values
are labels, comma-space joined multi-selections, or text. Free text worked in
both hook envelopes here. The hook docs emphasize labels, while the
[SDK explicitly covers free text](https://code.claude.com/docs/en/agent-sdk/user-input).
Treat hook text as version-tested. Reject ambiguous duplicate questions,
duplicate labels and lossy joins. Unsupported forms stay read-only. For a real
permission the decision is simply `{behavior: "allow"}` or
`{behavior: "deny", message: "Not now"}`. Never echo suggestions, rewrite a
command or send permission updates. A question's internal “allow” must never
authorize any other tool.

The [reference](https://code.claude.com/docs/en/hooks#permissionrequest-input)
documents competing SDK/permission hosts and the absence of `tool_use_id` on
PermissionRequest. The interactive outcome here is an observation on this
build. PreToolUse carried the ID. A successful answer produced PostToolUse
with the selected answers. Neither a live hook socket nor its successful write
proves which side won. In development the waiting socket could still be open
after a terminal submission had reached the model.

## Where the boundary is

- **Headless control (`print-bash`).** The same PermissionRequest hook in
  `claude -p` approved a marker write **with no dialog anywhere**. An event
  name alone cannot establish that the human has a second way to answer.
  Limit the answering hook to a launch path that positively establishes an
  interactive foreground session (for example an opt-in launcher checking its
  terminal and flags and registering a session-scoped capability). With no
  such evidence, do not hold a hook or offer remote approval. Do not infer
  interactivity from the hook's own stdin, which carries JSON.
- **Lifetime (`idle`, `timeout`).** After about six seconds a
  `permission_prompt` notification came through while the dialog was open.
  A remote answer still worked. That notification is late and generic, never
  a new ask. A [command hook has a finite timeout](https://code.claude.com/docs/en/hooks#timeouts)
  (default 600 s, current plugin explicitly 5 s). Even a longer dedicated
  timeout cannot promise indefinite remote answering. The one-second experiment
  proves local fallback. Once the return route has gone, disable replies and
  continue to show a confirmed live question read-only. Reconnect a live helper
  only under its original invocation. No tested way to recreate a timed-out
  hook. An async hook cannot retroactively decide a call.
- **Closure.** Add [Interrupt](https://code.claude.com/docs/en/hooks#interrupt)
  (2.1.335+) to the plugin. Both tested terminal cancellations fired it.
  Hook denial instead produced a tool error and Stop. PostToolUse alone
  misses both. A crash, exiting session, lost event or parallel tool calls can
  still leave incomplete evidence. Do not treat any single hook as a universal
  lifecycle signal. The ordinary six-hour cleanup of silent agents cannot
  distinguish a long wait from a crash.

## Other ways in

- **MCP (`mcp-local`, `mcp-remote`).** A tiny stdio server offered a new
  ask tool and sent [form elicitation](https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests)
  during the call. The native form accepted Pear. In the other direction the
  fixture sent [MCP cancellation](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/cancellation)
  for that form request and returned Plum once. The form closed in this CLI.
  Use one server-side winner, ignore late replies, and require a client with
  working elicitation and cancellation. The fixture tests both orders on a
  single field, without a real hub or transport reconnect. It cannot answer
  an existing AskUserQuestion. A plain blocking MCP tool leaves no terminal
  answer UI. Today's [compose-only ask](../../agents/hub.md) also has two
  short options and a timeout. Offer a separate scoped tool for a watched
  harness without a native path, binding the calling session outside
  model-written arguments ([ADR 0006](../../adr/0006-assistant-and-agent-roles.md)).
- **Channels (`channel-bash`).** The test server initialized and advertised
  both channel capabilities. The development flag was ignored as unavailable
  in this offline fixture, no relay arrived, the Bash dialog stayed up.
  No authenticated test. [Channels](https://code.claude.com/docs/en/channels)
  are a research preview with authentication, feature flags, session opt-in
  and organization/allowlist restrictions. [Permission relay](https://code.claude.com/docs/en/channels-reference#relay-permission-prompts)
  explicitly races terminal decisions for tool approvals. Its reply is a
  request ID and allow/deny, with no field for answers. An ordinary channel
  message is not a tool decision. Do not rely on masked or truncated relay
  data to authorize an action.
- **Agent SDK (`sdk-batch`, `sdk-bash`).** Real JS `canUseTool` callback with
  the installed CLI and the local fake model. Custom text plus multi-select
  reached the next request together. Bash denial produced an error and no
  file. A host could arbitrate its own terminal UI against the device. This
  runs its own session. It supplies no demonstrated way to join a waiting
  stock terminal. Likewise [permission prompt tools](https://code.claude.com/docs/en/cli-reference)
  and [defer/resume](https://code.claude.com/docs/en/hooks) target hosted or
  print-mode flows. No terminal injection or transcript editing is needed.

## Proposed minimum contract

The harness decides when a question exists and arbitrates final answers.
The hub arbitrates only among its own devices. Use a typed extension to the
watched-agent API with an authenticated, invocation-bound return channel.
A report token alone grants no permission to answer. These messages sketch the interface.

```text
open(session, generation, project, task, seq, askId, revision, capabilities,
     questions[{id, text, options[{id, label, description}], multiple, freeText}]
     | permission{tool, exactAction, context, once})
offer(askId, revision, attemptId, answers[{id, optionIds | text}] | allowOnce | deny)
settle(askId, revision, attemptId, accepted | lost | unknown)
state(session, generation, seq, working | done | failed | ended | interrupted)
```

1. **Open once.** Distinguish question, permission and ordinary status.
   Match the real question tool exactly. Use PermissionRequest as the prompt
   boundary, with PreToolUse only preparing correlation. Issue a fresh
   unpredictable ID for each live hook invocation. Bind it to the session,
   launch generation, turn, agent lane, tool and exact input. Use the
   PreToolUse ID for post-event correlation only when unambiguous. Never
   attach by text alone. Fall back to observation for unmatched or concurrent
   calls. Serialize events at the source, retain a high-water mark and reject
   stale opens even after close. The current background shell reports can
   reorder, and their 32 KiB input cut and line extraction cannot be used for
   this. Validate a bounded full payload with a JSON parser or decline it.
2. **Advertise only live capabilities.** Start #318 with read and Later.
   A dedicated command helper can wait on an authenticated loopback response
   concurrently with the terminal, while ordinary status hooks return quickly.
   On connectivity loss remove answering capability. Restore only after a
   fresh authoritative snapshot. Keep old clients on the existing status/ask
   representation. No expiry for a live ask. Later is 30 minutes keyed to
   the same live ID. Recheck before resurfacing. Heartbeats or an explicit
   unknown state are needed for crash recovery. Silence never proves an answer.
3. **Submit the whole batch.** Show all questions in sequence and keep drafts
   local to the same ask. Validate original option IDs, counts, multiplicity
   and free text. Preview dictated text and require explicit send. Reserve
   at most one matching offer atomically across paired devices. Suppress
   duplicates by attempt ID. Revalidate the live invocation at delivery.
   The hook returns exactly once. No wildcard, partial reply or carry-over.
4. **Report honestly.** “On its way” while pending. A confirmed matching
   PostToolUse answer can establish the answer value. Identical replies do
   not establish who won. Use “Sent” without a check if attribution is
   unavailable. Tool execution does not by itself prove a remote Allow won.
   A different winner, interruption, superseding state or end closes the
   entire ask, kills its return path and invalidates drafts and Later. Show
   “It went on” only on an open card. After ten seconds of uncertainty show
   the failure state and offer Again only on reconfirmed live input. No
   automatic replay, especially of Allow.
5. **Minimize exposure.** Respect headline-off and propose separate opt-in
   for full question forwarding. Keep whole questions in memory only while
   live. A permitted small model can shorten display text only. Keep the
   original for matching. No private commands, answers or drafts in logs,
   persisted agent documents or model-visible screen listings.

## Allow without undo

The simple press guard is insufficient. These are proposed release conditions,
not properties verified by this fixture.

- Default to terminal approval. Require explicit permission capability,
  a paired, trusted, encrypted device with fresh authorization, and a
  separately authenticated integration. Reject unpaired devices, dev links,
  generic tokens, stale revisions and untrusted sessions. Local processes
  sharing the user's privileges remain a trust boundary.
- Only a deliberately opened, fully visible permission card can allow.
  Present the exact operation, target, project, session and relevant execution
  context in a trusted frame. Never trust a model summary, description, or
  option labelled “Allow”. Unreadable, ambiguous, amended, truncated, hidden
  or deceptive content, missing context, sensitive operations or unmatched
  IDs mean no Allow. Start with a narrow allowlist. Plain shell text alone
  cannot establish the effects of arbitrary scripts.
- Require all keys up, 400 ms continuously visible, then a **fresh** physical
  right-button hold of 800 ms with progress. No tap, voice, default focus or
  inherited hold. A second key, cover, wake, focus change, disconnect or
  change of identity/content cancels and rearms from zero. Backstop timing
  at the hub per device and opened revision, as in the existing
  [question guard](../../design/README.md).
- Bind the single-use grant to the exact pending action and context. Recheck
  before returning it, consume once, invalidate on any competing outcome,
  never persist an allow rule or retry on lost acknowledgement. Test stale
  frames, reconnects, simultaneous clients, amendments, replay and physical
  mispresses before enabling. If the harness cannot bind what was seen to
  what will run, keep Allow unavailable.

## Evidence limits

Checked the linked official references and ran all 28 cases on 2026-12-17.
In the concurrent cases terminal Pear and terminal Yes won. There were 26 CLI
cases (25 interactive, one print) plus two SDK-hosted runs in the full matrix.
No user sessions or account calls. The model, hub, device, timing of remote
answers and MCP service were synthetic. No production plugin, native channel
relay, real paired link, actual voice, phone, board, long sleep, concurrent
subagents, other permission modes, policy combinations or other CLI versions
were validated. A hook result is a promising return path. End-to-end delivery,
durable liveness, source attribution and safe approval still need engineering.
