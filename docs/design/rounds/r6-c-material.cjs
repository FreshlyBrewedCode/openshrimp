// Round 6, direction C · Material Expressive: native-leaning for Android, in the style of
// Material 3 Expressive. A colour scheme grown from the shrimp's orange (tonal surfaces, a
// second, olive container colour comes with it), Roboto Flex, Material Symbols, big rounded
// shapes and scalloped icon holders, segmented lists, switches with a check, a navigation bar
// with a pill, an extended action button, a wavy progress line. See round-6-mobile.md.
const { DATA, shrimp, shot, camera, statusAndroid, gestureBar, phone, padAndroid } = require('./r6-kit.cjs');

const T = {
  light: { bg: '#FBF0EB', item: '#FFFBF9', sc: '#F5E6E0', scHigh: '#EFDED7', scHighest: '#E9D7D0', fg: '#231917', dim: '#53433F', outline: '#85736E', outlineV: '#D8C2BB', primary: '#A83A12', onPrimary: '#FFFFFF', primaryC: '#FFDBCF', onPrimaryC: '#3A0B00', secC: '#F9DCD2', onSecC: '#2C150F', terC: '#F0E1A4', onTerC: '#221B00' },
  dark: { bg: '#1A110F', item: '#2B201D', sc: '#251B18', scHigh: '#322825', scHighest: '#3D322F', fg: '#F1DFD9', dim: '#D8C2BB', outline: '#A08C86', outlineV: '#53433F', primary: '#FFB59D', onPrimary: '#5F1600', primaryC: '#7D2A0E', onPrimaryC: '#FFDBCF', secC: '#5D4037', onSecC: '#FFDBCF', terC: '#514619', onTerC: '#F2E2A8' },
};
const tk = (dark) => (dark ? T.dark : T.light);
const vars = (dark) => Object.entries(tk(dark)).map(([k, v]) => `--${k}:${v}`).join(';');

const css = `
.c{position:absolute;inset:0;font-family:'Roboto Flex',Roboto,sans-serif;color:var(--fg);background:var(--bg);letter-spacing:.01em;font-size:16px;line-height:24px}
.ms{font-family:'Material Symbols Rounded';font-weight:normal;font-style:normal;font-size:24px;line-height:1;letter-spacing:normal;text-transform:none;display:inline-block;white-space:nowrap;direction:ltr;font-feature-settings:'liga';flex:none;font-variation-settings:'FILL' 0,'wght' 400,'GRAD' 0,'opsz' 24;width:1em;height:1em;overflow:hidden}
.ms.f{font-variation-settings:'FILL' 1,'wght' 400,'GRAD' 0,'opsz' 24}
.c-bar{position:absolute;top:44px;left:0;right:0;height:64px;display:flex;align-items:center;padding:0 4px;gap:4px;z-index:20}
.c-ib{width:48px;height:48px;border-radius:24px;display:flex;align-items:center;justify-content:center;flex:none}
.c-bar b{font-size:22px;line-height:28px;font-weight:400;flex:1}
.c-body{position:absolute;top:108px;left:0;right:0;bottom:0;padding:0 16px}
.c-h{font-size:32px;line-height:40px;font-weight:650;letter-spacing:-0.01em}
.c-sup{font-size:14px;line-height:20px;color:var(--dim)}
.c-seg{display:flex;flex-direction:column;gap:2px}
.c-item{background:var(--item);min-height:56px;padding:0 16px;display:flex;align-items:center;gap:16px;border-radius:4px}
.c-seg>.c-item:first-child{border-radius:20px 20px 4px 4px}
.c-seg>.c-item:last-child{border-radius:4px 4px 20px 20px}
.c-seg>.c-item:only-child{border-radius:20px}
.c-item .t{flex:1;min-width:0}
.c-lab{font-size:14px;line-height:20px;font-weight:600;color:var(--primary);padding:16px 16px 8px;display:flex;justify-content:space-between}
.c-sw{width:52px;height:32px;border-radius:16px;border:2px solid var(--outline);position:relative;flex:none;background:var(--scHighest)}
.c-sw i{position:absolute;top:6px;left:6px;width:16px;height:16px;border-radius:12px;background:var(--outline);display:flex;align-items:center;justify-content:center}
.c-sw.on{background:var(--primary);border-color:var(--primary)}
.c-sw.on i{top:2px;left:22px;width:24px;height:24px;background:var(--onPrimary);color:var(--primary)}
.c-btn{height:56px;border-radius:28px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16px;font-weight:600;padding:0 24px}
.c-btn.fill{background:var(--primary);color:var(--onPrimary)}
.c-btn.tonal{background:var(--secC);color:var(--onSecC)}
.c-btn.text{color:var(--primary);height:48px}
.c-chip{height:32px;border-radius:8px;border:1px solid var(--outlineV);padding:0 12px;display:flex;align-items:center;gap:6px;font-size:14px;font-weight:500;white-space:nowrap;flex:none}
.c-chip.sel{background:var(--secC);border-color:var(--secC);color:var(--onSecC);padding-left:8px}
.c-nav{position:absolute;left:0;right:0;bottom:0;height:88px;background:var(--sc);display:flex;padding:10px 8px 0;z-index:30}
.c-dest{flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;font-size:12px;line-height:16px;font-weight:500;color:var(--dim)}
.c-dest .p{width:60px;height:32px;border-radius:16px;display:flex;align-items:center;justify-content:center}
.c-dest.on{color:var(--fg);font-weight:700}
.c-dest.on .p{background:var(--secC);color:var(--onSecC)}
.c-fab{position:absolute;right:16px;bottom:104px;height:56px;border-radius:18px;background:var(--primary);color:var(--onPrimary);display:flex;align-items:center;gap:10px;padding:0 20px 0 16px;font-size:16px;font-weight:600;box-shadow:0 2px 4px rgba(0,0,0,.2),0 6px 14px rgba(0,0,0,.18);z-index:31}
.c-card{background:var(--item);border-radius:28px;padding:16px}
.c-field{height:52px;border-radius:10px;border:1px solid var(--outline);position:relative;display:flex;align-items:center;padding:0 8px 0 16px}
.c-field u{position:absolute;top:-9px;left:12px;background:var(--item);padding:0 4px;font-size:12px;line-height:16px;color:var(--dim);text-decoration:none}
.c-field span.v{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
`;

