// Round 6, direction A · Ember all the way: the shrimp's own design language carried to the
// phone. Full-width panes instead of cards and lists, one headline per screen, opaque fills, a
// surface that turns orange where something needs you, and a stage at the bottom edge: the
// shrimp rises there and speaks, between a back key and the screen's one action (the right key
// answers, as on the device). Nothing here comes from a platform. See round-6-mobile.md.
const { O, W, K, DATA, ic, kicon, rising, shot, camera, statusIOS, homeBar, phone } = require('./r6-kit.cjs');

const vars = (dark) => (dark
  ? `--bg:${K};--bg2:#1A1816;--fg:${W};--dim:#8A8580;--track:#2A2826;--off:#5A5652;--inv:${W};--oninv:${K}`
  : `--bg:${W};--bg2:#E9E3DA;--fg:${K};--dim:#5A5652;--track:#DDD7CF;--off:#B4AEA6;--inv:${K};--oninv:${W}`);
const ink = (dark) => (dark ? W : K), paper = (dark) => (dark ? K : W), paper2 = (dark) => (dark ? '#1A1816' : '#E9E3DA');

const css = `
.a{position:absolute;inset:0;font-family:'Space Grotesk',sans-serif;color:var(--fg);background:var(--bg);display:flex;flex-direction:column}
.a-top{padding:66px 28px 0;flex:none}
.a-by{display:flex;align-items:center;gap:10px;height:26px}
.a-by b{font-size:17px;line-height:22px;font-weight:600;flex:1}
.a-by span{font-size:15px;line-height:22px;font-weight:500;color:var(--dim)}
.a-h{font-size:44px;line-height:46px;font-weight:700;letter-spacing:-0.035em;margin:14px 0 0;white-space:nowrap}
.a-body{flex:1;display:flex;flex-direction:column;margin-top:22px;min-height:0}
.a-pane{padding:0 28px;display:flex;align-items:center;gap:16px;background:var(--bg);flex:none}
.a-pane.alt{background:var(--bg2)}
.a-pane.need{background:${O};color:${K}}
.a-n{font-size:26px;line-height:30px;font-weight:700;letter-spacing:-0.025em;white-space:nowrap}
.a-d{font-size:16px;line-height:21px;font-weight:500;color:var(--dim)}
.a-pane.need .a-d,.a-pane.need .a-lab{color:${K}}
.a-lab{font-size:12px;line-height:15px;font-weight:700;letter-spacing:.08em;color:var(--dim)}
.a-t{font-size:19px;line-height:25px;font-weight:600;letter-spacing:-0.01em}
.a-stage{flex:none;position:relative;padding:0 24px 30px}
.a-keys{display:flex;align-items:center;justify-content:space-between;height:56px}
.a-key{height:56px;min-width:56px;border-radius:28px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;font-size:18px;font-weight:600;white-space:nowrap}
.a-key.fill{background:var(--inv);color:var(--oninv);border-color:var(--inv);padding:0 24px}
.a-key.line{padding:0 22px}
.a-key.off{background:var(--off);border-color:var(--off);color:var(--bg);padding:0 24px}
.a-key.none{border-color:transparent}
.a-shrimp{position:absolute;left:129px;bottom:0}
.a-bub{position:relative;margin:0 auto 26px;width:max-content;max-width:310px;background:var(--inv);color:var(--oninv);border-radius:23px;padding:12px 20px;font-size:17px;line-height:22px;font-weight:600}
.a-bub::after{content:'';position:absolute;left:50%;bottom:-9px;margin-left:-10px;border:10px solid transparent;border-top-color:var(--inv);border-bottom:0}
.a-pill{height:32px;border-radius:16px;border:2px solid var(--fg);padding:0 13px;display:flex;align-items:center;font-size:14px;font-weight:600;white-space:nowrap;flex:none}
.a-pill.fill{background:var(--inv);color:var(--oninv);border-color:var(--inv)}
.a-row{display:flex;align-items:center;justify-content:space-between;height:42px}
.a-disc{width:40px;height:40px;border-radius:20px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;flex:none}
.a-disc.fill{background:var(--inv);border-color:var(--inv)}
`;

