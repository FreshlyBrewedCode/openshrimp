// Round 6, direction B · Liquid glass: native-leaning for iOS, in the style of iOS 26. System
// type (Inter stands in for SF Pro on the boards), large titles, inset grouped lists, sheets,
// a floating tab bar and round toolbar buttons of glass. The shrimp gives its orange as the
// tint and shows up as a thumbnail; everything else is the system's. The glass here is what a
// web app can do (blur, saturation, a bright edge), not the system's refraction: see
// round-6-mobile.md.
const { O, DATA, ic, shot, camera, corners, statusIOS, homeBar, phone, padIOS } = require('./r6-kit.cjs');

const vars = (dark) => (dark
  ? '--bg:#000;--card:#1C1C1E;--fg:#fff;--dim:#98989F;--sep:rgba(84,84,88,.6);--tint:#FF7F57;--fill:rgba(118,118,128,.28);--glass:rgba(58,58,62,.52);--edge:rgba(255,255,255,.1);--top:rgba(255,255,255,.24);--sel:rgba(255,255,255,.13);--tile:linear-gradient(#636366,#48484A)'
  : '--bg:#F2F2F7;--card:#fff;--fg:#000;--dim:#6C6C70;--sep:rgba(60,60,67,.16);--tint:#E04E1B;--fill:rgba(118,118,128,.14);--glass:rgba(255,255,255,.6);--edge:rgba(255,255,255,.55);--top:rgba(255,255,255,.95);--sel:rgba(0,0,0,.07);--tile:linear-gradient(#8E8E93,#6C6C70)');
const fg = (dark) => (dark ? '#fff' : '#000'), dim = (dark) => (dark ? '#98989F' : '#6C6C70'), tint = (dark) => (dark ? '#FF7F57' : '#E04E1B');

const css = `
.b{position:absolute;inset:0;font-family:Inter,sans-serif;color:var(--fg);background:var(--bg);letter-spacing:-0.01em}
.b-glass{background:var(--glass);-webkit-backdrop-filter:blur(20px) saturate(190%);backdrop-filter:blur(20px) saturate(190%);box-shadow:inset 0 0 0 1px var(--edge),inset 0 1.5px 0 0 var(--top),0 8px 28px rgba(0,0,0,.16)}
.b-circ{width:44px;height:44px;border-radius:22px;display:flex;align-items:center;justify-content:center;flex:none}
.b-bar{position:absolute;top:54px;left:16px;right:16px;height:44px;display:flex;align-items:center;justify-content:space-between;z-index:20}
.b-bar b{position:absolute;left:60px;right:60px;text-align:center;font-size:17px;font-weight:600}
.b-large{font-size:34px;line-height:41px;font-weight:700;letter-spacing:-0.025em;padding:0 20px}
.b-body{position:absolute;top:104px;left:0;right:0;bottom:0;overflow:hidden}
.b-list{padding:0 16px}
.b-group{background:var(--card);border-radius:26px;overflow:hidden}
.b-row{min-height:46px;padding:0 16px;display:flex;align-items:center;gap:12px;position:relative;font-size:17px;line-height:22px}
.b-row+.b-row::before{content:'';position:absolute;left:16px;right:0;top:0;height:1px;background:var(--sep)}
.b-row.ti+.b-row.ti::before{left:62px}
.b-row .t{flex:1;min-width:0}
.b-row .s{font-size:13px;line-height:18px;color:var(--dim)}
.b-row .v{color:var(--dim);display:flex;align-items:center;gap:6px;white-space:nowrap}
.b-hd{font-size:13px;line-height:18px;font-weight:600;color:var(--dim);padding:18px 16px 7px}
.b-ft{font-size:13px;line-height:18px;color:var(--dim);padding:7px 16px 0}
.b-tile{width:34px;height:34px;border-radius:9px;background:var(--tile);display:flex;align-items:center;justify-content:center;flex:none}
.b-sw{width:51px;height:31px;border-radius:16px;background:var(--fill);position:relative;flex:none}
.b-sw::after{content:'';position:absolute;top:2px;left:2px;width:27px;height:27px;border-radius:14px;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.22)}
.b-sw.on{background:${O}}
.b-sw.on::after{left:22px}
.b-tabs{position:absolute;left:20px;right:20px;bottom:24px;height:62px;border-radius:31px;display:flex;padding:4px;z-index:30}
.b-tab{flex:1;border-radius:27px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:10px;line-height:12px;font-weight:600;color:var(--fg)}
.b-tab.on{background:var(--sel);color:var(--tint)}
.b-btn{height:50px;border-radius:25px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:17px;font-weight:600}
.b-btn.fill{background:${O};color:#fff}
.b-btn.soft{background:var(--fill);color:var(--tint)}
.b-add{height:30px;border-radius:15px;background:var(--fill);color:var(--tint);font-size:15px;font-weight:600;padding:0 15px;display:flex;align-items:center;flex:none}
.b-grab{width:36px;height:5px;border-radius:3px;background:var(--dim);opacity:.5;margin:0 auto}
`;