const ms = (name, size = 24, color = 'inherit', fill = false) => `<span class="ms${fill ? ' f' : ''}" style="font-size:${size}px;color:${color}">${name}</span>`;
// A scalloped shape from the expressive shape set, holding an icon.
const blob = (size, lobes, amp, fill, inner) => {
  let d = '';
  for (let a = 0; a < 360; a += 3) { const t = a * Math.PI / 180, r = 50 * (1 - amp * (1 - Math.cos(lobes * t)) / 2); d += `${a ? 'L' : 'M'}${(50 + r * Math.sin(t)).toFixed(1)} ${(50 - r * Math.cos(t)).toFixed(1)}`; }
  return `<div style="width:${size}px;height:${size}px;position:relative;flex:none;display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 100 100" width="${size}" height="${size}" style="position:absolute;inset:0"><path d="${d}Z" fill="${fill}" stroke="${fill}" stroke-width="3" stroke-linejoin="round"/></svg><div style="position:relative;display:flex">${inner}</div></div>`;
};
// The wavy line of an expressive progress indicator: done as a wave, the rest as a track.
const wave = (w, part, color, track) => {
  const end = Math.round(w * part); let d = 'M3 8';
  for (let x = 3; x <= end; x += 2) d += `L${x} ${(8 + 3 * Math.sin((x - 3) / 32 * 2 * Math.PI)).toFixed(2)}`;
  return `<svg width="${w}" height="16" viewBox="0 0 ${w} 16" fill="none" stroke-linecap="round" stroke-width="4" style="display:block"><path d="${d}" stroke="${color}"/><path d="M${end + 10} 8H${w - 3}" stroke="${track}"/></svg>`;
};
const sw = (on) => `<div class="c-sw ${on ? 'on' : ''}"><i>${on ? ms('check', 16) : ''}</i></div>`;
const bar = (t, { lead = 'arrow_back', title = '', trail = '', color } = {}) => `<div class="c-bar" style="color:${color || t.fg}"><div class="c-ib">${ms(lead)}</div><b>${title}</b>${trail ? `<div class="c-ib">${ms(trail)}</div>` : ''}</div>`;
const DEST = [['shrimp', 'Shrimps'], ['widgets', 'Apps'], ['cable', 'Connections']];
const nav = (t, on) => `<div class="c-nav">${DEST.map(([icon, name], i) => `<div class="c-dest ${i === on ? 'on' : ''}"><div class="p">${icon === 'shrimp' ? shrimp(24, i === on ? t.onSecC : t.dim, i === on ? t.secC : t.sc, true) : ms(icon, 24, 'inherit', i === on)}</div>${name}</div>`).join('')}</div>`;
const wrap = (dark, inner, bg) => phone(`<div class="c" style="${vars(dark)}${bg ? `;background:${bg}` : ''}">${inner}</div>`, bg || tk(dark).bg);

