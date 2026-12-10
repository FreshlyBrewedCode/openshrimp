# 0014: The phone app and the hub: how it reaches the hub, proves who it is, and what it may do

- Status: **proposed (2026-12-10).** Nothing here is decided by the user yet. Each part ends in a
  recommendation; the questions that are the user's call are listed at the end, each with one.
  Part of epic [#105](https://github.com/FreshlyBrewedCode/openshrimp/issues/105) (the PWA shell),
  in the language of design round 6 ([#106](https://github.com/FreshlyBrewedCode/openshrimp/issues/106),
  draft PR #112). Builds on [ADR 0003](0003-device-protocol-and-controller.md) (the controller is
  a role), [ADR 0009](0009-device-identity-and-pairing.md) and
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (keys, pairing, the encrypted link),
  [ADR 0008](0008-integrations-plugins-and-secrets.md) (connections and approvals),
  [ADR 0012](0012-the-brain-over-acp.md) (the brain's roles) and
  [ADR 0013](0013-the-secret-store.md) (the secret store). Where this ADR describes the hub "as
  built", it means the chain on top of #129 (#121, #125, #127, #129 and the review fixes in
  #135), which is not on `main` yet.

## In short

The phone app is a **paired peer of the hub, like a shrimp, of a different kind: an owner.** It
is served by the hub over **HTTPS** (a tailnet name first), it has its **own key** made in the
browser and never shown to a script, it is enrolled by **`openshrimp phone`**, which prints a QR
code and a link that work once, and it talks to the hub **inside the same Noise link** the
shrimps use, with a second vocabulary of messages for the owner. It may do the everyday things
an owner does from a sofa (pair a shrimp, add a connection and sign in, set approvals, answer
asks, pick a model); anything that **widens** what acts on your behalf still needs a **Yes on a
shrimp**; anything that **runs a program on the hub or makes a new credential** stays at the
hub's shell.

## What you will do, and what it protects you from

_For someone who has never heard of a tailnet, a PWA or Noise._

**The first time.** On the computer that runs your hub you type `openshrimp phone`. It shows a
QR code and a link. You point your phone's camera at the QR code and open the link. The
OpenShrimp app opens in the phone's browser; on an iPhone it first asks you to add it to your
Home Screen and open it from there, then to scan the same code once more inside the app. A
moment later the phone says "Paired with Home hub" and the code on the computer stops working.
From then on you open OpenShrimp from your Home Screen like any app: at home, on the train,
anywhere your phone can reach the hub.

**Every day.** The app opens on what needs you (an orange pane per question) and your shrimps'
screens, live. From there you pair a new shrimp (scan the code it shows), add a connection
("Mail") and sign in to it, choose which of its tools may run without asking, answer a question
your shrimp is asking, and change the brain's model.

**Two things it will not do.** Letting a tool run without asking (or giving an app more power)
is something you start on the phone but **confirm on your shrimp**: the phone shows "Say Yes on
your shrimp". And adding a program for the hub to run, or making a key for another program,
happens at the hub's computer.

**Losing the phone, or a new phone.** On the hub's computer: `openshrimp device list` shows your
shrimps and your phones; `openshrimp device remove phone` locks that phone out at once. A new
phone is another `openshrimp phone`. If your phone's browser ever forgets the app's data, the app
says so, and you run `openshrimp phone` again.

**What you need.** The phone must reach the hub by a **secure address** (one starting with
`https://`). If you already use Tailscale, `openshrimp phone` offers to set that up. If you
don't, this is the one step that is not yet easy: see "Reaching the hub" for what works today
and what comes later.

**What this protects you from:**

- **Someone on your Wi-Fi or on the train's Wi-Fi** cannot read what the app shows or sends
  (your screens, a code you type, a password you enter): it travels encrypted twice, by HTTPS
  and by the link inside it.
- **Someone who learns the address of your hub** cannot use the app: without a phone you paired,
  they see a page that says "This phone isn't paired" and nothing else.
- **A copy of the enrolment link** (a screenshot, a shoulder) is worthless after ten minutes or
  after your phone used it, whichever comes first.
- **A web page or another app on your phone** cannot read the app's key: the browser keeps it
  and lets the app use it, not see it.
- **Not covered:** someone who holds your unlocked phone can use the app until you remove the
  phone on the hub. Someone with an account on the hub's computer can do everything, as before.
  Whoever runs the HTTPS name (Tailscale, or your own proxy) could serve a changed app; the link
  inside protects what the app sends, not the app's own code (see 1).

## Context

The phone is in the architecture from the start: "the place where the hub is set up (connecting
MCP servers, signing in, grants, paired devices, the list of apps). A PWA served by the hub
first; an Expo app later" ([architecture](../architecture.md), ADR 0003). Iteration 3 builds a
**PWA shell only as far as pairing, connection setup and sign-in need** (epic #105), in the
language round 6 chose (A · Ember refined: a home stack, the orange panes for asks, Runs | Asks
per tool, "Connections").

Nothing says yet how a phone reaches the hub securely or how the hub knows the phone is its
owner's. What exists:

- **The hub binds 127.0.0.1 only.** Every request must name a loopback host, and a browser's
  request must come from a loopback origin. `--allow-host <name>` adds exact names for a proxy
  on the same machine (`tailscale serve`); the hub still binds loopback. `--lan` adds a second
  listener for `/device` alone, for paired devices.
- **"From this machine"** is a loopback `Host` and none of a proxy's headers (#135): a proxy may
  pass on a `Host` its client chose.
- **Three kinds of credential:** bearer **tokens** with grants for harnesses (`tokens.json`,
  hashed); the hub's **local key** (`<data dir>/brain/say.key`, 0600, new at every start) for
  the CLI on this machine (`say`, `say --yes`, `device pair`); and **device keys** (Ed25519,
  public halves in `devices.json`) for shrimps and simulators, signed over the handshake hash
  of the encrypted link (protocol version 3, #121).
- **The simulator in a browser already pairs like a board** (#125): its seed and the hub's pinned
  key live in `localStorage`, it runs `shrimp-link` as WebAssembly, speaks `NK` to the pinned
  key, and behind `--allow-host` on a tailnet name it is "a paired device on an encrypted link".
- **Who can do what today** (PR #135, no `--dev`, no `--remote-talk`): the CLI (local key) and a
  paired version 3 device (board or simulator, on loopback, the LAN or a tailnet page) may say a
  sentence, send audio, say Yes to a hub approval and Yes to an outside action. Only the CLI may
  open a pairing window. An unpaired tailnet page sees the pairing screen and nothing else. A
  token holder gets its grants and a No, never a Yes.
- **"A Yes for an outside action"** (a connection's tool, loosening a setting) counts only from
  the local key and from a device on an encrypted, paired link (`mayApproveOutside`, #129).
  **The user decided** (round 6 review, #106): tightening a tool applies at once; loosening it
  needs a Yes on a shrimp, and **the phone may not confirm it instead**.
- **ADR 0010's open precondition:** "The PWA flows wait for a confidential PWA ↔ hub link." A
  code or a QR secret typed or scanned on the phone travels to the hub; on plain HTTP a listener
  would read it and win the attempt.
- **Round 6 assumed** a command, drawn as `openshrimp phone`, that prints an encrypted address as
  a QR code and a link "with a code in it that works once, for ten minutes". It does not exist.
- **Sign-in to connections** (#137, next): OAuth with PKCE and a pre-registered client; the
  redirect lands on the hub's loopback address, and a hub without a browser takes the final
  address pasted back. The Gmail research recommends Google's remote MCP servers with a client
  the user creates; its "Desktop app" type redirects only to a loopback address.

The user's setup today: the hub runs as a service on a Linux VM and is served on **a tailnet
HTTPS name** by `tailscale serve` with `--allow-host`.

### What the platforms allow (checked 2026-12-10)

| Fact                                                                                                                                                                                                                                                        | What it decides                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Secure contexts:** a page is secure over HTTPS or from a loopback address; a plain `http://` LAN address is not ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/Secure_contexts)).                                                           | Everything below that needs one is missing on `http://192.0.2.10:7970`.           |
| **The camera** (`getUserMedia`) needs a secure context in Chrome (since 74), Firefox (since 68) and Safari ([caniuse](https://caniuse.com/mdn-api_mediadevices_getusermedia_secure_context_required)).                                                      | No in-app QR scan over plain HTTP.                                                |
| **Service workers** may only be registered by secure contexts ([Secure Contexts](https://www.w3.org/TR/SECURE-CONTEXTS/)).                                                                                                                                  | No offline shell, no update control, no Web Push over plain HTTP.                 |
| **`crypto.subtle`** is for secure contexts only (undefined, or failing in Chrome); `crypto.getRandomValues` works anywhere ([MDN, SubtleCrypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto)).                                            | A non-extractable key needs HTTPS. The WebAssembly link alone would still run.    |
| **Ed25519 in WebCrypto:** Safari 17, Firefox 129/130, Chrome 137 ([Chromium intent to ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/T2kriFdjXsg), [caniuse](https://caniuse.com/mdn-api_subtlecrypto_sign_ed25519)).                         | The phone's identity can be a WebCrypto Ed25519 key the page cannot read.         |
| **A `CryptoKey` is serializable** and kept in IndexedDB without exposing its key material ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto)).                                                                                           | The key survives restarts without ever being a string in storage.                 |
| **iOS: a Home Screen web app has its own storage**, not shared with Safari, by design ([WebKit bug 181849](https://bugs.webkit.org/show_bug.cgi?id=181849), [web.dev](https://web.dev/articles/storage-for-the-web)).                                       | Enrol **inside** the installed app on iOS, or the key stays behind in Safari.     |
| **iOS: the 7-day limit on script-writable storage** does not apply to Home Screen web apps (their own counter of days of use); since Safari 17 they have the browser's quota ([WebKit, storage policy](https://webkit.org/?p=14403)).                       | Installed, the key lasts; in a Safari tab it can be deleted after a week unused.  |
| **`navigator.storage.persist()`** in Safari is granted by heuristics, one of which is running as a Home Screen app ([WebKit](https://webkit.org/?p=14403)); a 2024 report on WebKit's tracker says it always answered `false`.                              | Ask for it, but plan for losing the key (re-enrolment).                           |
| **BarcodeDetector** is not usable on iOS Safari (behind a flag at best, broken on 18) ([caniuse](https://caniuse.com/mdn-api_barcodedetector)).                                                                                                             | The in-app scanner needs a QR decoder of its own (a WebAssembly ZXing port).      |
| **Web Push on iOS** (16.4+) only for web apps added to the Home Screen with a manifest, delivered through Apple's push service ([WebKit](https://webkit.org/?p=13878)).                                                                                     | Push is possible later, but through Apple's or Google's servers.                  |
| **`tailscale serve` HTTPS** needs MagicDNS and HTTPS turned on for the tailnet; certificates come from Let's Encrypt, and **machine names are published in the Certificate Transparency logs** ([Tailscale](https://tailscale.com/kb/1153/enabling-https)). | The default works away from home; the hub's machine name becomes public.          |
| **A private CA on iOS** needs a profile installed and then "full trust" switched on in Settings › General › About › Certificate Trust Settings ([Apple](https://support.apple.com/102390)).                                                                 | Possible, not approachable: an expert's path.                                     |
| **Chrome's Local Network Access** prompt (Chrome 142) lets a public HTTPS page reach a private IP after the user allows it, exempt from mixed content for `fetch` ([Chrome](https://developer.chrome.com/blog/local-network-access)).                       | A hosted app talking to a LAN hub would need our cloud page and Chrome. Rejected. |
| **Google OAuth redirect URIs:** HTTPS, a host under a public top-level domain, no raw IPs; loopback exempt ([Google](https://support.google.com/cloud/answer/15549257)).                                                                                    | A web-type client could redirect to the hub's tailnet name; a Desktop one cannot. |
| **MCP authorization** prefers Client ID Metadata Documents, with dynamic registration as a fallback and a pre-registered client last ([MCP](https://modelcontextprotocol.io/specification/latest/basic/authorization/client-registration)).                 | Where a server takes CIMD or registration, the hub chooses its own redirect.      |

### How others solve "a phone reaches a box at home"

- **Home Assistant:** a web frontend over plain HTTP on the LAN by default, and native companion
  apps; remote access through its paid cloud relay or the user's own domain and certificate. Each
  client signs in and gets a refresh token it keeps until revoked
  ([auth API](https://developers.home-assistant.io/docs/auth_api)). Plain HTTP works there
  because its native apps do not need a secure context and its web UI accepts the risk.
- **Syncthing:** the GUI listens on loopback; HTTPS with a self-signed certificate is an option,
  and browsers warn about it; people reach it remotely through an SSH tunnel or a proxy with a
  real certificate ([forum](https://forum.syncthing.net/t/guide-for-accessing-webui-via-https/13013)).
- **Plex:** a wildcard certificate per server under `*.<hash>.plex.direct`, and Plex's own DNS
  resolves names that encode the LAN address, so a browser gets HTTPS to a box on the LAN
  ([Filippo Valsorda](https://words.filippo.io/how-plex-is-doing-https-for-all-its-users/)). It
  needs a company running DNS and a CA agreement: a cloud, which we do not run.
- **ESPHome:** a native API inside Noise (the suite ADR 0010 chose), used by native clients.

The pattern: plain HTTP on the LAN where native apps carry the weight; HTTPS through a name
someone else runs (a cloud relay, a VPN's name, a company's DNS) for browsers; self-signed
certificates for experts only. Nobody has a zero-setup HTTPS for a browser on a LAN without a
service on the internet.

## Decision (proposed)

### 1. Reaching the hub from a phone

**The cases.**

| Where the hub runs                    | The phone is …  | What works                                                                                                                    |
| ------------------------------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| A laptop, the browser on the same one | the laptop      | `http://127.0.0.1:<port>`: loopback is a secure context. The app works there with no setup (enrolled like a phone).           |
| A laptop, a home server or a VM       | on the same LAN | needs an HTTPS name the phone trusts (below). Plain `http://<LAN address>` lacks the camera, the service worker, WebCrypto.   |
| The same                              | away from home  | only a name that reaches home: a tailnet, or the user's own domain with a proxy. A LAN-only answer does not work here at all. |
| A VM                                  | either          | as a home server: Tailscale in the VM, or on the host with a forward; the hub still binds loopback in the VM.                 |

**The options.**

- **A. HTTPS on a tailnet name** (`tailscale serve` → `127.0.0.1:<port>`, `--allow-host <name>`).
  The user's setup today. A real certificate, so every browser feature works; it works at home
  and away; nothing to open on the router. Costs: an account with a VPN provider and its app on
  the phone (Headscale is the self-hosted alternative); HTTPS must be switched on for the tailnet;
  the machine's name goes into the public Certificate Transparency logs; the proxy (on the same
  machine) ends TLS.
- **B. Plain HTTP on the LAN** (`http://<LAN address>:<port>`). Works for someone with no VPN,
  on the LAN only. What breaks: the in-app camera (only a photo through a file input remains),
  the service worker (no install that works offline, no updates we control, no push),
  `crypto.subtle` (no non-extractable key; the key would be bytes in storage). What leaks: a
  passive listener reads everything unless a link runs inside (D). What no inner link fixes:
  **the app's own code arrives in clear**, so anyone active on the LAN (A2 in ADR 0010) can
  serve a changed app that uses the phone's key while it is open: approve, change, read.
- **C. A self-signed or locally-issued certificate** (the hub makes a small CA, the phone
  installs it). Works on the LAN with every browser feature, after: downloading a profile,
  installing it, and switching on full trust in a settings page three levels deep on iOS;
  installing a CA certificate on Android. A CA on the phone can sign for _any_ name, so its key
  must never leave the hub. Not approachable; an expert's path. Names: an mDNS `.local` name
  works in a local CA's certificate (no public CA issues one), but whether every phone resolves
  `.local` reliably is not verified here.
- **D. Our own Noise channel from the page to the hub, inside whatever transport there is.** The
  simulator already does this from a browser with the shared WebAssembly crate. The phone would
  be "a paired peer" on that same link. **What it gives:** confidentiality and authentication
  end to end to the hub process, whoever ends TLS (a proxy on another machine, a relay later);
  the hub's key pinned at enrolment, so a wrong hub is caught even if a name is taken over; one
  identity and one sign-in for shrimps, phones and later a native app; the same messages over
  Bluetooth or in pocket mode. **What it costs:** an RPC of our own over a WebSocket (ids,
  errors, versions) instead of plain HTTP requests; 71 KB gzipped of WebAssembly (already built);
  about 0.3 ms per handshake in Chromium. **What it does not give:** the page's code still
  arrives over the transport, so over plain HTTP an active attacker replaces the code and D
  protects nothing; and none of the secure-context features come back.

**Recommendation: A by default, D always inside it, the loopback case for free, C as a
documented expert path, B refused for the phone app.**

- The phone app is **served only over HTTPS or on loopback.** A page that finds itself
  insecure (`window.isSecureContext` false) shows one screen: "This address isn't secure. Open
  OpenShrimp through the address `openshrimp phone` gives you." and does not enrol.
- **Inside, always the link (D).** The page's transport security (TLS) and its identity (the
  link) are independent: a proxy that ends TLS elsewhere, a relay or Bluetooth later change
  nothing above the link.
- **`openshrimp phone` knows the address.** A setting `serve --public-url https://<name>` (env
  `OPENSHRIMP_PUBLIC_URL`; it implies `--allow-host <name>`), or, with exactly one
  `--allow-host`, `https://<that name>`. Without one, and **with Tailscale installed and HTTPS
  on for the tailnet**, it offers: "Serve this hub on your tailnet at https://… ? [Y/n]" and runs
  `tailscale serve` for the hub's port (shown first, stopped by `openshrimp phone --stop-serving`),
  and saves the setting. Without Tailscale it says plainly what is needed, with one link to a
  guide (A step by step; C for experts).
- **Honest about principle 8.** For someone who has never heard of a tailnet, A is one app to
  install and one account, and that is the easiest secure path a **browser** allows today; there
  is no zero-setup HTTPS on a LAN without a service on the internet (Plex's answer is such a
  service). The real answer for them is the **native app** (Expo, later; ADR 0003): it has no
  secure-context rules, ships its code from the store, and speaks the same link (D) over plain
  `ws://` on the LAN listener, so it reaches a hub at home with no certificate at all. This ADR
  keeps that path open (sections 2 and 4) and does not build it.
- **Funnel-style public exposure** (`tailscale funnel`, a public proxy) is not recommended and not
  offered: the app would be fenced by the link, but the hub's HTTP surface would face the
  internet.

### 2. Pairing the phone with the hub: the owner's credential

**The options.**

- **A bearer token** in the link (`#token=…`), kept in `localStorage`, sent as `Authorization`
  on every request. Simple and familiar (Home Assistant's refresh tokens are this shape). But the
  token is a string any script on the origin can read and send elsewhere; it protects nothing by
  itself without HTTPS; it is bound to no channel; it does not carry to Bluetooth or pocket mode;
  and it would be a fourth kind of credential next to tokens, the local key and device keys.
- **A passkey** (WebAuthn, the hub as relying party). Strong, synced across the owner's devices,
  survives a browser's storage being cleared, and can ask for Face ID. But the relying party is
  the **domain**: rename the tailnet name or move to another address and every passkey is gone;
  no IP addresses; a native app needs associated domains; and a passkey proves who signs a
  request, not who is at the other end of the link. Worth it later as a **second factor** for
  sensitive Yeses (open question 6), not as the identity.
- **A paired peer with its own key**, enrolled through the pairing core of ADR 0010.
  **Recommended.** The phone is one more entry in `devices.json`, of kind `phone`, signing over
  the link's handshake hash like a shrimp. One identity scheme, one sign-in, one revocation.

**The phone's key.** An Ed25519 key pair made with WebCrypto, `extractable: false`, kept as a
`CryptoKey` in IndexedDB. The page can sign with it; no script can read it. This fits the link
as built: in `NK` the client has **no static Noise key** (only ephemeral ones inside the
WebAssembly crate), and the device proves its identity by an **Ed25519 signature over `h`** in
`hello` (the 110-byte payload, ADR 0010 section 1). So the crate builds the payload, WebCrypto
signs it, the crate sends it. The one change: `shrimp-link-wasm` exposes "the payload to sign"
and "a `hello` with this signature" next to today's `sign(seed, …)`. Where WebCrypto Ed25519 is
missing (Chrome before 137), the app refuses with "Update your browser" rather than fall back to
a seed in storage. The simulator keeps its seed in `localStorage`, as a development tool may.

**Enrolment: `openshrimp phone`.**

1. On the hub's machine (the local key over loopback, as `device pair`): `openshrimp phone`
   opens a **phone window**: **ten minutes, one phone, one use**, one window at a time (a
   shrimp's pairing window may be open next to it). It draws a **128-bit secret** from the
   hub's random source.
2. It prints a QR code and the link `https://<name>/#join=<secret, base64url>&hub=<hub id>`.
   The secret is in the **fragment**: browsers never send it in a request, so it is in no
   proxy's log and no `Referer`. The app reads it, then removes it from the address bar
   (`history.replaceState`). The hub logs the window, never the secret.
3. The app opens `wss://<name>/device?v=3` in **pair mode** (`NX`) and runs the **same SPAKE2
   and key confirmation** as a shrimp's QR path, with the password `join:` followed by the
   secret (the prefix keeps it apart from `code:` and `qr:`). The roles turn around (the hub drew
   the secret, the phone brings it), which SPAKE2 does not mind. Then the phone sends `pair` with
   its public key and the signature over `h` (WebCrypto), and **pins the hub's id and link key**
   (IndexedDB) after checking the hub's mac.
4. The core writes the entry with **`kind: "phone"`, set by the window, never claimed by the
   phone** (a key paired through a shrimp window cannot become a phone, and the reverse). Name:
   asked by the CLI (`Name it [phone]:`), then `phone-2`, …. `via: "join"`.
5. The command ends: `Paired: phone (21fe-31df-a154)`. The window closes after a pairing, after
   ten minutes, after **three** failed attempts, or on Ctrl-C.

A guessed secret has 2⁻¹²⁸ per attempt; the attempt limit is only against noise. A
**screenshot** of the QR code is the main risk: one use and ten minutes bound it, and the
command shows which phone used it.

**The pairing core's seams carry this** (ADR 0010 section 2, settled in #125): a flow supplies
the secret and the name; here the flow is "the hub's own drawn secret" and the name comes from
the CLI. The transport is the same `secure-link.ts`. No new cryptography.

**iOS: enrol inside the installed app.** A Home Screen web app has storage of its own, so a key
made in a Safari tab would stay behind in Safari. So:

- Opened in **Safari on iOS, not installed** (`display-mode: standalone` false): the page does
  not enrol. It says "Add OpenShrimp to your Home Screen, open it there, and scan the code
  again", with the Share-sheet steps drawn. The window stays open.
- **The installed app's first run** has "Scan the code on your computer" (the in-app camera and a
  WebAssembly QR decoder, BarcodeDetector where there is one) and "Paste the link" as a fallback.
  It reads the same `#join=` link.
- **Android and desktop:** the installed app shares the browser's storage for the origin (to be
  verified on a real phone, task 1), so enrolling in the tab is fine and "Install" can come
  after.

**When the browser forgets.** The app asks for persistent storage (`navigator.storage.persist()`)
after enrolment. If the key is gone anyway (storage cleared, the app removed, a new phone), the
app shows its first run with "This phone isn't paired. Run `openshrimp phone` on your hub's
computer." The old entry stays in `device list` with its last-seen time (as a simulator's does);
remove it there. The hub's pin lost but the key kept cannot happen in practice (both live in the
same IndexedDB database).

**Several phones:** each has its own key and entry; nothing limits the number. A phone shared by
two people is one phone.

**Revoking.** Phones are in **the same list as shrimps, as a kind**: `openshrimp device list`
gains a column (`shrimp`, `simulator`, `phone`), and `device remove <name>` works on all of them
(a running hub closes the link at once; the phone gets `not-paired` and returns to its first
run). The phone app shows the same list (Settings › Phones) and may remove a phone or a shrimp,
since removing only narrows. "Forget this hub" on the phone sends `unpair` and clears its
storage. One list keeps one answer to "what can reach my hub?"

### 3. What a paired phone may do, and what it may not

**The rule** (proposed): the phone is the owner's remote for everyday changes. **What narrows
applies at once. What widens standing power needs a Yes on a shrimp. What runs a program on the
hub, or makes a new credential, stays at the hub's shell.**

| Action                                                                                        | A paired phone                                                   | Why                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| See the shrimps' screens, live; the asks; the apps; the connections; the settings             | **yes**                                                          | the owner's view. The scene can hold private content, which is why only a paired phone sees it.                                                                                         |
| Answer an ordinary ask (an agent's question, an app's ask)                                    | **yes**: whichever of phone and shrimp answers first counts      | round 6 drew it; an answer names the ask, so a late one never answers a newer one.                                                                                                      |
| Yes to **a single outside action** (a connection's tool that asks), or a hub approval         | **proposed yes** (open question 1)                               | an authenticated, confidential link to a key the owner enrolled is what makes a shrimp's Yes count (#129); the phone has the same. Below: what speaks against it.                       |
| No to anything                                                                                | **yes**                                                          | a No only narrows.                                                                                                                                                                      |
| **Loosen** a tool (asks → runs); approve an app's new grants                                  | **start it only**; the Yes is **on a shrimp**                    | the user's decision (#106). The row turns orange: "Still asks. Say Yes on your shrimp to let it run." Setting it back drops the request.                                                |
| Tighten a tool (runs → asks); pause an app; remove a connection, a shrimp or a phone          | **yes**, at once                                                 | narrows.                                                                                                                                                                                |
| Resume a paused app                                                                           | **yes**, to the grants it had                                    | restores what was approved; new grants are loosening.                                                                                                                                   |
| Open a pairing window for a shrimp, relay its QR secret or typed code, name it                | **yes**                                                          | ADR 0010's PWA flows. Their precondition (a confidential link) is met by HTTPS and the link. The hub writes `devices.json` for this flow (task 4).                                      |
| Add a connection over **HTTP** (a remote server, an address and maybe a secret)               | **yes**; its tools start as "reading runs, changing asks"        | the default is safe (#129); letting changing tools run is loosening.                                                                                                                    |
| Add a **stdio** connection (a program the hub runs)                                           | **no**: the hub's shell                                          | it runs a program of the phone's choosing as the hub's user, with secrets in its environment.                                                                                           |
| Sign in to a connection (OAuth), sign out                                                     | **yes**                                                          | below: where the redirect lands.                                                                                                                                                        |
| Enter a secret (a client id and secret, a token, an API key)                                  | **yes, write-only**, no echo                                     | the hub never sends a value back to anyone (ADR 0013); a field shows "set" or "missing", never the value.                                                                               |
| Change provider and model per role                                                            | **yes, among those set up at the hub**                           | choosing among known brains and their models. A new ACP command, or a new API address (where your words go), is set at the shell (it runs a program, or sends your text somewhere new). |
| Read the brain log                                                                            | **yes**, paged, not cached on the phone                          | the owner's record of what the brain saw and did. It holds everything (mail content included), so the app keeps it in memory only.                                                      |
| Talk to the brain from the phone                                                              | later (round 6: "later, beyond this round"); it would be allowed | a paired device on an encrypted link may talk today.                                                                                                                                    |
| Enrol another phone; create or revoke a token for a harness; `--lan`, `--allow-host`, `--dev` | **no**: the hub's shell                                          | new credentials and what listens where are the most powerful acts; later perhaps from a phone with a Yes on a shrimp.                                                                   |

**A single outside action on the phone: for and against.** The driver leans to yes: a paired
phone on an authenticated, confidential link is as good as a paired shrimp, the round drew it
(the mail in full on the phone, Yes on the right), and a shrimp is not always at hand. What
speaks against it:

- **The phone renders untrusted content.** The ask on the phone shows the mail itself; the shrimp
  draws only validated widgets (principle 3). A flaw in how the app shows that content (script
  in a mail, a crafted link) could press Yes from inside the page. Mitigation: untrusted content
  is text only (no HTML, no remote images, no links that act), under a strict Content Security
  Policy (section 5).
- **One device for both steps.** The same phone may ask the brain to act (later, by talking) and
  confirm it. The shrimp as a separate thing you press is a second factor of sorts, which the
  user kept for loosening.
- **The page's code arrives over the transport.** Whoever controls the HTTPS name (the VPN's
  coordination server, a proxy) could serve a page that says Yes. A shrimp's firmware is flashed
  once. This is A's residual risk, and it applies to everything the phone may do, not just this.
- **A Yes under a thumb.** The round answered this already: a pane that arrives has no Yes of its
  own; the ask opens first.

**Recommendation: yes for a single outside action and for hub approvals,** with: the phone
paired and on the link; the Yes naming the question (as the API's Yes does); untrusted content
as text under the CSP; an audit line that names the phone (`asked, yes (phone "phone")`);
loosening stays shrimp-only as decided. It is the user's call (open question 1).

**A gap in "the phone may not confirm loosening".** A browser on the phone can pair **as a
simulator** (the lab, `/lab/`), and a paired simulator counts as "a paired shrimp on an encrypted
link" (#135, finding 9). The hub cannot tell a board from a browser: `device`, `profile` and
`firmware` in `pair` are claims. So the rule fences the phone app's own key, not the phone as a
piece of glass. Recommended: say so in the docs, and add a per-device switch "may confirm
loosening" (on for boards paired by code at the CLI, off for simulators by default) when the
lab is served beyond loopback (open question 4).

**Signing in from a phone** (on top of #137). The phone asks the hub to start a login; the hub
holds the PKCE verifier and the `state`, and gives the phone the authorization address; the phone
opens it in the browser (iOS: an in-app Safari sheet); the provider redirects to the hub's
redirect URI. Where it lands:

- **The hub's HTTPS name** (`https://<name>/oauth/callback`) whenever the client allows it: a
  server that takes a Client ID Metadata Document or dynamic registration (the hub names its own
  redirect), or a pre-registered **web-type** client the user registered with that address
  (Google's rules allow an HTTPS host under a public top-level domain; tried by nobody here). The
  callback page is the phone app's, the hub finishes the exchange, the app shows "Signed in".
- **Loopback** (`http://127.0.0.1:<port>/oauth/callback`) for a **Desktop-type** client, the
  kind Google's Personal mode makes by default. On the phone that address goes nowhere (the
  phone's own loopback). The app then says: "Your browser couldn't open the last page. Copy its
  address and paste it here", with a paste field. That is #137's pasted-address fallback, moved
  to the phone. The `code` in it is bound to the hub's PKCE verifier, so a copy is useless to
  anyone else.
- **Recommended for the first real connection** (Gmail and Calendar): a **web-type** client with
  the tailnet redirect, so the phone flow has no paste. The walkthrough for the first connection
  says which to create. Fallback: the Desktop client and the paste.

### 4. The API the app uses

**The options.**

- **A second role on the device link** ("owner" messages inside the encrypted link): the phone
  opens `/device?v=3`, signs in with its key, and the hub, seeing a `phone` entry, speaks the
  owner vocabulary to it next to the scene.
- **An HTTP API with the phone's key signing each request** (HTTP Message Signatures, a nonce and
  a time against replay). Familiar, works with any HTTP tool. But its confidentiality is TLS's
  alone; it needs its own replay protection; it has no push from the hub (a second channel for
  asks and live screens); and it does not carry to Bluetooth or pocket mode.
- **MCP** (the hub's MCP server, an owner grant). The settings already exist as tools for the
  brain (`connection_set`). But MCP is shaped for models (tool lists, a model's argument schema),
  not for a UI that wants live state and events; and it would put the owner's power on the bearer
  token surface.

**Recommendation: the owner role on the link.**

- **One endpoint, one sign-in:** `/device?v=3`, `NK` to the pinned key, `hello` with
  `role: "owner"` and the signature over `h`. The hub accepts the role only for a key whose
  entry is `kind: "phone"` (the stored record decides, not the claim), and only device roles for
  the others.
- **The vocabulary** (in `packages/protocol`, Apache-2.0, so others can write their own app):
  requests with an id and one answer each (`ok` or `error` with a code); **events** the hub
  pushes (the scene and the asks, a connection's state, a pairing session's progress, a pending
  loosening). It sees the scene as a shrimp does (compiled widgets, drawn by the core's
  WebAssembly as the lab does) and never presses a shrimp's buttons: an answer is an owner
  request that names the ask.
- **Versioning:** `hello` carries `owner: 1`; the hub answers with the version it speaks.
  Additive changes (new requests, new optional fields) keep the number; a request the hub does
  not know gets `error unknown`, and the app hides that feature. The app and the hub ship
  together, so a mismatch means a stale cached app: it reloads. A native app may lag a version:
  the hub keeps the one before working.
- **The CLI keeps its HTTP API with the local key.** It is on loopback, it is scripts' and
  agents' way in, and rewriting it buys nothing.
- **What the native app reuses** (ADR 0003, later): the same link, the same owner messages and
  the same enrolment (`#join=` read from a scanned QR code or a universal link). Its key lives
  in the Keychain or Keystore (ADR 0013). It can use the LAN listener over plain `ws://` with
  the link inside, since its code comes from the store; the LAN listener then serves the owner
  role too (today it serves `/device` for paired keys only, so this is a small change).
  `shrimp-link` needs a native build or a second implementation checked against the vectors
  (React Native's engine and WebAssembly: not verified, as ADR 0010 says).
- **Pocket mode is not prevented:** when the phone is the hub, the owner messages run in-process
  over a local channel, and the shrimps reach the phone over Bluetooth with the same link. Nothing
  here assumes the owner and the hub are on different machines.

### 5. Serving the app

- **From the hub,** as the lab is today (`static.ts`, read-only files, nothing outside its
  directory), on the same origin as the link, so `connect-src 'self'` is enough and there is no
  cross-origin request. No hosted copy: a page we host would be a cloud, and Chrome's Local
  Network Access, the fragment and the pinned key would all have to cross it.
- **Two bundles, not one.** `packages/app` (the phone app: round 6's language, the owner role)
  and `packages/lab` (the design lab and the simulator: a development tool). They share packages
  (`@openshrimp/protocol`, `@openshrimp/link`, the core's WebAssembly for drawing screens), not a
  bundle. **The app at `/`, the lab at `/lab/`**: people open the hub and get the product.
  `bun run demo` opens `/lab/` (the playtest flow moves by one path).
- **One origin shares storage.** The lab's simulator seed and the phone's key would sit in the
  same origin's storage; a script of the lab could use the phone's key (not read it). So the lab
  is served on a non-loopback name only with `serve --lab` (which `bun run demo` passes), and the
  app keeps its key in an IndexedDB database of its own. Open question 3.
- **A strict Content Security Policy** on the app: scripts and WebAssembly from the hub only
  (`script-src 'self' 'wasm-unsafe-eval'`), no inline script, `connect-src` to its own origin
  (the `wss://` origin named, for older Safari), images from itself and `blob:`, no frames, no
  `base`. It is what keeps untrusted content (a mail in an ask) from acting.
- **Offline and updates.** A service worker caches the app's files (its shell, versioned by the
  hub's version). With no hub in reach the app opens to "Can't reach Home hub" and tries again;
  it keeps **no private data at rest** beyond its key and the pin (no screens, no mail, no brain
  log in the cache). At start it asks the hub for a newer version and moves to it at the next
  quiet moment (never mid-flow). The manifest's `id` is fixed, so an update is the same app.
- **Web Push, later and opt-in:** asks while the app is closed would be the main reason. It goes
  through Apple's or Google's push service (payloads encrypted end to end by the standard, the
  fact and time of a push visible to them), so it is a setting the owner turns on, never a
  default (no cloud is required, principle 7).

### 6. The order to build it in (Iteration 3's shell)

Sizes: **S** about a day, **M** two to four days, **L** a week, for one agent with the gate and
docs.

| #   | Task                                                                                                                                                                                                                                                                                                                                                                                                                                 | Size | After   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ------- |
| 1   | **Spike: a PWA on a tailnet name on a real iPhone and Android phone.** Install; storage of the installed app against the tab; the in-app camera with a WebAssembly QR decoder; a non-extractable Ed25519 key in IndexedDB across restarts and an update; `persist()`; `wss` with `@openshrimp/link`; the `#join=` fragment through the system camera; a web-type OAuth client redirecting to the tailnet name. Verdict on the issue. | S    | —       |
| 2   | **The owner role and enrolment:** `kind` in `devices.json` (rollback-safe, as #125's fields), `device list` with kinds, the phone window in the pairing core (the hub-drawn secret, `join:`), `openshrimp phone` (`--public-url`, the Tailscale offer, the QR in the terminal), the payload-to-sign seam in `shrimp-link-wasm`, the owner `hello` and the first requests and events (status, scene, asks), `not-paired`.             | M    | —       |
| 3   | **The app's shell:** `packages/app` (Vite, React, round 6's tokens in light and dark), the manifest and service worker, the CSP, the hub serving the app at `/` and the lab at `/lab/` (`--lab`), the key store, the first run (the link, the in-app scan, the iOS order), the home stack with live screens and the asks, the insecure-address screen.                                                                               | L    | 1, 2    |
| 4   | **Pairing a shrimp from the phone:** owner requests for the window and the session, a PWA flow in the core (the QR secret and the typed code), the hub writing `devices.json` for it (under a lock, as `connections.json` is), the scanner, the six digits with the system number pad, the hand-over to the shrimp.                                                                                                                  | M    | 3       |
| 5   | **Connections on the phone:** list, add over HTTP, secrets write-only, the tools with Runs \| Asks and the chips, tightening at once, loosening as a pending request the hub turns into an ask on the shrimps, remove.                                                                                                                                                                                                               | M    | 3       |
| 6   | **Signing in from the phone** (on top of #137): the hub's callback on its HTTPS name, the paste fallback, scopes shown first, sign out.                                                                                                                                                                                                                                                                                              | M    | 5, #137 |
| 7   | **Answering asks and approvals on the phone** (after open question 1): by id, first answer counts, the audit names the phone, untrusted detail as text.                                                                                                                                                                                                                                                                              | S    | 3       |
| 8   | **Settings:** the roles (among providers set up at the hub) and models, the secret store's line, Phones and Shrimps with remove.                                                                                                                                                                                                                                                                                                     | S    | 3       |

Tasks 4 to 8 can run in parallel once 3 is in. **What can wait:** the brain log on the phone (S),
talking from the phone, Web Push, enrolling a phone from a phone, the local CA (C) as a built
feature (a guide is enough now), the passkey second factor, Bluetooth and the native app.

## Consequences

- **ADR 0010's precondition is met** by HTTPS plus the link: the PWA flows (QR scan, typed code)
  can be built. `devices.json` gains a second writer (the hub, for flows that do not run in the
  CLI) under a lock; the CLI stays its writer for its own flows.
- `devices.json` gains `kind` and `via: "join"`; an earlier hub skips the fields (as with #125's)
  and would treat a phone as a device: it could sign in as a paired simulator does, and so
  confirm loosening there. The rollback still reads the file; the phone app itself would not
  work (an older hub has no owner role), and `device remove` takes phones out before a rollback
  if that matters.
- The protocol gets a second vocabulary (owner, version 1) next to the device's, in the Apache-2.0
  package; its README documents it.
- The lab moves to `/lab/`, and beyond loopback it is served only with `--lab`. Playtest notes
  and `docs/agents/hub.md` change with it.
- **The default needs a VPN with HTTPS names.** The machine's name goes into public certificate
  logs; the setup says so before it turns serving on. People without one wait for the native app
  or take the expert path.
- The hub gains a public URL setting and, for the Tailscale offer, calls an outside command
  (`tailscale serve`) on the owner's Yes; it never changes the tailnet's settings itself.
- **The phone becomes the second most powerful thing after the hub's shell.** Its fences: the
  key no script can read, one-use enrolment, the shrimp's Yes for anything that widens, the shell
  for programs and credentials, revocation in one list.

## Open questions (the user's call), each with a recommendation

1. **May the phone say Yes to a single outside action (and to a hub approval such as a
   command)?** Recommended: **yes**, on the link, naming the question, with untrusted content
   as text under a strict CSP; loosening stays shrimp-only as decided. Against: the phone
   renders untrusted content and is one device for both steps.
2. **Plain HTTP on the LAN for the phone app: refuse, or allow behind a flag?** Recommended:
   **refuse** (B). The app's code would travel in clear, and the camera, the service worker and
   a safe key are missing there anyway. HTTPS on a tailnet name by default; a local CA as an
   expert's guide; the native app for everyone else, later.
3. **The lab next to the app on the same name: always, or with `--lab`?** Recommended: the app
   at `/`, the lab at `/lab/`, the lab beyond loopback **only with `--lab`** (on in `bun run
demo`), because both share the origin's storage.
4. **Should a paired simulator count as a shrimp for confirming loosening?** Recommended: **not
   by default once the lab is served beyond loopback:** a per-device "may confirm loosening",
   on for boards, off for simulators, switchable at the shell. Until then, document the gap.
5. **Who may enrol a phone?** Recommended: **only the hub's shell** (`openshrimp phone`) in this
   iteration; from a phone later, with a Yes on a shrimp.
6. **A passkey as a second factor for sensitive Yeses on the phone** (Face ID before a send)?
   Recommended: **later**, after the shell; the relying party is the hub's name, so it is tied
   to that name.
7. **The command's name:** `openshrimp phone`, as round 6 drew it, or `openshrimp device pair
--phone`? Recommended: **`openshrimp phone`** (one word for people), with phones listed and
   removed under `device`.
8. **Web Push for asks while the app is closed?** Recommended: **later, opt-in**, saying that the
   push goes through Apple's or Google's service.

## What was verified and what was not

**Read in the repo:** the ADRs named above with the chain's amendments (0008, 0010, 0013 on top
of #129), `docs/agents/hub.md` and `docs/agents/link.md` on the chain, PR #135's table, the hub's
`server.ts` (the loopback, origin and proxy checks, the local key), `tokens.ts`, the lab's
`secure.ts` (the simulator's seed and pins), issues #104, #105, #106, #137, round 6's document
and its first-run board.

**Checked online (2026-12-10),** with the sources in the table above: secure contexts and what
needs them (the camera, service workers, `crypto.subtle`; `getRandomValues` does not);
Ed25519 in WebCrypto in all three engines; `CryptoKey` in IndexedDB; iOS Home Screen apps'
separate storage and their exemption from the 7-day limit; `persist()` on Safari; BarcodeDetector
missing on iOS; Web Push on iOS; `tailscale serve` HTTPS and the Certificate Transparency logs;
a private CA's trust steps on iOS; Chrome's Local Network Access; Google's redirect URI rules;
MCP's client registration order; how Home Assistant, Syncthing and Plex do it.

**Not verified:**

- Whether an installed PWA on Android shares the browser's storage for the origin (believed so).
- Whether `navigator.storage.persist()` is granted to an iOS Home Screen app today.
- A non-extractable Ed25519 key surviving an iOS update and a long time unused.
- The camera inside an iOS Home Screen app, and a WebAssembly QR decoder's speed on a phone.
- Whether Google accepts a tailnet name as a web-type client's redirect in practice (the rules
  say yes), and whether Personal mode can make a web-type client.
- Whether every phone resolves mDNS `.local` names (only for the expert path).
- Whether `connect-src 'self'` covers `wss://` on every Safari the app supports.
- Chrome's Local Network Access for WebSockets (only matters for a hosted app, which is rejected).
- How a user-installed CA is treated by Chrome on current Android (only the expert path).

Task 1 (the spike) settles the first six.
