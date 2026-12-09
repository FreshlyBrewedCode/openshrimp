// Round 6, second pass: direction A (Ember all the way) refined after the user's review. What
// changed against r6-a-ember.cjs: the shrimp is off screen (it comes for the first run and for
// the hand-over after a pairing, nothing else), so the bottom strip is the back key and the
// screen's one action; the typed code uses the system's number pad; approvals get filter chips
// and a Runs | Asks control per row; "Connections" is the word; plain titles for places.
// New here: the first run, the home stack and answering an ask. See round-6-mobile.md.
const { O, W, K, DATA, ic, kicon, rising, mini, SCREEN: KIT, qr: qrcode, camera, statusIOS, homeBar, phone, padIOS } = require('./r6-kit.cjs');
const { ashrimp, say, dimmed } = require('./r5c-boards.cjs');

// The shrimp's screens of the kit, and the ones this pass adds further down. On the orange
// surface everything is black, the byline's name too: the kit leaves it warm white, which a
// thumbnail forgives and the device at its own size does not.
const onOrange = (draw) => () => { const [html, bg] = draw(); return [`<div style="color:${K}">${html}</div>`, bg]; };
const SCREEN = { ...KIT, trash: onOrange(KIT.trash), change: onOrange(KIT.change), send: onOrange(KIT.send) };
const shot = (px, name) => mini(px, ...SCREEN[name]());

const OFF_O = '#C9502C'; // "track on orange": the second tone and the dimmed button on orange
const vars = (dark) => (dark
  ? `--bg:${K};--bg2:#1A1816;--fg:${W};--dim:#8A8580;--off:#5A5652;--inv:${W};--oninv:${K}`
  : `--bg:${W};--bg2:#E9E3DA;--fg:${K};--dim:#5A5652;--off:#B4AEA6;--inv:${K};--oninv:${W}`);
const NEED = `--bg:${O};--bg2:${OFF_O};--fg:${K};--dim:${K};--off:${OFF_O};--inv:${K};--oninv:${O}`;
const ink = (dark) => (dark ? W : K), paper = (dark) => (dark ? K : W), paper2 = (dark) => (dark ? '#1A1816' : '#E9E3DA');

const css = `
.r{position:absolute;left:0;right:0;top:0;bottom:0;font-family:'Space Grotesk',sans-serif;color:var(--fg);background:var(--bg);display:flex;flex-direction:column}
.r-top{padding:66px 28px 0;flex:none}
.r-by{display:flex;align-items:center;gap:10px;height:26px}
.r-by b{font-size:17px;line-height:22px;font-weight:600;flex:1;white-space:nowrap}
.r-by span{font-size:15px;line-height:22px;font-weight:500;color:var(--dim);white-space:nowrap}
.r-h{font-size:44px;line-height:46px;font-weight:700;letter-spacing:-0.035em;margin:14px 0 0;white-space:nowrap}
.r-sub{font-size:17px;line-height:23px;font-weight:500;color:var(--dim);margin-top:8px}
.r-body{flex:1;display:flex;flex-direction:column;margin-top:22px;min-height:0;overflow:hidden}
.r-pane{padding:0 28px;display:flex;align-items:center;gap:16px;background:var(--bg);color:var(--fg);flex:none}
.r-pane.alt{background:var(--bg2)}
.r-need{${NEED};background:${O};color:${K}}
.r-n{font-size:26px;line-height:30px;font-weight:700;letter-spacing:-0.025em;white-space:nowrap}
.r-d{font-size:16px;line-height:21px;font-weight:500;color:var(--dim)}
.r-lab{font-size:12px;line-height:15px;font-weight:700;letter-spacing:.08em;color:var(--dim)}
.r-t{font-size:18px;line-height:24px;font-weight:600;letter-spacing:-0.01em}
.r-strip{flex:none;display:flex;align-items:center;gap:10px;padding:12px 24px 30px;position:relative;z-index:2}
.r-key{height:56px;min-width:56px;border-radius:28px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;gap:8px;font-size:18px;font-weight:600;white-space:nowrap;flex:none}
.r-key.fill{background:var(--inv);color:var(--oninv);border-color:var(--inv);padding:0 26px}
.r-key.line{padding:0 22px}
.r-key.dim{border-color:var(--off);color:var(--off);padding:0 22px}
.r-sp{flex:1}
.r-chip{height:36px;border-radius:18px;border:2px solid var(--fg);padding:0 14px;display:flex;align-items:center;gap:7px;font-size:15px;font-weight:600;white-space:nowrap;flex:none}
.r-chip.on{background:var(--inv);color:var(--oninv);border-color:var(--inv)}
.r-seg{display:flex;height:34px;border-radius:17px;border:2px solid var(--fg);padding:2px;flex:none;font-size:15px;line-height:20px;font-weight:600}
.r-seg span{width:52px;display:flex;align-items:center;justify-content:center;border-radius:13px}
.r-seg span.on{background:var(--inv);color:var(--oninv)}
.r-row{display:flex;align-items:center;justify-content:space-between;height:44px;gap:12px}
.r-disc{width:40px;height:40px;border-radius:20px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;flex:none}
.r-disc.fill{background:var(--inv);border-color:var(--inv)}
.r-shrimp{position:absolute;bottom:0;z-index:1}
.r-bub{position:relative;z-index:2;flex:none;margin:0 auto;width:max-content;max-width:318px;background:var(--inv);color:var(--oninv);border-radius:24px;padding:13px 20px;font-size:17px;line-height:22px;font-weight:600}
.r-bub::after{content:'';position:absolute;left:50%;bottom:-10px;margin-left:-11px;border:11px solid transparent;border-top-color:var(--inv);border-bottom:0}
.r-bub.big{max-width:326px;border-radius:30px;padding:17px 24px 19px;font-size:24px;line-height:29px;font-weight:700;letter-spacing:-0.02em}
`;