const qr = (dark) => {
  const t = tk(dark);
  return wrap(dark, `${camera(195, 290, 176)}<div style="position:absolute;inset:0 0 auto 0;height:150px;background:linear-gradient(rgba(0,0,0,.55),transparent)"></div>
<div style="position:absolute;left:78px;top:173px;width:234px;height:234px;border-radius:48px;border:4px solid #fff"></div>
<div style="position:absolute;left:92px;top:281px">${wave(206, 1, '#FFB59D', 'transparent')}</div>
${statusAndroid('#fff')}${bar(t, { lead: 'close', title: 'Pair a shrimp', trail: 'flashlight_on', color: '#fff' })}
<div style="position:absolute;left:0;right:0;bottom:0;border-radius:28px 28px 0 0;background:var(--item);padding:16px 24px 44px">
<div style="width:32px;height:4px;border-radius:2px;background:var(--outline);opacity:.6;margin:0 auto 22px"></div>
<div class="c-h" style="font-size:28px;line-height:36px">Scan the code on your shrimp</div>
<div style="color:var(--dim);margin-top:8px">Point the camera at its screen. The code is shown for five minutes.</div>
<div class="c-btn tonal" style="margin-top:24px">${ms('keyboard')}Type the code instead</div>
</div>${gestureBar(t.fg)}`, '#000');
};

const code = (dark) => {
  const t = tk(dark);
  const boxes = DATA.code.split('').map((d, i) => `<div style="width:50px;height:62px;border-radius:14px;background:var(--scHighest);display:flex;align-items:center;justify-content:center;font-size:28px;font-weight:500;${i === 3 ? 'margin-left:10px;' : ''}${i === DATA.typed ? `box-shadow:inset 0 0 0 3px ${t.primary};background:var(--item)` : ''}">${i < DATA.typed ? d : ''}</div>`).join('');
  return wrap(dark, `${statusAndroid(t.fg)}${bar(t, { title: 'Pair a shrimp' })}
<div class="c-body"><div style="margin-top:8px">${blob(88, 9, 0.16, t.primaryC, ms('pin', 40, t.onPrimaryC))}</div>
<div class="c-h" style="margin-top:20px">Type the six digits</div>
<div style="color:var(--dim);margin-top:8px">They are on your shrimp's screen now.</div>
<div style="display:flex;gap:6px;margin-top:28px">${boxes}</div>
<div class="c-btn text" style="margin-top:14px;justify-content:flex-start;padding:0 8px">${ms('qr_code_scanner')}Scan instead</div></div>
${padAndroid(t.sc, t.item, t.fg, t.primary, t.onPrimary)}${gestureBar(t.fg)}`);
};