// The page: a byline as on a widget (kind icon, name, a count or step on the right), one
// headline, panes, and the stage.
const page = (dark, { kind, name, right = '', head, body, say, left = 'back', action, actionKind = 'fill' }) => {
  const f = ink(dark), p = paper(dark);
  const leftKey = left ? `<div class="a-key">${ic(left, 24, f, 2.6)}</div>` : '<div class="a-key none"></div>';
  const rightKey = action ? `<div class="a-key ${actionKind}">${action}</div>` : '<div class="a-key none"></div>';
  return phone(`<div class="a" style="${vars(dark)}">${statusIOS(f)}
<div class="a-top"><div class="a-by">${kicon(kind, 24, f, p)}<b>${name}</b><span>${right}</span></div><div class="a-h">${head}</div></div>
<div class="a-body">${body}</div>
<div class="a-stage">${say ? `<div class="a-bub">${say}</div>` : ''}<div class="a-keys">${leftKey}${rightKey}</div><div class="a-shrimp">${rising(132, O, K, 0.6)}</div></div>
${homeBar(f)}</div>`, p);
};
const pane = (cls, h, inner, extra = '') => `<div class="a-pane ${cls}" style="height:${h}px;${extra}">${inner}</div>`;
const col = (inner, extra = '') => `<div style="flex:1;min-width:0;${extra}">${inner}</div>`;

const qr = (dark) => page(dark, {
  kind: 'device', name: 'Pair a shrimp', right: '1 of 2', head: 'Show me<br>the code',
  body: `<div style="margin:14px auto 0;width:292px;height:292px;border-radius:56px;overflow:hidden;position:relative;box-shadow:0 0 0 10px #0a0a0b,0 0 0 14px #fbfbfb,0 0 0 15px #bdbdbd;flex:none">${camera(146, 150, 150)}</div>
<div class="a-d" style="padding:30px 28px 0;font-size:17px;line-height:23px">It is on your shrimp's screen for five minutes.</div>`,
  say: 'Hold it inside the square.', action: 'Type it', actionKind: 'line',
});

const code = (dark) => {
  const f = ink(dark);
  const digits = DATA.code.split('').map((d, i) => `<div style="width:44px;${i === 3 ? 'margin-left:14px' : ''}"><div style="height:60px;font-size:54px;line-height:60px;font-weight:700;letter-spacing:-0.03em;text-align:center">${i < DATA.typed ? d : ''}</div><div style="height:4px;border-radius:2px;background:${i < DATA.typed ? f : i === DATA.typed ? O : 'var(--off)'}"></div></div>`).join('');
  const key = (d) => `<div style="height:62px;border-radius:31px;background:var(--bg2);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:600">${d}</div>`;
  return page(dark, {
    kind: 'device', name: 'Pair a shrimp', right: '1 of 2', head: 'Type the code',
    body: `<div style="display:flex;align-items:center;gap:14px;padding:0 28px;margin-top:-6px"><div class="a-d" style="flex:1;font-size:17px;line-height:23px">Your shrimp shows<br>six digits.</div>${shot(76, 'code')}</div>
<div style="display:flex;gap:8px;padding:14px 28px 0;justify-content:center">${digits}</div>
<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:24px 28px 0">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(key).join('')}<div></div>${key(0)}<div style="height:62px;display:flex;align-items:center;justify-content:center">${ic('del', 30, f, 2.2)}</div></div>`,
    action: 'Pair', actionKind: 'off',
  });
};

