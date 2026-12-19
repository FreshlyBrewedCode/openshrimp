# 0014: The phone app and the hub: how it reaches the hub, proves who it is, and what it may do

- Status: **proposed (2026-12-10), partly decided, partly built.** The user decided on
  2026-12-10 (epics [#104](https://github.com/FreshlyBrewedCode/openshrimp/issues/104) and
  [#106](https://github.com/FreshlyBrewedCode/openshrimp/issues/106), the last comments win):
  **a paired phone is a trusted device**: it may answer every ask, including the one where the
  agent asks to loosen a tool, and a loosening the owner makes on the phone applies at once, with
  an undo. **Built** (task [#156](https://github.com/FreshlyBrewedCode/openshrimp/issues/156)):
  enrolment (`openshrimp device invite`), the owner role on the encrypted link, the hub's side of pairing
  a shrimp from the phone and of signing in from it, serving the app over HTTPS only; where this
  text says "as built" it means that. **Built in the app** (task
  [#162](https://github.com/FreshlyBrewedCode/openshrimp/issues/162)): its real client, adding
  the phone, the key store, the link's states; "as built (#162)" marks where that settled a
  point. The questions the user has not answered are built as
  recommended, each behind one switch, and listed at the end. This text supersedes the one in PR
  #141. Part of epic [#105](https://github.com/FreshlyBrewedCode/openshrimp/issues/105) (the PWA
  shell), in the language of design round 6 (#106, draft PR #112). Builds on
  [ADR 0003](0003-device-protocol-and-controller.md) (the controller is a role),
  [ADR 0009](0009-device-identity-and-pairing.md) and
  [ADR 0010](0010-device-pairing-flow-and-link-encryption.md) (keys, pairing, the encrypted
  link), [ADR 0008](0008-integrations-plugins-and-secrets.md) (connections and approvals),
  [ADR 0012](0012-the-brain-over-acp.md) (the brain's roles) and
  [ADR 0013](0013-the-secret-store.md) (the secret store).

## In short

The phone app is a **paired peer of the hub, like a shrimp, of a different kind: an owner.** It
is served by the hub over **HTTPS** (a tailnet name first) or on loopback, it has its **own key**
made in the browser and never shown to a script, it is enrolled by **`openshrimp device invite`**, which
prints a QR code, a link and a code to type that work once, and it talks to the hub **inside the
same Noise link** the shrimps use, with a second vocabulary of messages for the owner. **A paired
phone is a trusted device** (the user's decision): it does the everyday things an owner does from
a sofa (pair a shrimp, sign in to a connection, set approvals both ways, answer every ask, pick a
model), and a loosening it makes applies at once, with an undo. The guard is against the
**agent** loosening its own rules: its request is an ordinary ask, answerable on the phone or on
a shrimp. Anything that **runs a program on the hub or makes a new credential** stays at the
hub's shell.

## What you will do, and what it protects you from

_For someone who has never heard of a tailnet, a PWA or Noise._

**The first time.** On the computer that runs your hub you type `openshrimp device invite`. It shows a
QR code, a link and a code to type. You point your phone's camera at the QR code and open the link. The
OpenShrimp app opens in the phone's browser; on an iPhone it first asks you to add it to your
Home Screen and open it from there, then to scan the same code once more (or paste the link, or type the code) inside the app. A
moment later the phone says "Paired with Home hub" and the code on the computer stops working.
From then on you open OpenShrimp from your Home Screen like any app: at home, on the train,
anywhere your phone can reach the hub.

**Every day.** The app opens on what needs you (an orange pane per question) and your shrimps'
screens, live. From there you pair a new shrimp (scan the code it shows), add a connection
("Mail") and sign in to it, choose which of its tools may run without asking, answer a question
your shrimp is asking, and change the brain's model.

**What it will not do.** Adding a program for the hub to run, making a key for another
program, and enrolling another phone happen at the hub's computer. Letting a tool run without
asking is yours to do on the phone: it applies at once, and the line that says so has an undo.
When **your assistant** asks to let a tool run without asking, that is a question like any other
(orange), on the phone and on your shrimp; the first answer counts.

**Losing the phone, or a new phone.** On the hub's computer: `openshrimp device list` shows your
shrimps and your phones; `openshrimp device remove phone` locks that phone out at once. A new
phone is another `openshrimp device invite`. If your phone's browser ever forgets the app's data, the app
says so, and you run `openshrimp device invite` again.

**What you need.** The phone must reach the hub by a **secure address** (one starting with
`https://`). If you already use Tailscale, `openshrimp device invite` offers to set that up. If you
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
  needs a Yes on a shrimp, and the phone may not confirm it instead. **Reversed on 2026-12-10
  (#104):** a paired phone is a trusted device; a loosening the owner makes on it applies at once
  with an undo; the agent's own request to loosen is an ordinary ask.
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

- The phone app is **served only over HTTPS or on loopback** (as built: the hub refuses `/app/`
  on plain HTTP away from its machine with that page, section 5). A page that finds itself
  insecure anyway (`window.isSecureContext` false) shows one screen: "This address isn't secure.
  Open OpenShrimp through the address `openshrimp device invite` gives you." and does not enrol.
- **Inside, always the link (D).** The page's transport security (TLS) and its identity (the
  link) are independent: a proxy that ends TLS elsewhere, a relay or Bluetooth later change
  nothing above the link.
- **`openshrimp device invite` knows the address** (as built): `openshrimp device invite --url https://<name>`,
  else the setting `serve --public-url https://<name>[:port]` (env `OPENSHRIMP_PUBLIC_URL`; it
  implies `--allow-host <name>`), else, with exactly one `--allow-host`, `https://<that name>`,
  else loopback, and the command says that works on that computer only. **Not built yet:** with
  Tailscale installed and HTTPS on for the tailnet, the offer "Serve this hub on your tailnet at
  https://… ? [Y/n]" that runs `tailscale serve` for the hub's port (stopped by
  `openshrimp device invite --stop-serving`) and saves the setting, and a guide for those without it.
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
signs it, the page sends it. As built no crate change was needed for this: the payload is the
protocol package's `signInPayload` (the same 110 bytes as the crate's `signedPayload`), the
`owner-hello` and `pair` messages are JSON the client sealed by the link. Where WebCrypto Ed25519 is
missing (Chrome before 137), the app refuses with "Update your browser" rather than fall back to
a seed in storage. The simulator keeps its seed in `localStorage`, as a development tool may.

**Enrolment: `openshrimp device invite`** (as built, #156, as `openshrimp phone`; renamed by #212).

1. On the hub's machine (the local key over loopback, as `device pair`; `POST /api/phone`):
   `openshrimp device invite` opens the **phone window**: **ten minutes, one phone, one use**, one window
   at a time. The hub draws a **128-bit secret** from its random source, bound to this window.
   The phone window is a **pairing core of its own** (`Pairing` with `accepts: ["join"]`), next
   to the shrimps' core: a shrimp that asks to pair never takes the phone's slot or costs it an
   attempt, and the reverse.
2. It prints a QR code (half blocks in the terminal, dark on light, the quiet zone; `uqr`, the
   lab's QR library), the link `<origin>/app/#join=<secret, base64url>&hub=<hub id>`, and the same
   secret as **a code to type**: 26 characters of Crockford base32 in groups of four
   (`EKCZ-7JV2-0TPA-VYBJ-51EX-DAK1-74`; case, dashes, I/L and O are forgiven), for the installed
   app on iOS, which has storage of its own. The secret is in the **fragment**: browsers never
   send it in a request. The hub logs the window, never the secret. `origin` is the address the
   phone should use: `openshrimp device invite --url`, else `serve --public-url` (env
   `OPENSHRIMP_PUBLIC_URL`), else `https://<the one --allow-host>`, else loopback (this computer
   only; the command says so). It says plainly "Open this on the phone, inside the installed
   OpenShrimp app", with the iOS order.
3. The app opens **`wss://<origin>/device?v=3&join`**: the `join` query sends the pair-mode
   (`NX`) link to the phone's core; it routes and proves nothing. The hub starts the **same SPAKE2
   and key confirmation** as a shrimp's QR path, with the password `join:` followed by the secret
   (the prefix keeps it apart from `code:` and `qr:`; `shrimp_link::pake::Secret::Join`, tested to
   never match a `qr:` secret of the same bytes). The roles turn around (the hub drew the secret,
   the phone brings it), which SPAKE2 does not mind. Then the phone sends `pair` with its public
   key and the signature over `h` (WebCrypto), and **pins the hub's id and link key** after
   checking the hub's mac. `@openshrimp/owner-client`'s `enrol()` is this side.
4. The CLI writes the entry with **`kind: "phone"`, set by the window, never claimed by the
   phone** (a key paired through a shrimp's window cannot become a phone, and the reverse; a key
   paired already is refused). Name: `--name`, else asked (`Name it [phone]:`, then `phone-2`).
   **No `via`**: an earlier hub's schema knows only `code` and `qr` there and must still read the
   file.
5. The command ends: `Paired: phone (21fe-31df-a154)`. The window closes after a pairing, after
   ten minutes, after **three** failed attempts, or when the command ends (Ctrl-C, or its poll
   stops for 30 s).

A guessed secret has 2⁻¹²⁸ per attempt; the attempt limit is only against noise. A
**screenshot** of the QR code is the main risk: one use and ten minutes bound it, and the
command shows which phone used it.

**The pairing core's seams carry this** (ADR 0010 section 2, #125): the flow is `JoinFlow`
(phone-api.ts: the hub's own drawn secret, the CLI's name), the transport the same
`secure-link.ts`. No new cryptography: one more password prefix in the crate's PAKE seam.

**iOS: enrol inside the installed app.** A Home Screen web app has storage of its own, so a key
made in a Safari tab would stay behind in Safari. So:

- Opened in **Safari on iOS, not installed** (`display-mode: standalone` false): the page does
  not enrol. It says "Add OpenShrimp to your Home Screen, open it there, and scan the code
  again", with the Share-sheet steps drawn. The window stays open.
  **As built (#162), the driver's decision:** a tab is a valid phone, just a different one, so
  the tab may enrol too, but **not by itself**: opened with the link in an iPhone's Safari tab,
  the app says "Add it in the app" (the installed app keeps its own key; Share, Add to Home
  Screen, scan there) and enrols the tab only on "Use this tab", so the one-time code is not
  spent on the tab by accident. Elsewhere a link in the address enrols at once.
- **The installed app's first run** has "Scan the code on your computer" (the in-app camera and
  the app's QR decoder) and "Paste the link or type the code" as a fallback. As built
  (#162): "Add this phone" with the scanner and "Type it" (the code or a pasted link, one field);
  every way enrols against the app's own origin, and the hub in the link must be the one that
  answers. It reads the same
  `#join=` link (`parseJoin` in the protocol package reads a link, its fragment, or the code); a
  typed code uses the app's own origin.
- **Android and desktop:** the installed app shares the browser's storage for the origin (to be
  verified on a real phone, task 1), so enrolling in the tab is fine and "Install" can come
  after.

**When the browser forgets.** The app asks for persistent storage (`navigator.storage.persist()`)
after enrolment. If the key is gone anyway (storage cleared, the app removed, a new phone), the
app shows its first run with "This phone isn't paired. Run `openshrimp device invite` on your hub's
computer." The old entry stays in `device list` with its last-seen time (as a simulator's does);
remove it there. **As built (#162):** `persist()` is asked after every enrolment and a refusal
is not mentioned (nothing the person can act on). A marker in `localStorage` (the phone's and the
hub's names, nothing secret) tells an evicted key from a phone never added: then the app says
"Add this phone again" and names `openshrimp device remove <name>` for the stale entry. With both
gone it can't tell, and shows "Add this phone". A phone the hub no longer knows (`not-paired`)
shows "This phone was removed"; the key is not deleted then (the app may be pointed at the wrong
hub), and adding the phone again replaces it. Settings › This phone forgets the key and the
marker. The browser check before a key is made says which versions are needed (Safari 17 / iOS
17, Chrome 137, Firefox 130) instead of failing halfway. The hub's pin lost but the key kept cannot happen in practice (both live in the
same IndexedDB database).

**Several phones:** each has its own key and entry; nothing limits the number. A phone shared by
two people is one phone.

**Revoking.** Phones are in **the same list as shrimps, as a kind**: `openshrimp device list`
gains a column (`shrimp`, `simulator`, `phone`), and `device remove <name>` works on all of them
(a running hub closes the link at once; the phone gets `not-paired` and returns to its first
run). As built, the phone may forget a shrimp (`forget-shrimp`); Settings › Phones on the phone,
and "Forget this hub" (`unpair`), are later. One list keeps one answer to "what can reach my hub?"

### 3. What a paired phone may do, and what it may not

**The rule** (decided by the user on 2026-12-10, #104): **a paired phone is a trusted device.**
It is the owner's remote for everyday changes, both ways: what narrows and what loosens applies
at once (a loosening with an undo). **What runs a program on the hub, or makes a new credential,
stays at the hub's shell.** The guard against loosening is aimed at the **agent** (a prompt
injection asking the hub's MCP server to let a tool run): its request is an ordinary orange ask,
answerable on the phone or on a shrimp.

| Action                                                                                        | A paired phone (as built)                                                                                                                          | Why                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| See the shrimps' screens, live; the asks; the apps; the connections; the settings             | **yes** (pushed per topic; a screen only while subscribed)                                                                                         | the owner's view. The scene can hold private content, which is why only a paired phone sees it.                                                                          |
| Answer an ask: the talk flow's approval, an app's ask, an agent's widget ask                  | **yes**: whichever of phone and shrimp answers first counts                                                                                        | an answer names the ask, so a late one never answers a newer one; the loser hears who won.                                                                               |
| Yes to **a single outside action** (a connection's tool that asks), or a hub approval         | **yes**                                                                                                                                            | decided (#104): an authenticated, confidential link to a key the owner enrolled is what makes a shrimp's Yes count (#129); the phone has the same (`mayApproveOutside`). |
| Yes to **the agent's request to loosen** a tool                                               | **yes** (as a shrimp's would; `device trust <name> off` takes it back)                                                                             | decided (#104): it is an ordinary ask (`mayConfirmLoosening`: a trusted paired device).                                                                                  |
| No to anything                                                                                | **yes**                                                                                                                                            | a No only narrows.                                                                                                                                                       |
| **Loosen** a tool (asks → runs), tighten it (runs → asks)                                     | **yes, at once**; the reply carries the setting before, for the undo; a phone set to `device trust <name> off` may tighten, not loosen             | decided (#104). Logged as an audit line with the phone's name.                                                                                                           |
| Pause or resume an app                                                                        | **yes**                                                                                                                                            | resuming restores the grants it had; new grants are approved at the shell (`app approve`).                                                                               |
| Forget a shrimp                                                                               | **yes**                                                                                                                                            | narrows; the hub writes `devices.json` under its lock.                                                                                                                   |
| Open a pairing window for a shrimp, relay its QR code or typed code                           | **yes**; the hub names it (`shrimp`, `shrimp-2`; a known key keeps its name)                                                                       | ADR 0010's PWA flows, the hub's side (`OwnerPairFlow`). Their precondition (a confidential link) is met by HTTPS and the link.                                           |
| Sign in to a connection (OAuth)                                                               | **yes**: the hub starts it, the phone hands back the address it ended on                                                                           | below.                                                                                                                                                                   |
| Change provider and model per role                                                            | **yes, among those set up at the hub**; set to `device trust <name> off`, not a cheap model that would get more of the prompt for headlines (#213) | choosing among known brains and their models; a new ACP command or a new API address (where your words go) is set at the shell.                                          |
| Where agent headlines come from, and their style (#213)                                       | **yes**; set to `device trust <name> off`, it may send less of the prompt (whole prompt → first line → off), not more; the style either way        | more of the prompt to a model is loosening; the style changes only the wording.                                                                                          |
| See the updates, check now; the channel, the daily check, automatic updates (#235)            | **yes**; set to `device trust <name> off`, it may tighten (stable, automatic off), not loosen (pre-release, automatic on)                          | pre-release builds and installing without asking loosen what runs on the hub. The check's switch and time are neither.                                                   |
| Add a connection over **HTTP**; enter a secret (write-only)                                   | **not built yet** (later tasks of #105)                                                                                                            | recommended yes: the default is safe (#129), a value is never sent back (ADR 0013).                                                                                      |
| Add a **stdio** connection (a program the hub runs)                                           | **no**: the hub's shell                                                                                                                            | it runs a program of the phone's choosing as the hub's user, with secrets in its environment.                                                                            |
| Read the brain log                                                                            | **no** (not in the owner role)                                                                                                                     | it holds everything (mail content included); later, paged and in memory only.                                                                                            |
| Read a secret                                                                                 | **no**                                                                                                                                             | the hub never sends a value back to anyone (ADR 0013).                                                                                                                   |
| Enrol another phone; create or revoke a token for a harness; `--lan`, `--allow-host`, `--dev` | **no**: the hub's shell                                                                                                                            | new credentials and what listens where are the most powerful acts (open question 5).                                                                                     |

There is no request for what the phone may not do: an unknown request is answered `unknown`.

**What the phone renders is still untrusted content.** The ask on the phone may show a mail;
untrusted content is text only (no HTML, no remote images, no links that act) under the strict
policy of section 5, and a pane that arrives has no Yes of its own (the ask opens first, round 6).
The page's code still arrives over the transport: whoever controls the HTTPS name could serve a
page that says Yes. That is A's residual risk, and the passkey (open question 6) is the later
answer for the most sensitive Yeses.

**Simulators and loosening.** A browser can pair as a simulator (the lab), and every paired
device is trusted by default since the same decision; `device trust <name> off` is the owner's
switch per device (#143). Open question 4 is therefore answered by that default.

**Signing in from a phone** (as built, on top of #137). The phone asks the hub to start a
sign-in (`sign-in-start`); the hub holds the PKCE verifier and the `state` and answers with the
authorization address, the scopes in words and the redirect; the phone opens the address; the
provider redirects to the hub's **loopback** callback (`http://127.0.0.1:<port>/oauth/callback`,
the one #137 registers; **no new redirect addresses**), which a phone cannot reach. So the phone
path is the address the browser ended on, handed back (`sign-in-finish {attempt, address}`): the
app catches it when the redirect lands on an address of the app's, otherwise the person pastes
it ("Your browser couldn't open the last page. Copy its address and paste it here"). The `code`
in it is bound to the hub's PKCE verifier and the `state` to this one sign-in, so a copy is
useless to anyone else. The hub tells the phone when the sign-in ends however it ended (an
`event`: here, by a paste on the hub's machine, or it ran out after ten minutes).

**Later, recommended for the first real connection** (Gmail and Calendar): a **web-type** client
with the tailnet name as its redirect (`https://<name>/oauth/callback`), so the phone flow has no
paste. That registers a new redirect address and is not built here.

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

**Decision: the owner role on the link** (as built, #156).

- **One endpoint, one sign-in:** `/device?v=3`, `NK` to the pinned key. The **first message
  decides the role**: `owner-hello` (`{v: 3, owner: 1, app, key, sig}`, the signature over the
  version 3 sign-in payload with this link's `h`) goes to the owner role (owner/service.ts), and
  the hub core lets go of the link without a word; anything else stays a device. The hub accepts
  the owner role only for a key whose entry is `kind: "phone"` (the stored record decides, not
  the claim): a shrimp's or a simulator's key gets `owner-error not-a-phone`, an unknown key
  `not-paired`, a bad signature `sign-in` (after the same delay as a device's failed sign-in).
  A phone's key in the device role is refused as an unknown key is. `device remove` closes a
  phone's link at once (`not-paired`).
- **The vocabulary** (in `packages/protocol`, `owner.ts`, Apache-2.0, so others can write their
  own app): requests with an id and one answer each (`ok` with a result, or an error with a
  code and a sentence for the person); state pushed **per topic** as a snapshot and then
  changes (list topics send the items that changed, the ids that went and the order when it
  moved; object topics their whole value; a shrimp's screen only while subscribed), sized for a
  phone on a slow link; events for sign-ins and pairing sessions. **Never in it:** a secret's
  value, a token, a credential, a connection's address beyond its host, a command line, the brain
  log.

  | Request                                                                               | Result                                                                                                         |
  | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
  | `subscribe` / `unsubscribe`                                                           | topics `hub`, `shrimps`, `apps`, `connections`, `asks`, `settings`, `screen:<shrimp>`                          |
  | `answer {ask, value, rev?}` (`rev`: the ask's, since talk ownership, #163)            | `{counted: true}`, or `{counted: false, by, value, label}` when another came first                             |
  | `set-approval {connection, tool, mode}`                                               | `{before, after}` (the undo is the same request with `before`)                                                 |
  | `set-app {app, on}`                                                                   | `{on}`                                                                                                         |
  | `forget-shrimp {shrimp}`                                                              | `{}`                                                                                                           |
  | `pair-open` / `pair-submit {session, proof}` / `pair-close`                           | `{session, until}`; `{ok, shrimp}` or `{ok: false, reason: wrong-code (triesLeft), paused, no-shrimp, closed}` |
  | `hand-over {shrimp}`                                                                  | `{}`                                                                                                           |
  | `sign-in-start {connection}` / `sign-in-finish {attempt, address}` / `sign-in-cancel` | `{attempt, url, site, scopes, expiresAt, redirect}`; `{ok, text}`                                              |
  | `set-role {role, provider, model}`                                                    | `{provider, model}`                                                                                            |
  | `set-headlines {source?, style?}` (#213)                                              | `{source, style, applies}`                                                                                     |

- **Asks, three kinds, one list:** the talk flow's approval (`talk:<id>`: the brain's, or the
  hub's own before an outside action or the agent's loosening), an app's ask and an agent's
  widget ask (`widget:<id>`: a widget with status needs-you and a Choice). All answerable from a
  paired phone through the **one** predicate of who may approve (connections/approver.ts gains
  the source `phone`; nothing forks it). **The first answer wins**: the phone's answer names the
  ask; one that comes late is not counted and says who answered first; a settled ask stays in
  the list 30 s with who answered, then leaves.
- **Logging:** every request is logged with the phone's name (`owner: phone pixel: …`), every
  change of a tool's setting as an audit line.
- **Versioning:** `owner-hello` carries `owner: 1`; the welcome answers with the version the hub
  speaks and the requests it knows (`ops`). Additive changes (new requests, new optional fields,
  new topics) keep the number; a request the hub does not know gets `unknown`, and the app hides
  that feature. The app and the hub ship together, so a mismatch means a stale cached app: it
  reloads. A native app may lag a version: the hub keeps the one before working.
- **The client** (`@openshrimp/owner-client`, Apache-2.0, browser-safe): `enrol()`, `OwnerLink`
  (connect with the pinned hub and the phone's key, `Live` topics, requests, events, reconnect)
  and the WebCrypto key (`newPhoneKey`, `identityOf`). The app's real `HubClient` is built on
  it; the hub's tests drive it over real sockets.
- **The CLI keeps its HTTP API with the local key.** It is on loopback, it is scripts' and
  agents' way in, and rewriting it buys nothing.
- **What the native app reuses** (ADR 0003, later): the same link, the same owner messages and
  the same enrolment (`#join=` read from a scanned QR code or a universal link). Its key lives
  in the Keychain or Keystore (ADR 0013). It can use the LAN listener over plain `ws://` with
  the link inside (the LAN listener already routes `?join` and the owner role), since its code
  comes from the store. `shrimp-link` needs a native build or a second implementation checked
  against the vectors.
- **Pocket mode is not prevented:** when the phone is the hub, the owner messages run in-process
  over a local channel, and the shrimps reach the phone over Bluetooth with the same link.

**The app's side, as built (#162)** (`packages/app/src/hub/real.ts`, `docs/agents/app.md`):

- **Nothing is queued while the link is down.** The owner client would hold a request until the
  link is back; the app refuses it at once ("Not connected to <hub>…"), because an answer or a
  loosening sent minutes later, after the person looked away, is not what they meant. The last
  state stays readable; the strip says "Reconnecting…"; an ask's keys give way to a line until
  the link is back.
- **Connected** means welcomed **and** the shrimps arrived, so the first run (a hub with no
  shrimp) is never opened on a list that has not arrived yet. A welcome of another owner
  vocabulary is shown as "the app and your hub don't match", never half-used.
- **A shrimp's screen** is subscribed only while it is shown and the app is in front
  (`visibilitychange`): a phone in a pocket costs the hub nothing.
- **Signing in:** the provider's page opens from a real link the person taps (a page opened after
  a request's await is blocked on iOS); the address the browser ended on is pasted and sent once
  (`sign-in-finish`), never kept. A redirect to an address of the app's own would be caught by
  the tab it lands in and handed to the app over a `BroadcastChannel`, behind the same seam
  (none exists today: the web-type client with the tailnet name is later).

### 5. Serving the app

- **From the hub,** as the lab is today (`static.ts`, read-only files, nothing outside its
  directory), on the same origin as the link, so `connect-src 'self'` is enough and there is no
  cross-origin request. No hosted copy: a page we host would be a cloud, and Chrome's Local
  Network Access, the fragment and the pinned key would all have to cross it.
- **Two bundles, not one.** `packages/app` (the phone app: round 6's language, the owner role)
  and `packages/lab` (the design lab and the simulator: a development tool). They share packages
  (`@openshrimp/protocol`, `@openshrimp/link`, `@openshrimp/owner-client`, the core's WebAssembly
  for drawing screens), not a bundle. **As built: the app at `/app/`, the lab at `/`** (PR #154);
  moving the app to `/` and the lab to `/lab/` behind `--lab` stays open question 3.
- **One origin shares storage.** The lab's simulator seed and the phone's key would sit in the
  same origin's storage; a script of the lab could use the phone's key (not read it). The app
  keeps its key in an IndexedDB database of its own; open question 3 decides how far the lab is
  served beyond loopback. **As reviewed (#161, #165):** the lab is built from the same repository
  and has no HTML sink for what the hub sends (it draws screens on a canvas, text through React),
  so no realistic path reaches the key today; what the shared origin means is that the lab's code
  is inside the key's trust boundary. The lab is therefore served with a policy of its own
  (`LAB_CSP`: scripts only from the hub's files and the WebAssembly they compile, no plug-ins, no
  `<base>`), so a script that is not one of the lab's files cannot run there either. Giving the
  app an origin of its own (another port or name) is the lasting answer (open question 3).
- **A strict Content Security Policy** on the app (as built, `static.ts`): everything from the
  hub only, with `script-src 'self' 'wasm-unsafe-eval'` (the link's WebAssembly may compile,
  `eval` may not) and `connect-src 'self' wss://<its own host>` (`ws://` on loopback; older
  Safari does not count the WebSocket as `'self'`); no inline script or style, no frames, no
  `base`, no forms. It is what keeps untrusted content (a mail in an ask) from acting.
- **Refused on plain HTTP** (as built; open question 2): the app is served from this machine
  (loopback, a secure context) or through a proxy that says the phone reached it over HTTPS
  (`X-Forwarded-Proto: https` or `proto=https` in `Forwarded`, which `tailscale serve` sets);
  any other request under `/app/` gets one page, "This address isn't secure", with what to open
  instead. `serve --app-plain-http` is the switch. The lab, `/device` and the API are untouched.
- **Offline and updates.** A service worker caches the app's files (its shell, versioned by the
  hub's version). With no hub in reach the app opens to "Can't reach Home hub" and tries again;
  it keeps **no private data at rest** beyond its key and the pin (no screens, no mail, no brain
  log in the cache). At start it asks the hub for a newer version and moves to it at the next
  quiet moment (never mid-flow). The manifest's `id` is fixed, so an update is the same app.
- **Web Push, later and opt-in:** asks while the app is closed would be the main reason. It goes
  through Apple's or Google's push service (payloads encrypted end to end by the standard, the
  fact and time of a push visible to them), so it is a setting the owner turns on, never a
  default (no cloud is required, principle 7). **Built (#292):** see the amendment at the end.

### 6. The order to build it in (Iteration 3's shell)

Sizes: **S** about a day, **M** two to four days, **L** a week, for one agent with the gate and
docs.

| #   | Task                                                                                                                                                                                                                                                                                                                                                                                                                                       | Size | After   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- | ------- |
| 1   | **Spike: a PWA on a tailnet name on a real iPhone and Android phone.** Install; storage of the installed app against the tab; the in-app camera with a WebAssembly QR decoder; a non-extractable Ed25519 key in IndexedDB across restarts and an update; `persist()`; `wss` with `@openshrimp/link`; the `#join=` fragment through the system camera; a web-type OAuth client redirecting to the tailnet name. Verdict on the issue.       | S    | —       |
| 2   | **Built (#156).** **The owner role and enrolment:** `kind` in `devices.json` (rollback-safe, as #125's fields), `device list` with kinds, the phone window in the pairing core (the hub-drawn secret, `join:`), `openshrimp phone` (`--public-url`, the Tailscale offer, the QR in the terminal), the payload-to-sign seam in `shrimp-link-wasm`, the owner `hello` and the first requests and events (status, scene, asks), `not-paired`. | M    | —       |
| 3   | **The app's shell:** `packages/app` (Vite, React, round 6's tokens in light and dark), the manifest and service worker, the CSP, the hub serving the app at `/` and the lab at `/lab/` (`--lab`), the key store, the first run (the link, the in-app scan, the iOS order), the home stack with live screens and the asks, the insecure-address screen.                                                                                     | L    | 1, 2    |
| 4   | **Pairing a shrimp from the phone:** owner requests for the window and the session, a PWA flow in the core (the QR secret and the typed code), the hub writing `devices.json` for it (under a lock, as `connections.json` is), the scanner, the six digits with the system number pad, the hand-over to the shrimp.                                                                                                                        | M    | 3       |
| 5   | **Connections on the phone:** list, add over HTTP, secrets write-only, the tools with Runs \| Asks and the chips, tightening at once, loosening as a pending request the hub turns into an ask on the shrimps, remove.                                                                                                                                                                                                                     | M    | 3       |
| 6   | **Signing in from the phone** (on top of #137): the hub's callback on its HTTPS name, the paste fallback, scopes shown first, sign out.                                                                                                                                                                                                                                                                                                    | M    | 5, #137 |
| 7   | **Answering asks and approvals on the phone** (after open question 1): by id, first answer counts, the audit names the phone, untrusted detail as text.                                                                                                                                                                                                                                                                                    | S    | 3       |
| 8   | **Settings:** the roles (among providers set up at the hub) and models, the secret store's line, Phones and Shrimps with remove.                                                                                                                                                                                                                                                                                                           | S    | 3       |

**As built (#156)**, task 2 also carries the hub's side of tasks 4 (the window, the QR
secret and code relay, the hub writing `devices.json`), 6 (the sign-in's start and the address
handed back), 7 (answering asks) and 8 (roles and models, the secret store's line); the app's
side of all of them is the next task (the real `HubClient`). Not built: the Tailscale offer of
`openshrimp phone`, the payload-to-sign seam in `shrimp-link-wasm` (not needed: the payload is
the protocol package's `signInPayload`, signed by WebCrypto), adding an HTTP connection and
secrets from the phone, Settings › Phones. Tasks 4 to 8 can run in parallel once 3 is in. **What can wait:** the brain log on the phone (S),
talking from the phone, Web Push, enrolling a phone from a phone, the local CA (C) as a built
feature (a guide is enough now), the passkey second factor, Bluetooth and the native app.

## Consequences

- **ADR 0010's precondition is met** by HTTPS plus the link: the PWA flows (QR scan, typed code)
  are built on the hub's side. `devices.json` has a second writer (the hub, for pairing from the
  phone and forgetting a shrimp), and the CLI and the hub both write it under its lock file.
- `devices.json` gains `kind: "phone"` (and no `via` for a phone); an earlier hub skips `kind`
  (its schema strips unknown keys, tested) and would treat a phone as a device added by hand: it
  could sign in as a device there. The rollback still reads the file; the phone app itself would
  not work (an older hub has no owner role). **The rollback procedure:** `openshrimp device
remove <phone>` for every phone (`device list` shows the kind) **before** starting the earlier
  hub, so no phone's key is a version 2 device there for a moment; enrol the phones again after
  moving forward. Nothing else stored changes shape.
- The protocol gets a second vocabulary (owner, version 1) next to the device's, in the Apache-2.0
  package; its README documents it.
- The lab stays at `/` and the app at `/app/` until open question 3 is answered.
- **The default needs a VPN with HTTPS names.** The machine's name goes into public certificate
  logs; the setup says so before it turns serving on. People without one wait for the native app
  or take the expert path.
- The hub gains a public URL setting (`--public-url`); the Tailscale offer (calling
  `tailscale serve` on the owner's Yes) is not built.
- **The phone becomes the second most powerful thing after the hub's shell.** Its fences: the
  key no script can read, one-use enrolment, HTTPS and the link, the shell for programs and
  credentials, revocation in one list, an audit line with its name for every change.

## Open questions (the user's call), each with a recommendation and its switch as built

1. **May the phone say Yes to a single outside action (and to a hub approval such as a
   command)?** **Decided (2026-12-10, #104): yes**, and to the agent's request to loosen; a
   loosening the owner makes on the phone applies at once with an undo.
2. **Plain HTTP on the LAN for the phone app: refuse, or allow behind a flag?** Recommended and
   built: **refuse**. Switch: `serve --app-plain-http` (off).
3. **The lab next to the app on the same name: always, or with `--lab`?** Recommended: the app
   at `/`, the lab at `/lab/`, the lab beyond loopback only with `--lab`. **As built: not
   changed** (the app at `/app/`, the lab at `/`, PR #154); `static.ts` `APP_PATH` is the switch.
4. **Should a paired simulator count as a shrimp for confirming loosening?** Answered by #104's
   default: every paired device is trusted; `device trust <name> off` per device (#143).
5. **Who may enrol a phone?** Recommended and built: **only the hub's shell**
   (`openshrimp device invite`, `/api/phone` with the local key from this machine only). The owner role
   has no request for it.
6. **A passkey as a second factor for sensitive Yeses on the phone** (Face ID before a send)?
   Recommended and built: **later** (not built).
7. **The command's name:** built first as **`openshrimp phone`** (#156), with phones listed and
   removed under `device`. **Changed by the owner (#212): `openshrimp device invite`**, because
   the app runs in a desktop browser as well (#300), so a command named after phones is wrong,
   and enrolling belongs where devices are paired, listed and removed. _Invite_ rather than
   _enrol_, _join_ or _add_: `device add` already pairs a key by hand; _enrol_ and _pair_ say
   the same thing to a newcomer; _join_ reads as if this computer joins something. An invitation
   is what the command makes: a link and a code, for one guest, that run out. Beside `device
pair` (a shrimp shows six digits, you confirm them here) it reads as the other direction (the
   hub hands out a link, the app opens it). `openshrimp phone` still works for now and says its
   new name in one line; it goes away in a later release.
8. **Web Push for asks while the app is closed?** **Decided (Iteration 4, #292): yes, opt-in,
   off by default; built** as the amendment at the end of this ADR says.

Decided by the implementer in the spirit of this ADR (#156), easy to change: the phone's window
is a core of its own reached by `?join`; the typed code is Crockford base32; the CLI writes the
phone into `devices.json` and the hub writes it for shrimps paired from the phone; a settled ask
stays 30 s (`SETTLED_KEEP_MS`); a pair-submit waits 10 s for a shrimp to ask (`SUBMIT_WAIT_MS`);
the state is looked at every 250 ms while a phone listens (`OWNER_TICK_MS`); the phone picks a
role's model among the agent's aliases (`ACP_MODELS`) and the models `brain.json` names.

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

> **Amended 2026-12-16 (#292): Web Push for questions, as built.** The owner wants a question to
> reach the phone (the app installed to the iPhone's Home Screen) while the app is closed. How
> to run and test it: [agents/hub.md](../agents/hub.md#web-push-questions-on-the-phone-292) and
> [agents/app.md](../agents/app.md#notifications-web-push-292).
>
> - **Off by default, one switch** (Settings › Notifications). Turning it on asks the phone's
>   permission inside the press (iOS gives it only then, and only to an app on the Home Screen;
>   an iPhone's Safari tab is told to add the app first). **With no phone subscribed the hub makes
>   no outbound call for it and runs no timer** (principle 7). The screen says who sees what:
>   the hub sends through Apple's push service (or the browser maker's), which sees that a
>   notification was sent and when, never what it says.
> - **Standard Web Push, no new dependency:** RFC 8291 (`aes128gcm`) and RFC 8292 (VAPID) on
>   WebCrypto (P-256 ECDH and ECDSA, HKDF, AES-GCM, all in Bun), tested against RFC 8291's
>   Appendix A. A library would be a few hundred lines we would still have to audit; this is
>   about 250 with the vectors as its test.
> - **The VAPID key** is a P-256 key in the **secret store** (ADR 0013) as `hub/push-vapid-key`,
>   beside the firmware key, made the first time a phone asks for it (`push-key`), under a lock
>   file. Its contact (`sub`) is the project's page, never the owner's address or the hub's name
>   (the push service would see it). A hub without a secret store or data dir offers no push (the
>   app hides the switch).
> - **A subscription belongs to the phone that sent it** over the owner role (`push-subscribe`,
>   one per phone, replacing the last), kept in `<data dir>/push.json` (mode 0600, format 1). It is
>   dropped when the phone is removed (`device remove`: the file watch, and a check before every
>   send) and when the push service answers 404 or 410. Its endpoint is an address from outside
>   that the hub POSTs to, so it must be `https://` on port 443, on **one of the browsers' push
>   services by name** (Apple, Google, Mozilla, Microsoft: a fixed list), no IP address, no user
>   name, no fragment, at most 1,024 characters; the request has a 10 s limit, **never follows a
>   redirect**, and its answer's body is not read. The list is the fence against a phone (or
>   whoever holds its key) pointing the hub at the owner's own network; a browser's standard Web
>   Push never uses anything else.
> - **When:** a question (any of the three kinds of asks: the assistant's approval, an app's, an
>   agent's) is pushed **once**, **5 s** after it appeared and only if it is still open then (one
>   answered at the desk at once never buzzes the phone); to one phone **at most one push every
>   30 s**, the questions that came meanwhile folded into the next ("2 more questions are
>   waiting"), both on a monotonic clock. Questions open before push was on, or when the hub started, are not pushed. A
>   failed send is logged, not retried (the question is still on the shrimp and in the app). The
>   push carries `Urgency: high`, `TTL` one hour (an older question is better read in the app), and
>   `Topic: asks` (a phone that was off gets the latest, not a pile).
> - **What it shows:** by default **who asks in general words, never the question** ("An agent
>   asks you something", "Open OpenShrimp to answer."), because a locked phone shows it to anyone
>   who picks it up; a second switch, **Show the text**, adds the asker's name and the question's
>   headline, cut to 40 and 140 characters. The push service sees neither: the payload is
>   encrypted for the phone and **padded to 1 KB**, so its length says nothing either (a message
>   that would not fit drops the open ids, then its words for the general ones: every question
>   push has one length). Text only.
> - **Answered or withdrawn:** iOS shows a notification for every push and takes the permission
>   away from a page that receives one silently, so **nothing is pushed when a question is
>   answered or withdrawn**. Instead each push carries the ids still open and the service worker
>   closes the notifications of the others; opening the app (any time the asks change while it is
>   connected) does the same. A tap opens `#/asks/<id>`; a question gone meanwhile says "Already
>   answered" (after a short wait for the asks to arrive, so a cold start never says it too early).
> - **The service worker keeps no private data at rest:** it shows the notification and keeps
>   nothing (no cache entry, no storage); a notification's text lives in the phone's notification
>   list only, and with the text switched off there is no question in it. The subscription is the
>   browser's; the app re-sends it once per start (a browser may rotate it) and tells the hub it
>   is off when the browser lost it. One made with a key the hub no longer has (its secret lost
>   or replaced) is made again with the present key where the browser allows that without a
>   press; where it doesn't, the app turns it off at the hub and says so, rather than showing On
>   while every push is refused.
> - **Additive:** four new requests (`push-key`, `push-subscribe`, `push-unsubscribe`,
>   `push-test`) and an optional `push {on, preview}` in the `hub` topic; the owner vocabulary
>   stays version 1. An older hub lacks the ops (the app hides the switch; `can("push-subscribe")`);
>   an older app never sends them. A hub before #292 ignores `push.json`; a newer format is left
>   as it is with push off for that run.
> - **Not done, on purpose:** no push when the app is open in front (the hub can't tell reliably;
>   the notification then shows over the app), no push for anything but a question (principle 9),
>   no retry, no per-question choice of phone (every subscribed phone gets it).
> - **Not verified here:** a real push service and a real iPhone. The tests use a fake push service
>   that checks the VAPID token and opens the message with the browser's key, as Apple's does.
>   Whether WebKit wants `pushManager.subscribe` inside the press too (the app asks the permission
>   first in the press, then subscribes) is the first thing the iPhone test answers.

> **Amended 2026-12-18 (#337).** [Round 11](../design/rounds/round-11-phone.md#3--a-thing-it-sent)
> adds a second opt-in to the same subscription. Each phone chooses Questions and Sent to you
> separately. Both share Show the text. A sent page shows general words by default and at
> most its title with previews. A tap identifies one delivery. The hub attempts the alert
> after committing the page, with no replay on startup or reconnect. Missing a notification
> leaves the page in the inbox. See [delivery and rollback](../agents/hub.md#sent-page-notifications-337)
> and the [browser check](../agents/app.md#installed-browser-check-337).