const ICON = { mail: 'mail', calendar: 'calendar_month', list: 'checklist', files: 'folder', reminder: 'notifications', timer: 'timer' };
const connect = (dark) => {
  const t = tk(dark);
  const card = (s, i) => {
    const bg = i === 0 ? t.primaryC : s.connected ? t.terC : t.item, on = i === 0 ? t.onPrimaryC : s.connected ? t.onTerC : t.fg;
    const hold = i === 0 ? t.item : s.connected ? t.item : t.scHigh;
    return `<div style="height:148px;border-radius:28px;background:${bg};color:${on};padding:16px;display:flex;flex-direction:column;justify-content:space-between"><div style="display:flex;justify-content:space-between;align-items:flex-start">${blob(52, [9, 4, 6, 12][i], [0.16, 0.3, 0.2, 0.12][i], hold, ms(ICON[s.kind], 26, on, true))}${s.connected ? `<div style="display:flex;align-items:center;gap:4px;font-size:12px;line-height:16px;font-weight:600;height:32px">${ms('check_circle', 18, on, true)}Connected</div>` : `<div class="c-ib" style="width:40px;height:40px;background:${i === 0 ? t.primary : t.secC};color:${i === 0 ? t.onPrimary : t.onSecC}">${ms('add')}</div>`}</div><div><div style="font-size:20px;line-height:26px;font-weight:650">${s.name}</div><div style="font-size:14px;line-height:20px;opacity:.8">${s.what}</div></div></div>`;
  };
  return wrap(dark, `${statusAndroid(t.fg)}${bar(t)}
<div class="c-body"><div class="c-h">Add a connection</div>
<div style="height:56px;border-radius:28px;background:var(--scHigh);display:flex;align-items:center;gap:12px;padding:0 16px;margin-top:16px;color:var(--dim)">${ms('search')}Search or paste an address</div>
<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:16px">${DATA.servers.map(card).join('')}</div>
<div class="c-seg" style="margin-top:16px"><div class="c-item" style="min-height:72px"><div class="c-ib" style="width:40px;height:40px;background:var(--scHigh)">${ms('link')}</div><div class="t"><div>Another server</div><div class="c-sup">Paste an MCP server's address</div></div>${ms('arrow_forward', 24, t.dim)}</div></div>
<div style="display:flex;gap:12px;margin-top:16px;padding:0 8px" class="c-sup">${ms('info', 20, t.dim)}<div>Every tool of a server is a grant. You choose which ones ask first.</div></div></div>${gestureBar(t.fg)}`);
};

const login = (dark) => {
  const t = tk(dark);
  const item = (icon, a, b) => `<div style="display:flex;gap:16px;padding:12px 16px;align-items:center;min-height:72px">${ms(icon, 24, t.primary)}<div><div style="font-weight:500">${a}</div><div class="c-sup">${b}</div></div></div>`;
  return wrap(dark, `${statusAndroid(t.fg)}${bar(t, { lead: 'close', title: 'Connect Mail' })}
<div class="c-body"><div style="margin-top:8px">${wave(358, 0.62, t.primary, t.scHighest)}</div>
<div style="display:flex;justify-content:space-between;font-size:12px;line-height:16px;font-weight:500;color:var(--dim);margin-top:6px"><span>Choose</span><span style="color:var(--primary);font-weight:700">Sign in</span><span>Approvals</span></div>
<div class="c-h" style="margin-top:24px">Sign in with your mail account</div>
<div style="border:1px solid var(--outlineV);border-radius:24px;margin-top:24px;padding:4px 0">${item('open_in_browser', `You sign in at ${DATA.site}`, 'Your password never reaches OpenShrimp')}${item('front_hand', 'Sending and deleting ask first', 'On your shrimp. Reading runs on its own.')}${item('key', 'The key stays on your hub', `In ${DATA.secrets.store}, bound to the ${DATA.secrets.bound}`)}</div></div>
<div style="position:absolute;left:16px;right:16px;bottom:32px"><div class="c-btn fill">${ms('open_in_new', 20)}Sign in</div><div class="c-btn text" style="margin-top:4px">Use an app password instead</div></div>${gestureBar(t.fg)}`);
};

const TOOL = { 'Search mail': 'search', 'Read a message': 'mail', 'List folders': 'folder', 'Read attachments': 'attach_file', 'Create a draft': 'edit_note', 'Send mail': 'send', 'Archive or move': 'archive', 'Delete mail': 'delete' };
const approvals = (dark) => {
  const t = tk(dark), pend = DATA.tools.find((x) => x.pending);
  const item = (x) => `<div class="c-item" style="${x.pending ? 'min-height:64px' : ''}">${ms(TOOL[x.name], 24, t.dim)}<div class="t"><div>${x.name}</div>${x.pending ? '<div class="c-sup">Waiting for your shrimp</div>' : ''}</div>${sw(x.asks && !x.pending)}</div>`;
  const seg = (g) => `<div class="c-seg">${DATA.tools.filter((x) => x.group === g).map(item).join('')}</div>`;
  const n = DATA.tools.filter((x) => x.asks).length;
  return wrap(dark, `${statusAndroid(t.fg)}${bar(t, { title: 'Mail', trail: 'more_vert' })}
<div class="c-body"><div style="display:flex;gap:8px;margin-top:2px"><div class="c-chip sel">${ms('check', 18)}All ${DATA.tools.length}</div><div class="c-chip">Asks ${n}</div><div class="c-chip">Runs ${DATA.tools.length - n}</div></div>
<div style="background:var(--terC);color:var(--onTerC);border-radius:20px;padding:12px 8px 12px 14px;display:flex;align-items:center;gap:12px;margin-top:12px">${blob(40, 8, 0.14, t.item, ms('hourglass_top', 22, t.onTerC))}<div style="flex:1"><div style="font-weight:600">Waiting for a Yes on Desk</div><div style="font-size:14px;line-height:20px">${pend.name}: let it run</div></div><div style="font-size:14px;font-weight:600;padding:0 10px">Undo</div></div>
<div class="c-lab"><span>Read</span><span style="color:var(--dim);font-weight:500;font-size:12px">Ask first</span></div>${seg('read')}
<div class="c-lab"><span>Write</span></div>${seg('write')}</div>${gestureBar(t.fg)}`);
};

