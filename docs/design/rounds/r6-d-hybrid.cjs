// Round 6, direction D · Shrimp in a system shell: in between. The structure and the behaviour
// are the ones every phone already has (a tab bar, a back button, cards of rows, switches,
// sheets, the system keyboard), drawn once for both platforms; the colour, the type and the
// character are the shrimp's: warm white or black, Space Grotesk, opaque fills, ink buttons,
// orange only where something needs you, the shrimp's own icons, its screen as a live
// thumbnail, and the shrimp saying a line where a hint helps. See round-6-mobile.md.
const { O, W, K, DATA, ic, kicon, shrimp, shot, camera, corners, statusIOS, homeBar, phone, padIOS } = require('./r6-kit.cjs');

const vars = (dark) => (dark
  ? `--bg:${K};--card:#1A1816;--fg:${W};--dim:#8A8580;--line:#2A2826;--ink:${W};--onink:${K};--soft:#2A2826`
  : `--bg:${W};--card:#FDFBF7;--fg:#161412;--dim:#5A5652;--line:#DDD7CF;--ink:${K};--onink:${W};--soft:#E9E3DA`);
const tk = (dark) => (dark ? { bg: K, card: '#1A1816', fg: W, dim: '#8A8580', soft: '#2A2826', onink: K } : { bg: W, card: '#FDFBF7', fg: '#161412', dim: '#5A5652', soft: '#E9E3DA', onink: W });

const css = `
.d{position:absolute;inset:0;font-family:Inter,sans-serif;color:var(--fg);background:var(--bg);font-size:15px;line-height:20px;letter-spacing:-0.005em}
.d-bar{position:absolute;top:54px;left:6px;right:6px;height:44px;display:flex;align-items:center;justify-content:space-between;z-index:20}
.d-bar b{position:absolute;left:70px;right:70px;text-align:center;font:600 17px/22px 'Space Grotesk',sans-serif}
.d-ib{min-width:44px;height:44px;display:flex;align-items:center;justify-content:center;font:500 17px/22px 'Space Grotesk',sans-serif;padding:0 10px}
.d-body{position:absolute;top:100px;left:0;right:0;bottom:0;padding:0 16px}
.d-large{font:700 34px/40px 'Space Grotesk',sans-serif;letter-spacing:-0.03em;padding:0 4px;display:flex;align-items:center;justify-content:space-between}
.d-h{font:700 26px/31px 'Space Grotesk',sans-serif;letter-spacing:-0.025em}
.d-card{background:var(--card);border-radius:22px;overflow:hidden}
.d-row{min-height:56px;padding:0 16px;display:flex;align-items:center;gap:12px;position:relative}
.d-row+.d-row::before{content:'';position:absolute;left:16px;right:16px;top:0;height:1px;background:var(--line)}
.d-row .t{flex:1;min-width:0}
.d-n{font:600 18px/23px 'Space Grotesk',sans-serif;letter-spacing:-0.01em}
.d-s{font-size:14px;line-height:19px;color:var(--dim)}
.d-lab{font:600 13px/18px 'Space Grotesk',sans-serif;letter-spacing:.02em;color:var(--dim);padding:18px 6px 8px}
.d-tile{width:40px;height:40px;border-radius:12px;background:var(--soft);display:flex;align-items:center;justify-content:center;flex:none}
.d-btn{height:52px;border-radius:26px;display:flex;align-items:center;justify-content:center;gap:8px;font:600 17px/22px 'Space Grotesk',sans-serif}
.d-btn.ink{background:var(--ink);color:var(--onink)}
.d-btn.line{border:2px solid var(--fg)}
.d-pill{height:32px;border-radius:16px;border:2px solid var(--fg);padding:0 14px;display:flex;align-items:center;font:600 14px/18px 'Space Grotesk',sans-serif;flex:none}
.d-sw{width:51px;height:31px;border-radius:16px;background:var(--line);position:relative;flex:none}
.d-sw::after{content:'';position:absolute;top:3px;left:3px;width:25px;height:25px;border-radius:13px;background:var(--card)}
.d-sw.on{background:var(--ink)}
.d-sw.on::after{left:23px;background:var(--onink)}
.d-seg{display:flex;height:32px;border-radius:16px;background:var(--soft);padding:2px;flex:none;font:600 13px/18px 'Space Grotesk',sans-serif}
.d-seg span{width:52px;display:flex;align-items:center;justify-content:center;border-radius:14px;color:var(--dim)}
.d-seg span.on{background:var(--ink);color:var(--onink)}
.d-seg span.to{box-shadow:inset 0 0 0 2px ${O};color:var(--fg)}
.d-tabs{position:absolute;left:0;right:0;bottom:0;height:84px;background:var(--bg);border-top:1px solid var(--line);display:flex;padding:9px 8px 0;z-index:30}
.d-tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;font:600 11px/14px 'Space Grotesk',sans-serif;color:var(--dim)}
.d-tab.on{color:var(--fg)}
.d-tab i{position:relative;display:block}
.d-tab i u{position:absolute;right:-5px;top:-3px;width:10px;height:10px;border-radius:5px;background:${O};box-shadow:0 0 0 2px var(--bg)}
.d-tip{display:flex;align-items:flex-end;gap:10px}
.d-say{background:var(--card);border-radius:18px 18px 18px 5px;padding:10px 14px;font:500 15px/20px 'Space Grotesk',sans-serif}
.d-tag{display:inline-flex;height:20px;align-items:center;border-radius:10px;background:${O};color:${K};font:700 11px/14px 'Space Grotesk',sans-serif;letter-spacing:.04em;padding:0 8px}
`;