const circ = (icon, c, extra = '') => `<div class="b-circ b-glass" style="${extra}">${ic(icon, 22, c, 2.2)}</div>`;
const tile = (icon, bg = '') => `<div class="b-tile" style="${bg ? `background:${bg}` : ''}">${ic(icon, 20, '#fff', 2)}</div>`;
const TABS = [['device', 'Shrimps'], ['apps', 'Apps'], ['plug', 'Connections'], ['settings', 'Settings']];
const tabs = (dark, on) => `<div class="b-tabs b-glass">${TABS.map(([icon, name], i) => `<div class="b-tab ${i === on ? 'on' : ''}">${ic(icon, 24, i === on ? tint(dark) : fg(dark), 2)}${name}</div>`).join('')}</div>`;
// A page in a navigation stack: round glass buttons, a large title, the tab bar floating over
// the list.
const page = (dark, { back, trailing, title, sub, body, tab }) => phone(`<div class="b" style="${vars(dark)}">${statusIOS(fg(dark))}
<div class="b-bar">${back ? circ('back', fg(dark)) : '<div></div>'}${trailing ? circ(trailing, fg(dark)) : '<div></div>'}</div>
<div class="b-body"><div class="b-large">${title}</div>${sub ? `<div style="font-size:15px;line-height:20px;color:var(--dim);padding:0 20px">${sub}</div>` : ''}<div class="b-list" style="margin-top:${sub ? 14 : 8}px">${body}</div></div>
${tab === undefined ? '' : tabs(dark, tab)}${homeBar(fg(dark))}</div>`, dark ? '#000' : '#F2F2F7');

const qr = (dark) => phone(`<div class="b" style="${vars(dark)};background:#000">${camera(195, 318, 176)}${corners(86, 209, 218, 218, 40, 34, 4)}${statusIOS('#fff')}
<div class="b-bar" style="--glass:rgba(40,40,44,.45);--edge:rgba(255,255,255,.14);--top:rgba(255,255,255,.3)">${circ('close', '#fff')}<b style="color:#fff">Pair Shrimp</b>${circ('torch', '#fff')}</div>
<div class="b-glass" style="position:absolute;left:10px;right:10px;bottom:10px;border-radius:40px;padding:10px 22px 34px">
<div class="b-grab"></div>
<div style="font-size:22px;line-height:28px;font-weight:700;letter-spacing:-0.02em;margin-top:18px">Scan the Code on Your Shrimp</div>
<div style="font-size:15px;line-height:20px;color:var(--fg);opacity:.72;margin-top:6px">Hold your shrimp's screen in the frame. It shows the code for five minutes.</div>
<div class="b-btn soft" style="margin-top:18px;color:var(--fg);background:${dark ? 'rgba(255,255,255,.16)' : 'rgba(255,255,255,.6)'}">${ic('keyboard', 22, fg(dark), 2)}Enter Code Instead</div>
</div>${homeBar(fg(dark))}</div>`, '#000');

const code = (dark) => {
  const boxes = DATA.code.split('').map((d, i) => `<div style="width:48px;height:58px;border-radius:14px;background:var(--card);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:600;${i === 3 ? 'margin-left:10px;' : ''}${i === DATA.typed ? `box-shadow:0 0 0 2.5px ${tint(dark)}` : ''}">${i < DATA.typed ? d : ''}</div>`).join('');
  return phone(`<div class="b" style="${vars(dark)}">${statusIOS(fg(dark))}
<div class="b-bar">${circ('back', fg(dark))}<b>Pair Shrimp</b><div></div></div>
<div class="b-body" style="text-align:center"><div style="display:flex;justify-content:center;margin-top:14px">${shot(92, 'code')}</div>
<div style="font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.025em;margin-top:18px">Enter the Code<br>From Your Shrimp</div>
<div style="font-size:15px;line-height:20px;color:var(--dim);margin-top:6px">The six digits on its screen.</div>
<div style="display:flex;justify-content:center;gap:7px;margin-top:24px">${boxes}</div>
<div style="font-size:17px;color:var(--tint);margin-top:24px">Scan Instead</div></div>
${padIOS(dark)}${homeBar(fg(dark))}</div>`, dark ? '#000' : '#F2F2F7');
};