// The page: a byline as on a widget (kind icon, whose page this is, a count or a step), one
// headline, panes, and the strip: back on the left, the screen's one action on the right.
// `need`: the whole screen takes the orange surface (an ask). `stage`: the shrimp is up (only
// in the first run and at the hand-over). `pad`: the system's number pad is up.
const page = (dark, { kind, name, right = '', head, sub, body, back = true, action, actionKind = 'fill', keys, need = false, stage, pad, strip = true }) => {
  const f = need ? K : ink(dark), p = need ? O : paper(dark);
  const backKey = back ? `<div class="r-key">${ic('back', 24, f, 2.6)}</div>` : '';
  const right2 = keys ?? (action ? `<div class="r-key ${actionKind}">${action}</div>` : '');
  const shrimp = stage ? `<div class="r-shrimp" style="left:${(390 - stage.size) / 2}px">${rising(stage.size, O, K, stage.rise ?? 0.6)}</div>` : '';
  const bub = stage && stage.say ? `<div class="r-bub${stage.big ? ' big' : ''}" style="margin-bottom:${Math.round(stage.size * (stage.rise ?? 0.6)) - 98 + 20}px">${stage.say}</div>` : '';
  return phone(`<div class="r${need ? ' r-need' : ''}" style="${vars(dark)}${need ? `;${NEED}` : ''}${pad ? ';bottom:296px' : ''}">${statusIOS(f)}
<div class="r-top"><div class="r-by">${kicon(kind, 24, f, p)}<b>${name}</b><span>${right}</span></div>${head ? `<div class="r-h">${head}</div>` : ''}${sub ? `<div class="r-sub">${sub}</div>` : ''}</div>
<div class="r-body">${body}</div>${bub}
${strip ? `<div class="r-strip"${pad ? ' style="padding-bottom:12px"' : ''}>${backKey}<div class="r-sp"></div>${right2}</div>` : ''}${shrimp}</div>
${pad ?? ''}${homeBar(pad ? (dark ? '#fff' : '#000') : f)}`, p);
};
const pane = (cls, h, inner, extra = '') => `<div class="r-pane ${cls}" style="height:${h}px;${extra}">${inner}</div>`;
const col = (inner, extra = '') => `<div style="flex:1;min-width:0;${extra}">${inner}</div>`;
const seg = (a, b, first) => `<div class="r-seg"><span class="${first ? 'on' : ''}">${a}</span><span class="${first ? '' : 'on'}">${b}</span></div>`;

// ---- the screens of the first pass, redrawn ----------------------------------------------------
const viewfinder = `<div style="margin:14px auto 0;width:292px;height:292px;border-radius:56px;overflow:hidden;position:relative;box-shadow:0 0 0 10px #0a0a0b,0 0 0 14px #fbfbfb,0 0 0 15px #bdbdbd;flex:none">${camera(146, 150, 150)}</div>`;
const scan = (dark, o = {}) => page(dark, {
  kind: 'device', name: 'Pair a shrimp', right: '1 of 2', head: 'Scan the code',
  body: `${viewfinder}${o.stage ? '' : '<div class="r-d" style="padding:30px 28px 0;font-size:17px;line-height:23px">Your shrimp shows it for five minutes.</div>'}`,
  action: 'Type it', actionKind: 'line', stage: o.stage,
});