const TABS = [['agent', 'Shrimps'], ['app', 'Apps'], ['plug', 'Connections'], ['settings', 'Settings']];
// The tab bar. The orange dot is the device's rule on the phone: something there needs you.
const tabs = (dark, on, dots = [0, 2]) => { const t = tk(dark); return `<div class="d-tabs">${TABS.map(([kind, name], i) => `<div class="d-tab ${i === on ? 'on' : ''}"><i>${kicon(kind, 26, i === on ? t.fg : t.dim, t.bg)}${dots.includes(i) ? '<u></u>' : ''}</i>${name}</div>`).join('')}</div>`; };
const tile = (dark, kind) => `<div class="d-tile">${kicon(kind, 22, tk(dark).fg, tk(dark).soft)}</div>`;
const tip = (text, extra = '') => `<div class="d-tip" style="${extra}">${shrimp(44, O, K, false)}<div class="d-say">${text}</div></div>`;
const page = (dark, { back, left, title, trailing, large, body, tab }) => { const t = tk(dark); return phone(`<div class="d" style="${vars(dark)}">${statusIOS(t.fg)}
<div class="d-bar">${back ? `<div class="d-ib">${ic('back', 24, t.fg, 2.4)}</div>` : left ? `<div class="d-ib">${left}</div>` : '<div></div>'}${title ? `<b>${title}</b>` : ''}${trailing ? `<div class="d-ib">${ic(trailing, 24, t.fg, 2.4)}</div>` : '<div></div>'}</div>
<div class="d-body" style="${large && !back ? 'top:62px' : ''}">${large ? `<div class="d-large">${large}</div>` : ''}${body}</div>
${tab === undefined ? '' : tabs(dark, tab)}${homeBar(t.fg)}</div>`, t.bg); };

const qr = (dark) => page(dark, {
  left: 'Cancel', title: 'Pair a shrimp',
  body: `<div style="height:336px;border-radius:28px;overflow:hidden;position:relative;margin-top:6px">${camera(179, 166, 168)}${corners(74, 61, 210, 210, 38, 32, 4)}</div>
<div class="d-h" style="margin-top:22px;padding:0 4px">Scan the code<br>on your shrimp</div>
<div class="d-s" style="font-size:15px;line-height:21px;margin-top:8px;padding:0 4px">A new shrimp shows its code for five minutes. Hold its screen inside the frame.</div>
<div class="d-btn line" style="margin-top:20px">Type the code instead</div>
${tip('From here on, shrimp and hub talk encrypted.', 'position:absolute;left:16px;right:16px;bottom:40px')}`,
});