// The list a sheet shows; also what lies under the login sheet.
const addSheet = (dark) => {
  const row = (s) => `<div class="b-row ti" style="min-height:60px">${tile(s.kind)}<div class="t"><div>${s.name}</div><div class="s">${s.what}</div></div>${s.connected ? `<div class="v" style="font-size:15px">Connected${ic('check', 18, dim(dark), 2.4)}</div>` : '<div class="b-add">Add</div>'}</div>`;
  return `<div style="position:absolute;left:12px;right:12px;top:54px;height:30px;border-radius:14px;background:var(--bg);opacity:.45"></div>
<div style="position:absolute;left:0;right:0;top:64px;bottom:0;border-radius:38px 38px 0 0;background:var(--bg);overflow:hidden">
<div class="b-bar" style="top:14px">${circ('close', fg(dark))}<b>Add Connection</b><div></div></div>
<div class="b-list" style="margin-top:74px">
<div style="height:44px;border-radius:22px;background:var(--fill);display:flex;align-items:center;gap:8px;padding:0 14px;font-size:17px;color:var(--dim)">${ic('search', 20, dim(dark), 2)}Search or Paste an Address</div>
<div class="b-hd">Suggested</div><div class="b-group">${DATA.servers.map(row).join('')}</div>
<div class="b-hd">Other</div><div class="b-group"><div class="b-row ti" style="min-height:52px">${tile('link')}<div class="t">Add by Address…</div>${ic('chev', 18, dim(dark), 2.4)}</div></div>
<div class="b-ft">Connections are MCP servers that your hub talks to. Each tool is a grant you can change.</div>
</div></div>`;
};
const connect = (dark) => phone(`<div class="b" style="${vars(dark)};background:#000">${statusIOS('#fff')}${addSheet(dark)}${homeBar(fg(dark))}</div>`, '#000');

const login = (dark) => {
  const row = (k, v) => `<div class="b-row"><div class="t">${k}</div><div class="v" style="font-size:15px">${v}</div></div>`;
  return phone(`<div class="b" style="${vars(dark)};background:#000">${statusIOS('#fff')}${addSheet(dark)}
<div style="position:absolute;inset:0;background:rgba(0,0,0,${dark ? 0.45 : 0.22})"></div>
<div class="b-glass" style="position:absolute;left:8px;right:8px;bottom:8px;top:318px;border-radius:42px;padding:10px 20px 0;text-align:center;--glass:${dark ? 'rgba(44,44,48,.72)' : 'rgba(250,250,252,.74)'}">
<div class="b-grab"></div>
<div style="display:flex;justify-content:center;margin-top:20px"><div class="b-tile" style="width:60px;height:60px;border-radius:15px">${ic('mail', 34, '#fff', 1.9)}</div></div>
<div style="font-size:28px;line-height:34px;font-weight:700;letter-spacing:-0.025em;margin-top:12px">Connect Mail</div>
<div style="font-size:15px;line-height:20px;color:var(--fg);opacity:.7;margin-top:6px">You'll sign in at ${DATA.site}. Your password never reaches OpenShrimp.</div>
<div class="b-group" style="margin-top:16px;text-align:left;background:${dark ? 'rgba(118,118,128,.24)' : 'rgba(255,255,255,.7)'}">${row('Reading', 'Runs on Its Own')}${row('Send and Delete', 'Ask on Your Shrimp')}${row('Key Kept In', DATA.secrets.store)}</div>
<div class="b-btn fill" style="margin-top:18px">Continue to Sign In</div>
<div style="font-size:17px;color:var(--tint);margin-top:14px">Not Now</div>
</div>${homeBar(fg(dark))}</div>`, '#000');
};

const approvals = (dark) => {
  const pend = DATA.tools.find((t) => t.pending);
  const row = (t) => `<div class="b-row" style="min-height:50px"><div class="t">${t.name}</div><div class="v" style="${t.asks ? 'color:var(--fg)' : ''}">${t.pending ? ic('wait', 17, tint(dark), 2) : ''}${t.asks ? 'Ask' : 'Run'}${ic('updown', 16, dim(dark), 2)}</div></div>`;
  const group = (g) => DATA.tools.filter((t) => t.group === g).map(row).join('');
  return page(dark, {
    back: true, trailing: 'more', title: 'Mail', sub: DATA.account, tab: 2,
    body: `<div class="b-group"><div class="b-row ti" style="min-height:64px">${tile('wait', O)}<div class="t"><div>Waiting for Your Shrimp</div><div class="s">${pend.name}: Ask → Run</div></div><div style="color:var(--tint);font-size:15px">Cancel</div></div></div>
<div class="b-hd">Read</div><div class="b-group">${group('read')}</div>
<div class="b-hd">Write</div><div class="b-group">${group('write')}</div>
<div class="b-ft">Tools set to Ask wait for a Yes on your shrimp. Changing a tool to Run is confirmed there too.</div>`,
  });
};