const title = (t, text, trail) => `<div style="position:absolute;top:56px;left:16px;right:4px;height:56px;display:flex;align-items:center;justify-content:space-between;color:${t.fg}"><div style="font-size:36px;line-height:44px;font-weight:650;letter-spacing:-0.01em">${text}</div>${trail ? `<div class="c-ib">${ms(trail)}</div>` : ''}</div>`;
const devices = (dark) => {
  const t = tk(dark);
  const chip = (icon, text, bg, on) => `<div class="c-chip" style="border:0;background:${bg};color:${on};padding:0 12px 0 8px">${ms(icon, 18, on)}${text}</div>`;
  const [desk, sim] = DATA.devices;
  return wrap(dark, `${statusAndroid(t.fg)}${title(t, 'Shrimps', 'settings')}
<div class="c-body" style="top:124px"><div style="border-radius:28px;background:var(--primaryC);color:var(--onPrimaryC);padding:20px;display:flex;align-items:center;gap:12px"><div style="flex:1;min-width:0"><div style="font-size:28px;line-height:36px;font-weight:650">${desk.name}</div><div style="font-size:14px;line-height:20px;opacity:.8">${desk.where} · connected</div><div style="display:flex;gap:6px;margin-top:14px">${chip('battery_5_bar', `${desk.battery}%`, t.item, t.fg)}${chip('timer', 'Pasta 12:40', t.item, t.fg)}</div></div>${shot(108, desk.screen)}</div>
<div style="border-radius:28px;background:var(--item);padding:20px;display:flex;align-items:center;gap:12px;margin-top:8px"><div style="flex:1;min-width:0"><div style="font-size:28px;line-height:36px;font-weight:650">${sim.name}</div><div class="c-sup">${sim.where} · connected</div><div style="display:flex;gap:6px;margin-top:14px">${chip('front_hand', 'Asks you', t.terC, t.onTerC)}</div></div>${shot(108, sim.screen)}</div></div>
<div class="c-fab">${ms('add')}Pair a shrimp</div>${nav(t, 0)}${gestureBar(t.fg)}`);
};

const apps = (dark) => {
  const t = tk(dark);
  const row = (a, i) => `<div class="c-item" style="min-height:88px">${blob(56, i ? 4 : 9, i ? 0.3 : 0.16, i ? t.terC : t.primaryC, ms(ICON[a.kind], 28, i ? t.onTerC : t.onPrimaryC, true))}<div class="t"><div style="font-size:18px;font-weight:600">${a.name}</div><div class="c-sup">${a.on ? `${a.state} · ${a.next}` : `${a.state} · ${a.next.split(',')[0]}`}</div></div>${sw(a.on)}</div>`;
  return wrap(dark, `${statusAndroid(t.fg)}${title(t, 'Apps')}
<div class="c-body" style="top:124px"><div class="c-seg">${DATA.apps.map(row).join('')}</div>
<div style="border-radius:28px;background:var(--secC);color:var(--onSecC);padding:20px;display:flex;gap:16px;align-items:center;margin-top:16px">${shrimp(48, t.primary, t.secC, false)}<div><div style="font-weight:600">Want another app?</div><div style="font-size:14px;line-height:20px">After an answer, say "keep this". Your shrimp makes it an app that runs without the assistant.</div></div></div></div>
${nav(t, 1)}${gestureBar(t.fg)}`);
};