const connect = (dark) => {
  const f = ink(dark), p = paper(dark), p2 = paper2(dark);
  const rows = DATA.servers.map((s, i) => pane(i % 2 ? 'alt' : '', 80, `${kicon(s.kind, 34, f, i % 2 ? p2 : p)}${col(`<div class="a-n">${s.name}</div><div class="a-d">${s.connected ? `Connected · ${s.tools} tools` : s.what}</div>`)}${s.connected ? `<div class="a-disc fill">${ic('check', 22, p, 3)}</div>` : `<div class="a-disc">${ic('plus', 22, f, 2.6)}</div>`}`)).join('');
  return page(dark, {
    kind: 'plug', name: 'Reach', right: '1 connected', head: 'What should<br>it reach?',
    body: `${rows}${pane('', 80, `${kicon('plug', 34, f, p)}${col('<div class="a-n">Something else</div><div class="a-d">Paste a server\'s address</div>')}${ic('chev', 26, f, 2.6)}`)}`,
    say: 'Pick one. You sign in next.',
  });
};

const login = (dark) => {
  const f = ink(dark);
  const line = (cls, icon, text) => pane(cls, 104, `${ic(icon, 32, f, 2.4)}${col(`<div class="a-t">${text}</div>`)}`);
  return page(dark, {
    kind: 'mail', name: 'Mail', right: '2 of 3', head: 'Sign in<br>to Mail',
    body: `${line('alt', 'globe', `You sign in on ${DATA.site}, not here.`)}${line('', 'eye', 'Reading runs by itself. Sending and deleting ask you first.')}${line('alt', 'lock', `The key stays in your hub: ${DATA.secrets.store}, ${DATA.secrets.bound}.`)}`,
    say: 'I never see your password.', action: 'Sign in',
  });
};

const approvals = (dark) => {
  const runs = DATA.tools.filter((t) => !t.asks), asks = DATA.tools.filter((t) => t.asks && !t.pending), pend = DATA.tools.find((t) => t.pending);
  const row = (t, label) => `<div class="a-row"><div class="a-t">${t.name}</div><div class="a-pill">${label}</div></div>`;
  return page(dark, {
    kind: 'mail', name: 'Mail', right: `${DATA.tools.length} tools`, head: 'Who asks first',
    body: `<div class="a-pane alt" style="display:block;padding:16px 28px 10px"><div class="a-lab" style="margin-bottom:6px">RUNS WITHOUT ASKING · ${runs.length}</div>${runs.map((t) => row(t, 'Ask first')).join('')}</div>
${pane('need', 112, `${col(`<div class="a-lab">WAITS FOR YOUR YES</div><div class="a-t" style="font-weight:700;margin-top:4px">${pend.name}:<br>run without asking?</div>`)}${shot(84, 'change')}`)}
<div class="a-pane" style="display:block;padding:16px 28px 10px"><div class="a-lab" style="margin-bottom:6px">ASKS ON YOUR SHRIMP · ${asks.length}</div>${asks.map((t) => row(t, 'Let run')).join('')}</div>`,
  });
};

const devices = (dark) => {
  const rows = DATA.devices.map((d, i) => pane(d.asks ? 'need' : i % 2 ? '' : 'alt', 164, `${shot(116, d.screen)}${col(`<div class="a-n" style="font-size:30px;line-height:34px">${d.name}</div><div class="a-d" style="margin-top:2px">${d.where}${d.battery ? ` · ${d.battery}%` : ''}</div><div class="a-t" style="font-size:17px;line-height:22px;margin-top:8px">${d.showing}</div>`)}`)).join('');
  return page(dark, { kind: 'device', name: 'Shrimps', right: `${DATA.devices.length}`, head: 'Your shrimps', body: rows, left: 'stack', action: 'Pair' });
};