const code = (dark) => {
  const f = ink(dark);
  const digits = DATA.code.split('').map((d, i) => `<div style="width:44px;${i === 3 ? 'margin-left:14px' : ''}"><div style="height:60px;font-size:54px;line-height:60px;font-weight:700;letter-spacing:-0.03em;text-align:center">${i < DATA.typed ? d : ''}</div><div style="height:4px;border-radius:2px;background:${i < DATA.typed ? f : i === DATA.typed ? O : 'var(--off)'}"></div></div>`).join('');
  return page(dark, {
    kind: 'device', name: 'Pair a shrimp', right: '1 of 2', head: 'Type the code',
    body: `<div style="display:flex;align-items:center;gap:14px;padding:0 28px;margin-top:-6px"><div class="r-d" style="flex:1;font-size:17px;line-height:23px">Your shrimp shows<br>six digits.</div>${shot(76, 'code')}</div>
<div style="display:flex;gap:8px;padding:14px 28px 0;justify-content:center">${digits}</div>
<div class="r-d" style="text-align:center;margin-top:22px">It pairs at the sixth digit.</div>`,
    action: 'Scan it', actionKind: 'line', pad: padIOS(dark),
  });
};

// `ask`: the first pass's question as the headline, for the comparison of the two.
const connections = (dark, o = {}) => {
  const f = ink(dark), p = paper(dark), p2 = paper2(dark);
  const rows = DATA.servers.map((s, i) => pane(i % 2 ? '' : 'alt', 78, `${kicon(s.kind, 34, f, i % 2 ? p : p2)}${col(`<div class="r-n">${s.name}</div><div class="r-d">${s.connected ? `Connected · ${s.tools} tools` : s.what}</div>`)}${s.connected ? `<div class="r-disc fill">${ic('check', 22, p, 3)}</div>` : `<div class="r-disc">${ic('plus', 22, f, 2.6)}</div>`}`)).join('');
  const last = pane('alt', 78, `${kicon('plug', 34, f, p2)}${col('<div class="r-n">Something else</div><div class="r-d">Paste an MCP server\'s address</div>')}${ic('chev', 26, f, 2.6)}`);
  return page(dark, o.ask
    ? { kind: 'plug', name: 'Connections', right: '1 connected', head: 'What should<br>it reach?', body: `${rows}${last}` }
    : { kind: 'plug', name: DATA.hub, right: '1 connected', head: 'Connections', sub: 'What your shrimp may reach.', body: `${rows}${last}` });
};

const login = (dark) => {
  const f = ink(dark);
  const line = (cls, icon, text) => pane(cls, 108, `${ic(icon, 32, f, 2.4)}${col(`<div class="r-t">${text}</div>`)}`);
  return page(dark, {
    kind: 'mail', name: 'Mail', right: '2 of 3', head: 'Sign in<br>to Mail',
    body: `${line('alt', 'globe', `You sign in on ${DATA.site}. Your password never comes here.`)}${line('', 'eye', 'Reading runs by itself. Sending and deleting ask you first.')}${line('alt', 'lock', `The key stays in your hub: ${DATA.secrets.store}, ${DATA.secrets.bound}.`)}`,
    action: 'Sign in',
  });
};

