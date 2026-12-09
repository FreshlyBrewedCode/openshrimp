# 0013: The secret store: one interface, the strongest backend per platform

- Status: accepted (2026-12-09), the user's decision when planning Iteration 3. Extends the
  "Secrets" part of [ADR 0008](0008-integrations-plugins-and-secrets.md).

## Context

ADR 0008 decided that credentials for the servers the hub connects to live in the hub,
encrypted at rest, with the key in the OS keychain or, without one, in a key file kept apart.
Iteration 3 makes this real: the hub becomes an MCP proxy (Gmail and a calendar first), and a
brain may run on an API key ([ADR 0012](0012-the-brain-over-acp.md)). These are the first
credentials the hub must _use_, so they cannot be hashed like its bearer tokens.

The user asked how to get the best protection on each platform a hub runs on: a MacBook, a
home server, a VM. "The OS keychain" does not answer that alone: a hub running as a background
service often finds no unlocked keyring, and a server has none.

## Decision

- **One secret-store interface on the hub** (get, set, list names, remove). Everything that
  holds a credential goes through it; nothing else in the hub writes one to disk.
- **A backend per platform.** The hub picks the **strongest one available** and **says which
  at setup** (and in its status), so the user knows what protects their secrets:
  - **macOS:** the Keychain.
  - **Linux desktop:** the Secret Service (GNOME Keyring, KWallet).
  - **A server with systemd:** `systemd-creds`, bound to the TPM where there is one, otherwise
    to the host key.
  - **Docker and everything else:** an encrypted file whose key comes from outside it (an
    environment variable, a mounted file, a key file in a different directory, never next to
    the data).
- **This iteration builds** the interface, the **encrypted file**, and **`systemd-creds` in
  host-key mode** (today's hub runs on a Linux VM, likely without a TPM). The other backends
  come when a hub runs where they are.
- Unchanged from ADR 0008: the device holds none of these secrets; the apps' sandbox never
  sees one (the hub adds it to the outgoing call); the real fence is the grants.

## Consequences

- Setup has one more line to show ("Secrets: systemd-creds, host key"), and the PWA shows it
  too.
- Moving a hub to another machine needs a re-entry or an export of its secrets: a host-bound
  or TPM-bound store does not travel, by design.
- Host-key mode protects against a copy of the data (a backup, a synced folder), not against
  someone with root on the machine; a TPM adds protection against a copied disk.
- An encrypted file is only as strong as where its key lives; the setup says that too.
- Open: the format of an export (if any), and how a key is rotated.
