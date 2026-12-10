# Gmail and Google Calendar for a self-hosted hub

> **Status: research for epic #104's next subtasks (OAuth, the first real connection), written
> with #129 on 2026-12-10 from the sources below. Not a decision:** the recommendation needs
> the user's yes, and connecting a real account needs a separate one. Where this note conflicts
> with `docs/architecture.md` or `docs/adr/`, those win.
>
> **Update (#137, 2026-12-10):** signing in with OAuth, renewal and Google's confirmations are
> built; the steps for the first real connection, with what Google's endpoints advertise today,
> are in [agents/connect-gmail-and-calendar.md](../agents/connect-gmail-and-calendar.md). The flag
> in step 3 below is `--oauth-client google`.

The question (epic #104, "Open"): which concrete servers can serve Gmail and Google Calendar to
a hub that runs on a laptop or a home server, and how each signs in from there.

## What a hub can do today (#129)

A connection over Streamable HTTP with headers from the secret store, or a program over stdio
with secrets as its environment. No OAuth yet: a connection carries the auth kind `oauth` as a
seam. So today only routes without an OAuth dance of our own work; the rest need the next
subtask.

## The candidates

### 1. Google's own remote MCP servers (recommended)

`https://gmailmcp.googleapis.com/mcp/v1` and `https://calendarmcp.googleapis.com/mcp/v1`,
Streamable HTTP, run by Google (developer preview since May 2026; the pages say some tools are
"currently rolling out").

- **Coverage:** Gmail, 30 tools: search, read threads and messages, drafts, **send, reply,
  forward**, labels, filters, trash and spam. Calendar, 9: list calendars and events, search,
  suggest a time, create, update, delete, respond to an event. Read and write for both.
- **Sign-in:** OAuth 2.0, 3-legged, with **the user's own OAuth client** in a Google Cloud
  project. The client must be marked "Use this client for an AI-powered agent". The pages
  describe no dynamic client registration and no Client ID Metadata Document (their
  troubleshooting has a "sign-in stalls without Dynamic Client Registration" entry), so a
  **pre-registered client** it is.
- **Setup for one person, "Personal mode":** one page in the Cloud console creates or picks a
  project, enables the APIs and MCP services, and creates the client, with **no app
  verification and no consent-screen setup**; it can create a **Desktop app** client (the
  default is a web client for Claude and Antigravity). Desktop clients get refresh tokens by
  default (web clients need `access_type=offline`, or the person signs in again every hour).
  **About 5–10 minutes:** sign in to the Cloud console, open Personal mode onboarding for a
  Desktop app, pick "create a project", name the client, keep the AI-agent box ticked, accept
  the API services user data policy, copy the client id and secret.
- **Scopes:** Gmail `gmail.readonly`, `gmail.compose`, `gmail.modify` (and
  `gmail.settings.basic` only for filters); Calendar `calendar.calendarlist.readonly`,
  `calendar.events.freebusy`, `calendar.events.readonly`, `calendar.events`. One client and one
  sign-in can carry both servers' scopes.
- **From a hub without a browser:** a Desktop client redirects to a loopback address. On the
  laptop the hub serves it (`http://127.0.0.1:<port>/oauth/callback`). On a home server the
  browser's redirect to 127.0.0.1 fails on the person's own machine: they copy the address from
  the browser's address bar into `openshrimp connection login` (what Claude Code does when its
  redirect fails). Later the PWA can do the sign-in and hand the tokens to the hub (ADR 0008).
- **Human in the loop:** Google enforces its own confirmations for sensitive calls (sending)
  through **MCP form elicitation**, "where supported". The hub's client advertises no
  elicitation yet; mapping a form elicitation to the overlay's Yes / No is part of the next
  subtask, and what Google does with a client that cannot elicit must be checked then.
- **Risks:** a developer preview (names and tools may change; the hub re-reads tool lists and
  freezes settings by name). The tokens live in the hub's secret store, not in a third party's
  files. Whether a Personal-mode client's refresh tokens expire after 7 days (as an unverified
  "External / testing" app's do) is **not stated**; check at the first real sign-in.
- **Maintenance:** Google's.

### 2. An open-source stdio server with the user's own OAuth client

The most used is **`workspace-mcp`** (taylorwilsdon/google_workspace_mcp, MIT, Python via
`uvx`, ~3,600 stars, releases every few days: 2.10.0 on 2026-12-08). 120+ tools over all of
Workspace, tool tiers, a read-only mode, stdio or Streamable HTTP with OAuth 2.1.

- **Setup:** the same Google Cloud client as above (a Desktop app), plus Python and `uv` on the
  hub; **10–15 minutes**.
- **From a hub without a browser:** it runs its own callback server
  (`http://localhost:8000/oauth2callback` by default) and keeps the refresh token in **its own
  credentials directory**, outside the hub's secret store; on a server the redirect has the
  same problem as above and its own fix.
- **Coverage:** everything, read and write; `--read-only` and `--tools gmail calendar` narrow it.
- **Risk:** a third party's code with the person's Google token, a fast-moving release cadence
  (pin a version), a Python runtime on the hub. Little reason to pick it over Google's own
  servers now that those exist, except for services Google has no server for.

### 3. No OAuth at all: IMAP with an app password, the calendar's secret address

- **Mail over IMAP:** IMAP is always on for personal Gmail accounts (the switch went in January
  2025). An **app password** needs 2-Step Verification, takes **about 3 minutes**, and is
  revoked when the account's password changes. Google steers people to "Sign in with Google" and
  a Workspace admin can forbid app passwords. Works headless (a secret, no redirect). Reading
  and searching; sending needs SMTP with the same password. It needs an IMAP MCP server: there
  are several small ones and no clear, well-maintained leader, so this is ours to vet or build.
- **Calendar read-only, the secret iCal address:** Settings → the calendar → "Integrate
  calendar" → "Secret address in iCal format". **About 1 minute**, works headless (the address
  is the credential: a secret in the store), read only, and a Workspace admin can hide it. No
  MCP server is needed for it to be useful: an app (or a tiny built-in tool) can fetch and parse
  it. CalDAV to Google needs OAuth, so it gains nothing over route 1.