// Approvals. A tool runs or asks. Tightening (runs to asks) applies at once. Loosening (asks to
// runs) waits for a Yes on the shrimp: until then the tool still asks, and its row is orange.
// `grouped`: A's panes by state (what runs, what waits, what asks). Otherwise the server's own
// order in two panes that never change (what only reads, what changes things), and the waiting
// row turns orange in place. `tight`: the name of a tool the user has just set to Asks.
// `ask`: the first pass's headline.
const approvals = (dark, o = {}) => {
  const tools = DATA.tools.map((t) => (t.name === o.tight ? { ...t, asks: true, just: true } : t));
  const n = tools.filter((t) => t.asks).length;
  const chips = `<div style="display:flex;gap:8px;padding:0 28px;margin:0 0 12px"><div class="r-chip on">All ${tools.length}</div><div class="r-chip">Asks ${n}</div><div class="r-chip">Runs ${tools.length - n}</div></div>`;
  const row = (t) => `<div class="r-row"><div class="r-t">${t.name}</div>${seg('Runs', 'Asks', !t.asks || t.pending)}</div>`;
  const wait = (t, label) => `<div class="r-need" style="margin:0 -28px;padding:${label ? 12 : 8}px 28px 10px">${label ? `<div class="r-lab" style="margin-bottom:4px">${label}</div>` : ''}${row(t)}<div style="display:flex;align-items:center;gap:14px;margin-top:2px"><div class="r-d" style="flex:1">Still asks. Say Yes on your shrimp to let it run.</div>${shot(50, 'change')}</div></div>`;
  const block = (cls, label, inner) => `<div class="r-pane ${cls}" style="display:block;padding:12px 28px 6px"><div class="r-lab" style="margin-bottom:4px">${label}</div>${inner}</div>`;
  let body;
  if (o.grouped) {
    const runs = tools.filter((t) => !t.asks), asks = tools.filter((t) => t.asks && !t.pending), pend = tools.filter((t) => t.pending);
    body = `${block('alt', `RUNS WITHOUT ASKING · ${runs.length}`, runs.map(row).join(''))}<div class="r-pane" style="display:block">${pend.map((t) => wait(t, 'WAITS FOR YOUR YES')).join('')}</div>${block('', `ASKS ON YOUR SHRIMP · ${asks.length}`, asks.map(row).join(''))}`;
  } else {
    const part = (g) => tools.filter((t) => t.group === g);
    body = `${block('alt', `ONLY READS · ${part('read').length}`, part('read').map(row).join(''))}${block('', `CHANGES THINGS · ${part('write').length}`, part('write').map((t) => (t.pending ? wait(t) : row(t))).join(''))}`;
  }
  return page(dark, { kind: 'mail', name: 'Mail', right: `${tools.length} tools`, head: o.ask ? 'Who asks first' : 'Approvals', body: `${chips}${body}` });
};

const shrimps = (dark) => {
  const rows = DATA.devices.map((d, i) => `<div class="r-pane ${d.asks ? 'r-need' : i % 2 ? '' : 'alt'}" style="height:164px">${shot(116, d.screen)}${col(`<div class="r-n" style="font-size:30px;line-height:34px">${d.name}</div><div class="r-d" style="margin-top:2px">${d.where}${d.battery ? ` · ${d.battery}%` : ''}</div><div class="r-t" style="font-size:17px;line-height:22px;margin-top:8px">${d.showing}</div>`)}</div>`).join('');
  return page(dark, { kind: 'device', name: DATA.hub, right: `${DATA.devices.length}`, head: 'Shrimps', body: rows, action: 'Pair' });
};

const apps = (dark) => {
  const f = ink(dark), p = paper(dark), p2 = paper2(dark);
  const rows = DATA.apps.map((a, i) => pane(i % 2 ? '' : 'alt', 128, `${kicon(a.kind, 40, f, i % 2 ? p : p2)}${col(`<div style="display:flex;align-items:center;gap:12px"><div class="r-n" style="font-size:30px;line-height:34px;flex:1">${a.name}</div>${seg('On', 'Off', a.on)}</div><div class="r-d" style="margin-top:4px">${a.on ? `${a.state} · ${a.next.toLowerCase()}` : a.next}</div><div class="r-d">${a.by}</div>`)}`)).join('');
  return page(dark, { kind: 'app', name: DATA.hub, right: `${DATA.apps.length}`, head: 'Apps', body: `${rows}${pane('alt', 104, col('<div class="r-lab">A NEW APP</div><div class="r-d" style="margin-top:5px;color:var(--fg)">Say "keep this" to your shrimp and an answer becomes an app.</div>'))}` });
};

const settings = (dark) => {
  const f = ink(dark), r = DATA.roles;
  const row = (cls, lab, name, detail) => pane(cls, 110, `${col(`<div class="r-lab">${lab}</div><div class="r-n" style="margin-top:5px">${name}</div><div class="r-d">${detail}</div>`)}${ic('chev', 26, f, 2.6)}`);
  return page(dark, {
    kind: 'settings', name: DATA.hub, head: 'Settings',
    body: `${row('alt', 'THE ASSISTANT', r.assistant.provider, `over ${r.assistant.via} · model ${r.assistant.model}`)}${row('', 'THE CHEAP MODEL', r.cheap.provider, `${r.cheap.model} · ${r.cheap.address}`)}${row('alt', 'SECRETS ARE KEPT BY', DATA.secrets.store, `${DATA.secrets.bound} · strongest on this hub`)}${pane('', 96, col(`<div class="r-lab">WHAT LEAVES THE HUB</div><div class="r-d" style="margin-top:5px;color:var(--fg)">What you say goes to ${r.assistant.provider}. Audio never leaves.</div>`))}`,
  });
};