const devices = (dark) => page(dark, {
  trailing: 'plus', title: 'Shrimps', tab: 0,
  body: `<div class="b-group">${DATA.devices.map((d) => `<div class="b-row" style="min-height:72px;gap:14px">${shot(48, d.screen)}<div class="t"><div style="font-weight:600">${d.name}</div><div class="s" style="font-size:15px;line-height:20px;${d.asks ? 'color:var(--tint)' : ''}">${d.showing}</div></div><div class="v" style="font-size:15px">${d.battery ? `${d.battery}%` : ''}${ic('chev', 18, dim(dark), 2.4)}</div></div>`).join('')}</div>
<div class="b-group" style="margin-top:22px"><div class="b-row" style="min-height:52px;color:var(--tint)">Pair a Shrimp…</div></div>
<div class="b-ft">Both shrimps are linked to ${DATA.hub}. The link is encrypted.</div>`,
});

const apps = (dark) => page(dark, {
  title: 'Apps', tab: 1,
  body: `<div class="b-group">${DATA.apps.map((a) => `<div class="b-row ti" style="min-height:64px">${tile(a.kind)}<div class="t"><div>${a.name}</div><div class="s">${a.on ? `${a.state} · ${a.next}` : a.state}</div></div><div class="b-sw ${a.on ? 'on' : ''}"></div></div>`).join('')}</div>
<div class="b-ft">Apps run on your hub without the assistant. For a new one, ask your shrimp to keep an answer.</div>`,
});

const settings = (dark) => {
  const r = DATA.roles, go = ic('chev', 18, dim(dark), 2.4);
  const row = (k, v, chev = true) => `<div class="b-row"><div class="t">${k}</div><div class="v">${v}${chev ? go : ''}</div></div>`;
  return page(dark, {
    title: 'Settings', tab: 3,
    body: `<div class="b-hd" style="padding-top:6px">Assistant</div><div class="b-group">${row('Agent', r.assistant.provider)}${row('Connection', r.assistant.via, false)}${row('Model', r.assistant.model)}</div><div class="b-ft">The session you talk to.</div>
<div class="b-hd">Cheap Model</div><div class="b-group">${row('Provider', r.cheap.provider)}${row('Address', r.cheap.address, false)}${row('Model', r.cheap.model)}</div><div class="b-ft">Writes headlines and short rewrites.</div>
<div class="b-hd">Secrets</div><div class="b-group">${row('Store', DATA.secrets.store)}${row('Bound To', 'Host Key', false)}</div><div class="b-ft">Chosen by your hub: the strongest store it has.</div>
<div class="b-hd">Hub</div><div class="b-group">${row('Name', DATA.hub)}</div>`,
  });
};

// ---- the words on the boards ------------------------------------------------------------------
const idea = 'Native-leaning for iOS, in the style of iOS 26: large titles, inset grouped lists, sheets, a floating tab bar and round toolbar buttons of glass. The shrimp gives its orange as the tint and appears as a thumbnail. Inter stands in for SF Pro; the glass is what a web app can do (blur, saturation, a bright edge), not the system\'s refraction.';
const caps = {
  qr: ['Glass over the camera', 'round glass buttons and a glass sheet: where blur and a bright edge show best'],
  code: ['The system all the way', 'six boxes, the system number pad, the tint on the box that waits'],
  connect: ['A sheet with an inset list', 'a search field, suggested servers with Add, anything else by address'],
  login: ['A glass sheet over the list', 'one filled button in the tint; the list shows through, blurred'],
  approvals: ['A menu per tool', 'Run or Ask as a pull-down value; the waiting change is a row; the list runs on under the glass tab bar'],
  devices: ['Two rows', 'a thumbnail of each screen, the ask in the tint; much calm space, little shrimp'],
  apps: ['Rows with switches', 'the system switch in orange; the footer says where apps come from'],
  settings: ['Settings as iOS writes them', 'a group per role, a value and a chevron per row, a footer per group'],
};
const answers = [
  ['Navigation', 'four tabs in a floating glass bar, pages pushed with a round back button, sheets for adding and pairing.'],
  ['Where the shrimp is', 'in the tint, the thumbnails and the words. On a plain list the glass has little to show; it lives over the camera and in sheets.'],
  ['What it costs as a PWA', 'a web app gets blur, saturation and bright edges (backdrop-filter), not the lensing, the bars that morph, or the system\'s automatic contrast; the system font and keyboard come free only on Apple devices. On Android this look is foreign: a second skin to keep, or an iOS look for everyone. It dates when Apple restyles.'],
];

module.exports = { key: 'B', name: 'Liquid glass', short: 'Liquid glass', file: 'R6bGlass', css, idea, caps, answers, screens: { qr, code, connect, login, approvals, devices, apps, settings } };