const settings = (dark) => {
  const t = tk(dark), r = DATA.roles;
  const head = (inner, a, b) => `<div style="display:flex;align-items:center;gap:14px;height:44px">${inner}<div><div style="font-size:18px;line-height:24px;font-weight:650">${a}</div><div class="c-sup">${b}</div></div></div>`;
  const field = (label, value) => `<div class="c-field" style="margin-top:14px"><u>${label}</u><span class="v">${value}</span>${ms('arrow_drop_down', 24, t.dim)}</div>`;
  const radio = (on, text, extra = '') => `<div style="display:flex;align-items:center;gap:14px;height:46px;${on ? '' : 'color:var(--dim)'}">${ms(on ? 'radio_button_checked' : 'radio_button_unchecked', 24, on ? t.primary : t.dim)}<div style="flex:1">${text}</div>${extra}</div>`;
  return wrap(dark, `${statusAndroid(t.fg)}${bar(t, { title: 'Settings' })}
<div class="c-body"><div class="c-card">${head(blob(44, 9, 0.16, t.primaryC, shrimp(26, t.onPrimaryC, t.primaryC, true)), r.assistant.title, r.assistant.what)}${field('Provider', `${r.assistant.provider} over ${r.assistant.via}`)}${field('Model', r.assistant.model)}</div>
<div class="c-card" style="margin-top:8px">${head(blob(44, 4, 0.3, t.terC, ms('bolt', 24, t.onTerC, true)), r.cheap.title, r.cheap.what)}${field('Provider', `${r.cheap.provider} at ${r.cheap.address}`)}${field('Model', r.cheap.model)}</div>
<div class="c-card" style="margin-top:8px;padding-bottom:10px">${head(blob(44, 6, 0.2, t.scHigh, ms('encrypted', 24, t.fg, true)), 'Secret store', 'What protects your credentials')}<div style="margin-top:8px">${radio(true, `${DATA.secrets.store}, ${DATA.secrets.bound}`, '<div class="c-chip sel" style="padding:0 10px;height:28px;font-size:12px">Strongest</div>')}${radio(false, DATA.secrets.other)}</div></div></div>${gestureBar(t.fg)}`);
};

// ---- the words on the boards ------------------------------------------------------------------
const idea = 'Native-leaning for Android, in the style of Material 3 Expressive: a colour scheme grown from the shrimp\'s orange (an olive second colour comes with it), Roboto Flex, Material Symbols, big rounded and scalloped shapes, segmented lists, switches with a check, a navigation bar and an extended action button.';
const caps = {
  qr: ['A bottom sheet under the camera', 'a rounded frame, a wavy scan line, a tonal button for the typed code'],
  code: ['A scalloped icon and big type', 'filled boxes; the system number pad brings its own confirm key'],
  connect: ['Cards in container colours', 'the scheme\'s olive marks what is connected; every server gets a shape'],
  login: ['A full-screen dialog with steps', 'the wavy line says step two of three; an escape hatch as a text button'],
  approvals: ['A switch per tool', '"ask first" on or off, filter chips, the waiting change as an olive banner'],
  devices: ['Big cards and an action button', 'the desk shrimp takes the primary container; chips carry the facts'],
  apps: ['A segmented list', 'scalloped icon holders, switches with a check, a tonal card with the hint'],
  settings: ['A card per role', 'outlined dropdowns for provider and model, radio buttons for the secret store'],
};
const answers = [
  ['Navigation', 'a navigation bar with three destinations, settings behind the gear, an extended action button to pair, full-screen dialogs for flows.'],
  ['Where the shrimp is', 'in the seed colour, the thumbnails and one glyph. The scheme brings an olive second colour and tinted surfaces: more colour than the shrimp\'s language allows on the device.'],
  ['What it costs as a PWA', 'no web library draws Material 3 Expressive (Material Web is in maintenance mode), so the shapes, the wavy progress and the springy motion are ours to build. On an iPhone this look is foreign: a second skin to keep, or an Android look for everyone.'],
];

module.exports = { key: 'C', name: 'Material Expressive', short: 'Material', file: 'R6cMaterial', css, idea, caps, answers, screens: { qr, code, connect, login, approvals, devices, apps, settings } };