// ---- the home stack ----------------------------------------------------------------------------
// What the app opens on. From the top: what needs you (an orange pane per ask, the newest
// first), then the sections in an order that never changes: Shrimps, Apps, Connections,
// Settings. No strip: there is nothing to go back to, and no action belongs to all of it.
const ASKS = {
  trash: { kind: 'reminder', from: 'Reminders', on: 'Simulator', q: 'Take the trash out', ago: '2 min' },
  send: { kind: 'mail', from: 'Mail', on: 'Desk', q: 'Send mail to Robin?', ago: 'now' },
};
const home = (dark, o = {}) => {
  const f = ink(dark), p = paper(dark), p2 = paper2(dark), a = o.ask && ASKS[o.ask];
  const dim = dark ? '#8A8580' : '#5A5652';
  const devs = (o.two ? DATA.devices : DATA.devices.slice(0, 1)).map((d) => (a && a.on === d.name ? { ...d, screen: o.ask, showing: `Asks: ${a.q}`, brief: 'Asks you' }
    : d.id === 'sim' ? { ...d, screen: 'reminders', showing: 'Reminders, 2 today', brief: '2 reminders today' } : { ...d, brief: 'Pasta, 12:40 left' }));
  const askPane = a ? `<div class="r-pane r-need" style="height:150px">${col(`<div style="display:flex;align-items:center;gap:8px;height:22px">${kicon(a.kind, 22, K, O)}<div style="font-size:15px;line-height:20px;font-weight:600;flex:1">${a.from}</div></div><div class="r-n" style="margin-top:8px;font-size:28px;line-height:32px">${a.q}</div><div class="r-d" style="margin-top:6px">Also on ${a.on} · ${a.ago === 'now' ? 'just now' : `${a.ago} ago`}</div>`)}<div class="r-disc fill" style="width:48px;height:48px;border-radius:24px">${ic('arrow', 24, O, 2.6)}</div></div>` : '';
  const one = (d) => `${shot(116, d.screen)}${col(`<div class="r-n" style="font-size:30px;line-height:34px">${d.name}</div><div class="r-d" style="margin-top:2px">${d.where}${d.battery ? ` · ${d.battery}%` : ''}</div><div class="r-t" style="font-size:17px;line-height:22px;margin-top:8px">${d.showing}</div>`)}`;
  const two = (list) => list.map((d) => `<div style="flex:1;min-width:0">${shot(104, d.screen)}<div class="r-n" style="font-size:22px;line-height:26px;margin-top:10px">${d.name}</div><div class="r-d" style="font-size:15px;line-height:20px;white-space:nowrap">${d.brief}</div></div>`).join('');
  const shr = devs.length === 1 ? pane('alt', 164, one(devs[0])) : pane('alt', 200, two(devs), 'gap:22px;align-items:flex-start;padding-top:22px');
  const sec = (cls, kind, bg, name, detail) => pane(cls, 86, `${kicon(kind, 34, f, bg)}${col(`<div class="r-n">${name}</div><div class="r-d">${detail}</div>`)}${ic('chev', 24, dim, 2.6)}`);
  return page(dark, {
    kind: 'home', name: DATA.hub, right: 'Connected', head: a ? 'Needs you' : 'All calm', strip: false,
    body: `${askPane}${shr}${sec('', 'app', p, 'Apps', '1 on · 1 paused')}${sec('alt', 'plug', p2, 'Connections', o.ask === 'send' ? 'Mail, Calendar' : 'Calendar · 3 more to add')}${sec('', 'settings', p, 'Settings', `${DATA.roles.assistant.provider} · ${DATA.secrets.store}`)}`,
  });
};