- **Risks:** an app password is a full-account password for mail; the ICS address is a bearer
  link (reset it if it leaks). Read-only for the calendar; no Google-side confirmations.

## Recommendation for the first real connection

**Google's remote Gmail and Calendar servers, signed in with a Personal-mode Desktop-app OAuth
client of the user's.** Read and write for both, maintained by Google, Streamable HTTP (what
the hub speaks), one sign-in for both, the tokens in the hub's secret store. It needs the next
subtask: OAuth with a pre-registered client (the client id and secret as secrets; PKCE; a
loopback redirect served by the hub, with "paste the final address" for a hub without a
browser; refresh on expiry, a "sign in again" problem when the refresh fails), and form
elicitation mapped to the overlay.

**What the user would do** (once that subtask is built, and only with their separate yes):

1. In the Google Cloud console, open Personal mode onboarding for a **Desktop app** client;
   create a project, name the client, keep "Use this client for an AI-powered agent" ticked,
   accept the policy, copy the client id and secret (5–10 minutes).
2. On the hub: `openshrimp secret set mcp/google/client-id` and `… mcp/google/client-secret`
   (pasted at the prompt).
3. `openshrimp connection add gmail --url https://gmailmcp.googleapis.com/mcp/v1 --oauth google`
   and the same for `calendar` (the flags are the next subtask's to decide).
4. `openshrimp connection login gmail`: open the address it prints, sign in, allow the scopes;
   on a hub without a browser, paste the final address back into the CLI. Calendar shares the
   grant.
5. `openshrimp connection tools gmail`: reading runs, sending asks; flip what they want.

**A fallback that works with today's build** (no OAuth), if the first route stalls: the
calendar's secret iCal address for a read-only "next event" (an app), and mail later.

## Sources

- [MCP 2026-07-28 changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)
  and [lifecycle, backward compatibility](https://modelcontextprotocol.io/specification/2026-07-28/basic/lifecycle)
- [Configure the Gmail MCP server](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server)
  and [its reference](https://developers.google.com/workspace/gmail/api/reference/mcp)
- [Configure the Google Calendar MCP server](https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server)
- [workspace-mcp](https://github.com/taylorwilsdon/google_workspace_mcp) and
  [its releases on PyPI](https://pypi.org/project/workspace-mcp/)
- [Add Gmail to another email client](https://support.google.com/mail/answer/7126229) (IMAP,
  app passwords)
- [Sync your calendar with computer programs](https://support.google.com/calendar/answer/37648)
  (the secret address)