const code = (dark) => {
  const boxes = DATA.code.split('').map((d, i) => `<div style="width:46px;height:58px;border-radius:14px;background:var(--card);display:flex;align-items:center;justify-content:center;font:700 30px/34px 'Space Grotesk',sans-serif;${i === 3 ? 'margin-left:10px;' : ''}${i === DATA.typed ? 'box-shadow:inset 0 0 0 2.5px var(--fg)' : ''}">${i < DATA.typed ? d : ''}</div>`).join('');
  return page(dark, {
    back: true, title: 'Pair a shrimp',
    body: `<div style="display:flex;justify-content:center;margin-top:8px">${shot(136, 'code')}</div>
<div class="d-h" style="text-align:center;margin-top:18px">Type the code it shows</div>
<div style="display:flex;justify-content:center;gap:7px;margin-top:20px">${boxes}</div>
<div style="text-align:center;margin-top:18px;font:600 15px/20px 'Space Grotesk',sans-serif;text-decoration:underline;text-underline-offset:3px">Scan instead</div>
${padIOS(dark)}`,
  });
};

const connect = (dark) => {
  const t = tk(dark);
  const row = (s) => `<div class="d-row" style="min-height:64px">${tile(dark, s.kind)}<div class="t"><div class="d-n">${s.name}</div><div class="d-s">${s.what}</div></div>${s.connected ? `<div style="display:flex;align-items:center;gap:5px;font:600 14px/18px 'Space Grotesk',sans-serif;color:var(--dim)">${ic('check', 18, t.dim, 2.6)}Connected</div>` : '<div class="d-pill">Connect</div>'}</div>`;
  return page(dark, {
    back: true, large: 'Add a connection',
    body: `<div class="d-lab">Ready to connect</div><div class="d-card">${DATA.servers.map(row).join('')}</div>
<div class="d-lab">Anything else</div><div class="d-card"><div class="d-row" style="min-height:64px">${tile(dark, 'plug')}<div class="t"><div class="d-n">Paste a server's address</div><div class="d-s">Any MCP server works</div></div>${ic('chev', 20, t.dim, 2.4)}</div></div>
${tip('Each tool is a grant. You decide which ones ask first.', 'position:absolute;left:16px;right:16px;bottom:40px')}`,
  });
};

const login = (dark) => {
  const t = tk(dark);
  const node = (inner, name) => `<div style="display:flex;flex-direction:column;align-items:center;gap:6px;width:84px"><div style="height:72px;display:flex;align-items:center">${inner}</div><div style="font:600 12px/16px 'Space Grotesk',sans-serif;color:var(--dim)">${name}</div></div>`;
  const dots = '<div style="flex:1;height:72px;display:flex;align-items:center"><div style="flex:1;border-top:3px dotted var(--dim);opacity:.6"></div></div>';
  const big = (inner) => `<div class="d-tile" style="width:56px;height:56px;border-radius:17px">${inner}</div>`;
  const row = (icon, a, b) => `<div class="d-row" style="padding:13px 16px;align-items:flex-start">${ic(icon, 22, t.fg, 2.2)}<div class="t" style="font-size:15px;line-height:20px"><span style="font-weight:600">${a}</span> <span style="color:var(--dim)">${b}</span></div></div>`;
  return page(dark, {
    back: true, title: 'Mail',
    body: `<div style="display:flex;align-items:flex-start;padding:8px 14px 0">${node(shot(72, 'send'), 'Your shrimp')}${dots}${node(big(ic('lock', 28, t.fg, 2.2)), DATA.hub)}${dots}${node(big(kicon('mail', 30, t.fg, t.soft)), 'Mail')}</div>
<div class="d-h" style="font-size:30px;line-height:35px;margin-top:20px;padding:0 4px">Sign in to Mail</div>
<div class="d-card" style="margin-top:16px">${row('globe', `You sign in at ${DATA.site}.`, 'The password never reaches OpenShrimp.')}${row('eye', 'Reading runs on its own.', 'Sending and deleting ask on your shrimp.')}${row('lock', 'The key stays on your hub,', `kept by ${DATA.secrets.store} (${DATA.secrets.bound}).`)}</div>
<div style="position:absolute;left:16px;right:16px;bottom:40px"><div class="d-btn ink">Continue to sign in</div><div class="d-btn" style="height:44px;margin-top:4px;font-weight:500">Not now</div></div>`,
  });
};