// ---- an ask, answered on the phone --------------------------------------------------------------
// The orange pane of the home, grown to the whole screen (the surface travels with it, as on the
// device). The phone has room for what the shrimp cannot show: here the mail itself, on the
// calm surface. The strip holds back and the ask's own two answers; the right one says yes.
const ask = (dark, o = {}) => {
  const keys = o.answered
    ? `<div class="r-key dim">No</div><div class="r-key fill">${ic('check', 22, O, 3)}Yes</div>`
    : '<div class="r-key line">No</div><div class="r-key fill">Yes</div>';
  const field = (lab, text) => `<div style="display:flex;gap:14px;align-items:baseline;min-height:28px"><div class="r-lab" style="width:68px;flex:none">${lab}</div><div class="r-t" style="font-size:17px;line-height:22px">${text}</div></div>`;
  return page(dark, {
    need: true, kind: 'mail', name: 'Mail', right: o.answered ? 'answered' : 'now', head: 'Send mail<br>to Robin?',
    body: `<div style="${vars(dark)};background:var(--bg);color:var(--fg);padding:20px 28px 22px;flex:none">${field('TO', 'robin@example.com')}${field('SUBJECT', 'Dinner on Friday')}<div class="r-d" style="margin-top:12px;color:var(--fg)">Hi Robin, Friday at seven works for me. I'll bring dessert. Should I book the table, or will you?</div><div class="r-d" style="margin-top:10px">Written by your assistant · 3 lines</div></div>
<div style="display:flex;align-items:center;gap:16px;padding:22px 28px 0">${shot(84, o.answered ? 'sendYes' : 'send')}<div class="r-d" style="flex:1">${o.answered ? 'Answered here. Desk shows your Yes too, then both move on.' : 'Desk asks the same. Whichever answers first counts.'}</div></div>`,
    keys, back: !o.answered,
  });
};

// ---- the shrimp's screen, for the frames that show phone and device side by side ---------------
const dfull = (inner) => `<div style="position:absolute;inset:0;box-sizing:border-box;padding:0 30px;display:flex;flex-direction:column;justify-content:center">${inner}</div>`;
const dby = (kind, name, c, k, right = '') => `<div style="display:flex;align-items:center;gap:8px;height:22px;margin-bottom:8px">${kicon(kind, 22, c, k)}<div style="font-size:15px;line-height:19px;font-weight:600;flex:1;white-space:nowrap">${name}</div><div style="font-size:14px;font-weight:500;opacity:.6">${right}</div></div>`;
// Answered (design README, "Asks"): the chosen button is filled and wears a check, the other
// takes the surface's off colour; the OS holds it for a second.
SCREEN.sendYes = onOrange(() => [dfull(`${dby('mail', 'Mail', K, O)}<div style="font-size:28px;line-height:31px;font-weight:700;letter-spacing:-0.03em;color:${K}">Send mail to Robin?</div><div style="display:flex;gap:10px;margin-top:14px"><div style="flex:1;height:46px;box-sizing:border-box;border-radius:23px;border:2px solid ${OFF_O};display:flex;align-items:center;justify-content:center;font-weight:600;font-size:17px;color:${OFF_O}">No</div><div style="flex:1;height:46px;border-radius:23px;background:${K};color:${O};display:flex;align-items:center;justify-content:center;gap:5px;font-weight:600;font-size:17px">${ic('check', 18, O, 3.2)}Yes</div></div>`), O]);
SCREEN.sent = () => [dfull(`${dby('mail', 'Mail', W, K, 'now')}<div style="font-size:36px;line-height:38px;font-weight:700;letter-spacing:-0.03em">Sent to Robin</div><div style="display:flex;align-items:center;gap:6px;font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">${ic('check', 16, '#8A8580', 3)}You said Yes</div>`), K];
// The shrimp overlay of round 5 (R5dStage): the scene dimmed to half, the shrimp 12 units lower
// than first drawn, a bubble with a tail while it speaks. `rise` below 1: on its way up.
const overlay = (scene, text, rise = 1) => {
  const [html, bg] = SCREEN[scene]();
  let bub = '';
  if (text) {
    const c = say(text, 176), w = Math.round(c.w) + 32, h = c.h + 22, left = Math.round(120 - w / 2), tx = 108 - left, d = 'M2 0H22L12 16Z';
    bub = `<div style="position:absolute;left:${left}px;bottom:72px;width:${w}px;height:${h}px"><svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}" fill="${W}" stroke="#000" stroke-width="6" stroke-linejoin="round"/></svg><div style="position:absolute;inset:0;background:${W};color:#000;border-radius:${Math.min(20, h / 2)}px;box-shadow:0 0 0 3px #000;display:flex;align-items:center;justify-content:center;font:600 17px/21px 'Space Grotesk',sans-serif;white-space:nowrap">${c.html}</div><svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}V-4H2Z" fill="${W}"/></svg></div>`;
  }
  return [`<div style="color:${dimmed(W)}">${dimmed(html)}</div><div style="position:absolute;left:70px;bottom:${Math.round(-36 - 84 * (1 - rise))}px">${ashrimp('talk', 112).split('{{accent}}').join(O)}</div>${bub}`, bg];
};
// The device at its own size: 240 units, which a board at 2× renders as the panel's 480 × 480.
const device = (name, over) => { const [html, bg] = over ? overlay(name, over.say, over.rise) : SCREEN[name](); return mini(268, html, bg); };