const apps = (dark) => {
  const f = ink(dark), p = paper(dark), p2 = paper2(dark);
  const rows = DATA.apps.map((a, i) => pane(i % 2 ? '' : 'alt', 132, `${kicon(a.kind, 40, f, i % 2 ? p : p2)}${col(`<div class="a-n" style="font-size:30px;line-height:34px">${a.name}</div><div class="a-d" style="margin-top:2px">${a.on ? `${a.state} · ${a.next.toLowerCase()}` : a.next}</div><div class="a-d">${a.by}</div>`)}<div class="a-pill ${a.on ? 'fill' : ''}" style="align-self:flex-start;margin-top:26px">${a.on ? 'On' : 'Paused'}</div>`)).join('');
  return page(dark, { kind: 'app', name: 'Apps', right: `${DATA.apps.length}`, head: 'Your apps', body: rows, left: 'stack', say: 'Say "keep this" and an answer becomes an app.' });
};

const settings = (dark) => {
  const f = ink(dark), r = DATA.roles;
  const row = (cls, lab, name, detail, go = true) => pane(cls, 112, `${col(`<div class="a-lab">${lab}</div><div class="a-n" style="margin-top:5px">${name}</div><div class="a-d">${detail}</div>`)}${go ? ic('chev', 26, f, 2.6) : ''}`);
  return page(dark, {
    kind: 'settings', name: 'Settings', right: DATA.hub, head: 'The brain',
    body: `${row('alt', 'THE ASSISTANT', r.assistant.provider, `over ${r.assistant.via} · model ${r.assistant.model}`)}${row('', 'THE CHEAP MODEL', r.cheap.provider, `${r.cheap.model} · ${r.cheap.address}`)}${row('alt', 'SECRETS ARE KEPT BY', DATA.secrets.store, `${DATA.secrets.bound} · the strongest store this hub has`)}${pane('', 96, col(`<div class="a-lab">WHAT LEAVES THE HUB</div><div class="a-d" style="margin-top:5px;color:var(--fg)">What you say goes to ${r.assistant.provider}. Audio never leaves.</div>`))}`,
    left: 'stack',
  });
};

// ---- the words on the boards ------------------------------------------------------------------
const idea = 'The device\'s look carried to the phone, nothing borrowed from a platform: full-width panes in the two calm tones, one headline per screen, opaque fills, and orange only where something needs you. The shrimp rises at the bottom edge and speaks; beside it sit a back key and the screen\'s one action.';
const caps = {
  qr: ['The viewfinder is a shrimp', 'the camera looks through the device\'s own shape, and the shrimp says the one hint'],
  code: ['Our own keypad', 'big digits over bars, as on the device; no system keyboard, so the keypad is ours to draw and keep'],
  connect: ['Panes, not a list', 'one server per pane, in the two calm tones; a disc adds one or says it is connected'],
  login: ['Three statements', 'what happens, what asks, where the key stays; the right key is the one action'],
  approvals: ['Two panes and an orange one', 'what runs, what asks, and between them the change that waits for your Yes'],
  devices: ['The surface is the status', 'the simulator asks, so its whole pane is orange, as its screen is'],
  apps: ['A pane per app', 'its state as a pill; new apps come from talking to the shrimp, and it says so'],
  settings: ['The brain in four panes', 'a small label, the choice as the headline, the detail under it'],
};
const answers = [
  ['Navigation', 'no tab bar. A home stack of panes leads to each section; the keys at the bottom are back (or home) and, on the right, the screen\'s one action: the side the device answers on.'],
  ['Where the shrimp is', 'everywhere: its type, its panes, its surfaces, its voice. The phone reads as a bigger shrimp.'],
  ['What it costs as a PWA', 'everything is ours to design, build and test: the keypad, focus and screen readers, scrolling inside panes, text scaling. One code base that looks the same on both platforms and never dates when a platform restyles; but nothing comes free, and it feels like neither phone.'],
];

module.exports = { key: 'A', name: 'Ember all the way', short: 'Ember', file: 'R6aEmber', css, idea, caps, answers, screens: { qr, code, connect, login, approvals, devices, apps, settings } };