const approvals = (dark) => {
  const pend = DATA.tools.find((x) => x.pending);
  const seg = (x) => `<div class="d-seg"><span class="${!x.asks ? 'on' : x.pending ? 'to' : ''}">Runs</span><span class="${x.asks ? 'on' : ''}">Asks</span></div>`;
  const row = (x) => `<div class="d-row" style="min-height:48px"><div class="t" style="font:600 16px/21px 'Space Grotesk',sans-serif">${x.name}</div>${seg(x)}</div>`;
  const group = (g) => `<div class="d-card">${DATA.tools.filter((x) => x.group === g).map(row).join('')}</div>`;
  return page(dark, {
    back: true, title: 'Mail', trailing: 'more', tab: 2,
    body: `<div class="d-s" style="padding:0 6px">${DATA.account} · ${DATA.tools.length} tools</div>
<div style="background:${O};color:${K};border-radius:22px;padding:14px 12px 14px 16px;display:flex;align-items:center;gap:10px;margin-top:10px"><div style="flex:1"><div style="font:700 11px/14px 'Space Grotesk',sans-serif;letter-spacing:.06em">WAITS FOR YOUR YES ON DESK</div><div style="font:700 19px/23px 'Space Grotesk',sans-serif;letter-spacing:-0.02em;margin-top:5px">Let "${pend.name}" run without asking?</div></div>${shot(82, 'change')}</div>
<div class="d-lab" style="padding-top:14px">Reads</div>${group('read')}
<div class="d-lab" style="padding-top:14px">Changes</div>${group('write')}`,
  });
};

const devices = (dark) => {
  const t = tk(dark);
  const card = (d) => `<div class="d-card" style="padding:16px;display:flex;align-items:center;gap:16px;margin-top:10px">${shot(104, d.screen)}<div style="flex:1;min-width:0"><div style="font:700 24px/28px 'Space Grotesk',sans-serif;letter-spacing:-0.025em">${d.name}</div><div class="d-s" style="margin-top:2px">${d.where}${d.battery ? ` · ${d.battery}%` : ''}</div>${d.asks ? '<div class="d-tag" style="margin-top:10px">NEEDS YOU</div>' : ''}<div style="font:600 15px/20px 'Space Grotesk',sans-serif;margin-top:${d.asks ? 4 : 10}px">${d.asks ? d.showing.replace('Asks: ', '') : d.showing}</div></div></div>`;
  return page(dark, {
    large: `Shrimps<div style="width:36px;height:36px;border-radius:18px;background:var(--ink);display:flex;align-items:center;justify-content:center">${ic('plus', 20, t.onink, 2.6)}</div>`, tab: 0,
    body: `<div style="height:4px"></div>${DATA.devices.map(card).join('')}
<div class="d-btn line" style="margin-top:16px">Pair another shrimp</div>
<div class="d-s" style="display:flex;justify-content:center;align-items:center;gap:6px;margin-top:16px">${ic('lock', 15, t.dim, 2.2)}Linked to ${DATA.hub} · encrypted</div>`,
  });
};

const apps = (dark) => page(dark, {
  large: 'Apps', tab: 1,
  body: `<div style="height:4px"></div>${DATA.apps.map((a) => `<div class="d-card" style="padding:14px 16px 14px 14px;display:flex;align-items:center;gap:14px;margin-top:10px">${shot(84, a.id)}<div style="flex:1;min-width:0"><div style="font:700 22px/26px 'Space Grotesk',sans-serif;letter-spacing:-0.02em">${a.name}</div><div class="d-s" style="color:var(--fg);margin-top:2px">${a.on ? `${a.state} · ${a.next.toLowerCase()}` : a.state}</div><div class="d-s">${a.by}</div></div><div class="d-sw ${a.on ? 'on' : ''}"></div></div>`).join('')}
${tip('Say "keep this" and I turn an answer into an app.', 'margin-top:22px')}`,
});