// ---- the first run -----------------------------------------------------------------------------
// The one place where the shrimp is on the phone: it rises at the bottom edge, as on the
// device's stage, and says the idea in three bubbles. No headline: the bubble is the headline.
const INTRO = [
  { screen: 'pasta', say: 'Hi, I\'m your shrimp.<br>I show what your AI<br>is doing.', action: 'Next' },
  { screen: 'send', say: 'And I ask when it<br>needs you. Orange<br>means: your turn.', action: 'Next' },
  { screen: 'code', say: 'I live on that small<br>screen. Let\'s get<br>me over there.', action: 'Pair' },
];
const intro = (dark, i) => {
  const s = INTRO[i], [html, bg] = SCREEN[s.screen]();
  return page(dark, {
    kind: 'agent', name: 'OpenShrimp', right: `${i + 1} of 3`,
    body: `<div style="flex:1;display:flex;align-items:center;justify-content:center">${mini(230, html, bg)}</div>`,
    back: i > 0, action: s.action, stage: { size: 200, say: s.say, big: true },
  });
};
// The first pairing: the shrimp stays up and says the one hint.
const scanFirst = (dark) => scan(dark, { stage: { size: 132, say: 'Show me the code.' } });
// The hand-over, at the end of every pairing. `step` 0: it says goodbye; 1: it sinks below the
// phone's edge; 2: it is gone from the phone (and up on the device).
const paired = (dark, step) => page(dark, {
  kind: 'device', name: 'Pair a shrimp', right: '2 of 2', head: step === 2 ? 'Look at<br>your shrimp' : 'Paired',
  sub: step === 2 ? `It is paired with ${DATA.hub}. What the two say to each other is encrypted from here on.` : 'Your shrimp and your hub know each other now.',
  body: `<div style="flex:1;display:flex;align-items:center;justify-content:center">${mini(204, ...(step === 2 ? overlay('code', 'Here I am.') : SCREEN.code()))}</div>`, back: false, action: step === 2 ? 'Name it' : undefined,
  stage: step === 2 ? undefined : { size: 200, rise: step === 0 ? 0.6 : 0.34, say: step === 0 ? 'Found it. See you<br>over there!' : undefined, big: true },
});
// What the hub's setup prints: where the phone starts. A drawing of a terminal, not a phone.
const terminal = () => `<div style="width:390px;height:844px;display:flex;flex-direction:column;justify-content:center"><div style="border-radius:22px;background:#161514;box-shadow:0 0 0 2px #2c2a28;overflow:hidden;font-family:'Roboto Mono',monospace;color:#EDE8E1;font-size:19px;line-height:29px">
<div style="height:44px;background:#24221f;display:flex;align-items:center;gap:9px;padding:0 18px">${[0, 1, 2].map(() => '<div style="width:13px;height:13px;border-radius:7px;background:#4a4743"></div>').join('')}</div>
<div style="padding:22px 24px 28px"><div><span style="color:#8A8580">$</span> openshrimp phone</div><div style="color:#8A8580">Hub "${DATA.hub}" is running.</div><div style="margin-top:14px">Scan with your phone:</div>
<div style="background:#fff;padding:16px;border-radius:12px;width:max-content;margin:14px 0 16px">${qrcode(190)}</div>
<div>or open this link there:</div><div style="color:${O}">https://hub.example/hello</div><div style="color:#8A8580">Works once, for 10 minutes.</div></div></div></div>`;

module.exports = { css, vars, screens: { scan, code, connections, login, approvals, shrimps, apps, settings, home, ask, intro, scanFirst, paired }, terminal, device };
