# Connecting Gmail and Google Calendar (the first real connection)

A walkthrough to follow **with the user, after their explicit yes** (epic #104: connecting a real
account needs it). It connects Google's own remote MCP servers for Gmail and Calendar to the hub,
signed in with an OAuth client the user creates in their own Google Cloud project. Background:
[the research note](../research/gmail-and-calendar-for-a-hub.md); how signing in works:
[hub.md](hub.md#signing-in-oauth). About **15 minutes**.

The commands are the installed CLI (`openshrimp …`); in a checkout they are
`nix develop -c bun run hub …`. Use the hub's own `--port` and `--data-dir` if they are not the
defaults. The hub must be running: signing in goes through it.

## What Google's servers advertise (checked 2026-12-10, without signing in)

- Resource metadata at `https://gmailmcp.googleapis.com/.well-known/oauth-protected-resource/mcp/v1`
  (and the same for `calendarmcp`): resource `…/mcp/v1`, authorization server
  `https://accounts.google.com/`.
- That server's metadata (RFC 8414): PKCE `S256`, `client_secret_post` and `_basic`, a
  revocation endpoint, `iss` in responses (RFC 9207). **No registration endpoint, no client ID
  metadata documents:** a client the user creates is the only way.
- Both servers speak MCP **2026-07-28** (`server/discover`; the hub negotiates it). **Their tool
  lists need no sign-in** (Gmail 30 tools, Calendar 9); every **call** needs a token (401 with a
  per-tool resource metadata address).
- Sensitive calls (sending, inviting outside, trashing) are confirmed by **form elicitation**:
  the hub shows them on the shrimp as "gmail asks: …".

## 1. In the Google Cloud console (5–10 minutes, the user)

1. Sign in to the Google account to connect, open
   [Personal mode onboarding for a Desktop app client](https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=desktop&isAgent=true).
   **Desktop app**, not the default Web application: a Desktop client takes the hub's loopback
   redirect on any port with no redirect address to register, and gets a refresh token.
2. **Select Project:** create a new project (or pick a personal-mode one).
3. Name the client (e.g. `OpenShrimp hub`). Keep **Use this client for an AI-powered agent**
   ticked (Google refuses tokens from clients without it).
4. Accept the Google API Services User Data Policy, **Continue**. The console enables the
   Workspace APIs and MCP services and creates the client.
5. Copy the **Client ID** and **Client Secret** (keep the page open until step 2 is done).

If a Web application client is used instead, it needs the redirect address registered exactly:
`http://127.0.0.1:7970/oauth/callback` (the hub's port).

## 2. The client into the hub's secret store (1 minute)

```sh
openshrimp secret set mcp/google/client-id        # paste the Client ID at the prompt
openshrimp secret set mcp/google/client-secret    # paste the Client Secret
```

The values are typed without echo; they never go on a command line.

## 3. Add both connections (1 minute)

```sh
openshrimp connection add gmail --url https://gmailmcp.googleapis.com/mcp/v1 --oauth-client google
openshrimp connection add calendar --url https://calendarmcp.googleapis.com/mcp/v1 --oauth-client google
```

Each prints its tools at once (they list without a sign-in): reading runs, changing asks. The
hub refuses a sign-in at Google's for an address that is not `https://….googleapis.com`, so a
mistyped or look-alike address fails here instead of receiving a Google token.

## 4. Sign in, once per connection (2–3 minutes)

```sh
openshrimp connection login gmail
```

It shows what it asks for before the browser opens:

```text
Signing in to gmail (with your registered client).
It asks for:
  gmail.readonly  read your mail and mail settings
  gmail.compose   write drafts and send mail
  gmail.modify    read, write, send and sort your mail (labels, archive, trash), but not delete it for good
```

(`--scope` overrides; `gmail.settings.basic` is needed only for `create_filter`.) Then:

- **At the hub's machine with a desktop:** the browser opens Google's page; sign in, allow. It
  comes back to the hub, and the CLI says `Signed in to gmail.`
- **A hub reached over SSH:** open the printed address on any machine, sign in, allow. The
  browser ends on `http://127.0.0.1:7970/oauth/callback?…`, which does not load there (or shows
  "No sign-in is waiting for this" if that machine runs a hub too). Copy the **whole address**
  from the address bar into the CLI's prompt (it is not shown as you paste).

Google may warn that the app is unverified (a personal-mode client): continue. Then the same
for the calendar: `openshrimp connection login calendar`. Each connection signs in on its own
(one token per server: the token names the server it is for).

## 5. Check (2 minutes)

```sh
openshrimp connection list     # sign-in: signed in (client google), this token until hh:mm UTC, renews by itself
openshrimp connection tools gmail
```

Ask the shrimp something that reads ("what's my next event?", "any mail from Robin today?").
Then something that sends: the hub asks first (the tool is set to ask), and Google asks again
("gmail asks: Allow … to send this email? …"); both need a **Yes from the shrimp on the
encrypted link, or `openshrimp say --yes`**. Look at the audit lines in the hub's log.

## Recommended settings before the first real mail (#140's review)

- **Keep every tool that changes things on `asks`** (the default): sending, drafting, labels,
  trash, events. Never `connection allow` a send or an invite: the hub's question shows the
  recipient, and Google asks again for sends and outside invitations. Reading tools run.
- **Apps:** approve an app's grants (`openshrimp app approve <id>`) only for read tools, or for
  a write you expect it to make; `openshrimp app show <id>` names each tool in words. While an
  approved app reads mail, the brain's web fetch asks in every session (its widgets can carry a
  mail's text to it).
- **The brain's shell:** each `Bash` call asks on the shrimp with the command's start and end; a
  Yes runs it as your account. Commands Claude Code counts as read-only (`ls`, `cat` inside the
  brain's folder, `sleep`, read-only `git`, `gh` and `docker` subcommands, …) run without a
  question ([hub.md](hub.md), "What runs without a question"). Say No to anything you don't recognise. To take the shell away
  while real mail is connected, give the assistant's `acp` in `~/.config/openshrimp/brain.json`
  a `deny` list (it replaces the default one, so repeat it; [hub.md](hub.md#roles-brainjson)),
  then `systemctl --user restart openshrimp-hub`:

  ```json
  "deny": ["Bash", "Monitor", "RemoteTrigger", "PushNotification", "SendToProject",
           "SendToProjectContext", "Artifact", "ArtifactComments", "ArtifactData",
           "DesignSync", "ListAgents", "SendMessage", "Agent", "Task"]
  ```

- **Paired browsers:** a paired simulator's Yes counts like a shrimp's, for one outside action
  and for loosening a setting (every paired device is trusted by default; `openshrimp device
trust <name> off` takes that back for one). `openshrimp device list` shows them; `openshrimp
device remove <name>` for any you don't use.

## The refresh token's lifetime: find out at the first sign-in

Google gives a refresh token that lasts **7 days** to apps whose consent screen is **External**
and in **Testing**; whether a Personal mode client counts as that is not documented. To find
out:

1. In the console: **Google Auth Platform → Audience**. "Publishing status: Testing" with user
   type "External" means 7 days; "In production" or "Internal" means it lasts until revoked (or
   six months unused).
2. Or wait: if it expires, the next use after 7 days fails to renew. The hub then marks the
   connection **sign in again** (`connection list`, `/health`, and the brain says so in a few
   words); the hub log has `connections: gmail: sign in again (the server refused to renew it:
invalid_grant)`. It never retries in a loop. `openshrimp connection login gmail` fixes it.

Write the answer into ADR 0008 (the #137 amendment) after the first real sign-in.

## Undo

```sh
openshrimp connection logout gmail      # revokes the sign-in at Google, removes it here
openshrimp connection remove gmail      # signs out first, then removes the connection
```

The user can also remove the app's access at <https://myaccount.google.com/connections>, and
delete the client or the project in the Cloud console.