const settings = (dark) => {
  const t = tk(dark), r = DATA.roles, go = ic('chev', 20, t.dim, 2.4);
  const row = (tl, a, b, v, w) => `<div class="d-row" style="min-height:72px">${tl}<div class="t"><div class="d-n">${a}</div><div class="d-s">${b}</div></div><div style="text-align:right"><div style="font:600 16px/21px 'Space Grotesk',sans-serif">${v}</div><div class="d-s">${w}</div></div>${go}</div>`;
  return page(dark, {
    large: 'Settings', tab: 3,
    body: `<div class="d-lab" style="padding-top:12px">The brain</div><div class="d-card">${row(tile(dark, 'agent'), r.assistant.title, r.assistant.what, r.assistant.provider, `${r.assistant.via} · ${r.assistant.model}`)}${row(tile(dark, 'spark'), r.cheap.title, 'Headlines, rewrites', r.cheap.provider, r.cheap.model)}</div>
<div class="d-s" style="font-size:13px;line-height:18px;padding:8px 6px 0">What you say goes to ${r.assistant.provider}. Audio never leaves the hub.</div>
<div class="d-lab">Secrets</div><div class="d-card">${row(tile(dark, 'lock'), 'Secret store', 'Strongest here', DATA.secrets.store, DATA.secrets.bound)}</div>
<div class="d-lab">Hub</div><div class="d-card"><div class="d-row" style="min-height:64px"><div class="d-tile">${ic('hub', 22, t.fg, 2.2)}</div><div class="t"><div class="d-n">${DATA.hub}</div><div class="d-s">2 shrimps · link encrypted</div></div>${go}</div></div>`,
  });
};

// ---- the words on the boards ------------------------------------------------------------------
const idea = 'In between: the structure and the behaviour every phone already has (a tab bar, back, cards of rows, switches, the system keyboard), drawn once for both platforms, in the shrimp\'s colour, type and character: warm white or black, Space Grotesk, ink buttons, orange only where something needs you, and the shrimp\'s screen as a live thumbnail.';
const caps = {
  qr: ['The camera in a card', 'a familiar page around it: Cancel, a title, an outline button; the shrimp adds one line'],
  code: ['The shrimp\'s screen is the hero', 'it shows where to look; boxes in ink, the system number pad'],
  connect: ['Cards of rows', 'the shrimp\'s own icons, names in Space Grotesk, an outline pill to connect'],
  login: ['A small picture of who holds what', 'shrimp, hub, mail; then three plain sentences and one ink button'],
  approvals: ['Runs or Asks per tool', 'a two-way control in ink; the waiting change is the orange card, with the shrimp\'s own question'],
  devices: ['A card per shrimp', 'its live screen, and "needs you" in orange; the tab bar carries the same orange dot'],
  apps: ['What each app shows', 'its widget as a thumbnail, a switch in ink, the shrimp\'s hint'],
  settings: ['Two roles, two rows', 'what the role is on the left, the choice on the right; secrets and the hub below'],
};
const answers = [
  ['Navigation', 'four tabs in an opaque bar, with an orange dot where something needs you; pages with a back button; the system keyboard and pickers.'],
  ['Where the shrimp is', 'in the colour, the type, the icons, the live thumbnails of its screen, and a line of speech where a hint helps. The structure stays the one people know.'],
  ['What it costs as a PWA', 'one design and one code base for both platforms, in plain CSS without blur or mimicry, on the device\'s tokens. It matches neither platform pixel for pixel, on purpose, so it does not date with them. We own a small set of components: card, row, switch, two-way control, pill, tab bar, sheet.'],
];

module.exports = { key: 'D', name: 'Shrimp in a system shell', short: 'Hybrid', file: 'R6dHybrid', css, idea, caps, answers, screens: { qr, code, connect, login, approvals, devices, apps, settings } };
