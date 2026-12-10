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

> **Amended 2026-12-10 (#127, the store as built):** what was learned and decided while building
> the interface, the encrypted file and `systemd-creds`. How to use it:
> [agents/hub.md](../agents/hub.md#secrets-openshrimp-secret).
>
> - **`systemd-creds` for a user service** needs **systemd 256 or newer**: `--user` (user-scoped
>   credentials) asks the system's `io.systemd.Credentials` service, which authorises by the
>   caller's user id, so it needs no polkit, no user manager and no session bus. The key is the
>   machine's host key (`/var/lib/systemd/credential.secret`, root only, made by systemd on the
>   first use) with the user's id mixed in, so the hub never holds it. Below 256 only root can
>   use `systemd-creds`, and the hub falls back to the encrypted file; to get a root-held key
>   there, run the hub as a system service and hand it the file's key with
>   `LoadCredentialEncrypted=` (the hub reads `$CREDENTIALS_DIRECTORY/openshrimp-secrets.key`).
> - **No TPM in user scope:** systemd (260 checked) refuses `--with-key=tpm2` and `null` for
>   user-scoped credentials ("not available in --uid= scoped mode"). So "bound to the TPM where
>   there is one" holds for a system service only (`LoadCredentialEncrypted=` with a TPM-bound
>   credential); a user service gets the host key, TPM or not. The hub says "host key".
> - **Measured on the user's kind of machine** (a NixOS VM, systemd 260, no TPM:
>   `systemd-analyze has-tpm2` says `partial`, no firmware or driver): user-scoped encrypt and
>   decrypt work for an unprivileged user (about 20 ms each); a wrong name is refused ("Name in
>   credential doesn't match expectations"), a damaged one too ("Bad credential format"), and
>   plain `systemd-creds encrypt` without `--user` is refused (PermissionDenied). The hub there
>   picks `systemd-creds, host key`.
> - **One document per backend** in the config dir (`secrets.creds.json`,
>   `secrets.enc.json`; JSON, mode 0600, replaced atomically under a lock file): names in the
>   clear (they are not secret; `secret list` shows them), each value sealed alone with its name
>   bound in (systemd's credential name; the AES-GCM associated data with a version byte), so a
>   value moved to another name does not open. The file's key id (a hash) is kept in its
>   document, so a wrong key is named as such and is never used to write over the old secrets.
> - **Choosing:** a setting (`--secrets`, `OPENSHRIMP_SECRETS`) wins; else the backend that
>   holds secrets (the hub and the CLI agree without a setting, and a stronger backend that
>   appears later moves nothing by surprise: that is `secret migrate`); else the strongest here.
>   A hub whose store can't open still starts and says why (nothing needs the store yet).
> - **The encrypted file's default key** is `~/.local/state/openshrimp/secrets.key` (the XDG
>   state dir: apart from the config dir, not backed up or synced with it by default), made
>   0600 on the first secret. The hub says plainly that it protects a copy of the config dir,
>   not someone who can read the whole home directory. A key file inside the config dir, or one
>   others may read, is refused. No passphrase, so no KDF.
> - **Values in memory:** decrypted on use, never cached by the store. The redaction that the
>   hub log, the brain log and an agent's stderr pass through knows every value this process
>   has read or written (8 characters or more), so those values stay in the process's memory
>   for its life; a process that can read the hub's memory has them anyway.
> - **Decided: no export format.** Moving between backends on one machine is
>   `secret migrate` (no value printed). Moving a hub to another machine means entering the
>   secrets again (`secret set`), or, for the encrypted file, copying the document together
>   with its key file by hand. An export would be plaintext or need a passphrase and a KDF,
>   and a store that does not travel is the point of the host key. Revisit when a hub really
>   moves (a phone as controller).
> - **Open, with a reason: key rotation.** The host key is systemd's (replacing
>   `credential.secret` makes every credential on the machine unreadable; systemd has no
>   rotation either). For the encrypted file, `secret rotate-key` (re-seal everything under a
>   new key, under the lock) is small and comes when someone needs it; until then rotating is
>   `secret migrate systemd-creds`, removing the key file, and `secret migrate file`. Rotating
>   the secrets themselves (OAuth refresh) is the MCP client's job.
