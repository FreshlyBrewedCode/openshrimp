// The shared pieces of round 6 (the design language for mobile): the phone frame, the status
// bars, the icons, the shrimp's screen in small, the QR code, the camera view and the keypads.
// The four directions (r6-a-ember, r6-b-glass, r6-c-material, r6-d-hybrid) draw the same screens
// from these and from the sample data below. See round-6-mobile.md.
const { shrimp } = require('./r5-boards.cjs');
const { KIND, kicon: kicon5 } = require('./r5b-boards.cjs');

const O = '#FF6A3D', W = '#F4EFE8', K = '#000';

// ---- sample data: the same in every direction, invented, nothing real -------------------------
const DATA = {
  code: '482916', typed: 5, hub: 'Home hub', account: 'sam@example.com', site: 'mail.example.com',
  devices: [
    { id: 'desk', name: 'Desk', where: 'On your desk', battery: 83, showing: 'Pasta timer, 12:40 left', screen: 'pasta' },
    { id: 'sim', name: 'Simulator', where: 'In this browser', showing: 'Asks: Take the trash out', screen: 'trash', asks: true },
  ],
  servers: [
    { id: 'mail', name: 'Mail', what: 'Read, search and send', kind: 'mail' },
    { id: 'cal', name: 'Calendar', what: 'Events and free time', kind: 'calendar', connected: true, tools: 6 },
    { id: 'tasks', name: 'Tasks', what: 'Lists and to-dos', kind: 'list' },
    { id: 'files', name: 'Files', what: 'Find and read documents', kind: 'files' },
  ],
  // The Mail server's tools. `asks`: waits for a Yes on the shrimp. `pending`: the user just
  // changed it (here: from asking to running), and the change itself waits for a Yes.
  tools: [
    { name: 'Search mail', group: 'read' },
    { name: 'Read a message', group: 'read' },
    { name: 'List folders', group: 'read' },
    { name: 'Read attachments', group: 'read' },
    { name: 'Create a draft', group: 'write' },
    { name: 'Send mail', group: 'write', asks: true },
    { name: 'Archive or move', group: 'write', asks: true, pending: true },
    { name: 'Delete mail', group: 'write', asks: true },
  ],
  apps: [
    { id: 'reminders', name: 'Reminders', kind: 'reminder', state: '2 today', next: 'Next at 19:00', on: true, by: 'Built in' },
    { id: 'pomodoro', name: 'Pomodoro', kind: 'timer', state: 'Paused', next: '25 min focus, 5 min break', on: false, by: 'Made by your assistant' },
  ],
  roles: {
    assistant: { title: 'Assistant', what: 'The one you talk to', provider: 'Claude Code', via: 'ACP', model: 'Sonnet' },
    cheap: { title: 'Cheap model', what: 'Headlines and short rewrites', provider: 'Local model', via: 'OpenAI-compatible API', address: 'localhost:11434', model: 'llama3.2 3B' },
  },
  secrets: { store: 'systemd-creds', bound: 'host key', other: 'Encrypted file' },
};

// ---- icons -------------------------------------------------------------------------------------
// Line icons on a 24 grid, for the system-leaning directions. The shrimp's own solid kind icons
// (round 5, `kicon`) are used where a direction speaks the shrimp's language.
const LINE = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  chev: '<path d="M9 5l7 7-7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M4.5 12.5l5 5 10-11"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3.8 7.6l8.2 6 8.2-6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  list: '<path d="M4 7l2 2 3.5-4M4 16l2 2 3.5-4M13 7.5h7M13 16.5h7"/>',
  files: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  key: '<circle cx="8" cy="15.5" r="4"/><path d="M11 12.5L19.5 4M16 7.5l2.5 2.5"/>',
  reminder: '<path d="M6.5 16.5v-5a5.5 5.5 0 0 1 11 0v5l1.8 2.2H4.7zM10.3 21.6h3.4"/>',
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 1.8M9.5 3h5"/>',
  spark: '<path d="M12 3l2 6.5 6.5 2.5-6.5 2-2 7-2-7-6.5-2L10 9.5z"/>',
  torch: '<path d="M8 3h8v4l-2 3v10a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V10L8 7zM8 7h8"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7.5 14h9"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  updown: '<path d="M8 9.5l4-4 4 4M8 14.5l4 4 4-4"/>',
  device: '<rect x="4" y="6" width="16" height="15" rx="4.5"/><rect x="8" y="10" width="8" height="7" rx="2"/><path d="M8 3v.01M12 3v.01M16 3v.01"/>',
  apps: '<rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/>',
  plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0zM12 17v4"/>',
  hub: '<rect x="4" y="4.5" width="16" height="6" rx="2"/><rect x="4" y="13.5" width="16" height="6" rx="2"/><path d="M7.5 7.5h.01M7.5 16.5h.01"/>',
  wait: '<path d="M7 3.5h10M7 20.5h10M8 3.5v3l4 5.5 4-5.5v-3M8 20.5v-3l4-5.5 4 5.5v3"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  pen: '<path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 0 1 3 3L8 18.5zM14.5 6l3 3"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17"/>',
  stack: '<rect x="4" y="4" width="16" height="4.5" rx="1.5"/><rect x="4" y="10" width="16" height="4.5" rx="1.5"/><rect x="4" y="16" width="16" height="4.5" rx="1.5"/>',
  del: '<path d="M9 5.5h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-6-6.5zM12 9.5l5 5M17 9.5l-5 5"/>',
  settings: '<path d="M4 7h8M18 7h2M4 17h2M12 17h8"/><circle cx="15" cy="7" r="2.6"/><circle cx="9" cy="17" r="2.6"/>',
  shield: '<path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  battery: '<rect x="2.5" y="7.5" width="16.5" height="9" rx="2.5"/><path d="M21.8 10.5v3M6 12h7"/>',
};
const ic = (name, size, color, sw = 2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block" role="img" aria-label="${name}">${LINE[name]}</svg>`;

// The shrimp's solid kind icons (round 5), plus the device as round 5c drew it and a folder.
const SOLID = {
  ...KIND,
  battery: KIND.device,
  device: (c, k) => `<rect x="6.2" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="10.4" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="14.6" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="2.4" y="4.6" width="19.2" height="18" rx="5" fill="${c}"/><rect x="6.2" y="8.4" width="11.6" height="10.4" rx="2.6" fill="${k}"/>`,
  files: (c, k) => `<path d="M2.4 6.4a3 3 0 0 1 3-3h4.2l2.4 2.8h6.6a3 3 0 0 1 3 3v8.4a3 3 0 0 1-3 3H5.4a3 3 0 0 1-3-3z" fill="${c}"/><path d="M6.4 11.4h11.2" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`,
  plug: (c, k) => `<rect x="7" y="1.4" width="3" height="6.4" rx="1.5" fill="${c}"/><rect x="14" y="1.4" width="3" height="6.4" rx="1.5" fill="${c}"/><path d="M4.6 6.8h14.8v4.6a7.4 7.4 0 0 1-14.8 0z" fill="${c}"/><rect x="10.5" y="17" width="3" height="5.6" rx="1.5" fill="${c}"/><circle cx="12" cy="11.6" r="2" fill="${k}"/>`,
  settings: (c, k) => `<rect x="2.4" y="4.2" width="19.2" height="5.6" rx="2.8" fill="${c}"/><rect x="2.4" y="14.2" width="19.2" height="5.6" rx="2.8" fill="${c}"/><circle cx="15.6" cy="7" r="4.6" fill="${c}"/><circle cx="8.4" cy="17" r="4.6" fill="${c}"/><circle cx="15.6" cy="7" r="1.9" fill="${k}"/><circle cx="8.4" cy="17" r="1.9" fill="${k}"/>`,
  spark: (c) => `<path d="M12 1.6l2.6 7.2 7.8 3.2-7.8 3.2-2.6 7.2-2.6-7.2-7.8-3.2 7.8-3.2z" fill="${c}" stroke="${c}" stroke-width="1.2" stroke-linejoin="round"/>`,
};
const kicon = (kind, size, c, k) => (kind === 'agent' ? kicon5(kind, size, c, k)
  : `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="${kind}">${SOLID[kind](c, k)}</svg>`);

// The shrimp rising from the bottom edge, as on the stage of round 5 (R5dStage).
const rising = (size, body = O, eye = K, show = 0.56) => `<div style="width:${size}px;height:${Math.round(size * show)}px;overflow:hidden;flex:none">${shrimp(size, body, eye, false)}</div>`;

// ---- the QR code -------------------------------------------------------------------------------
// A drawing of one, not a real code: three finders and a fixed scatter of modules.
const qr = (px, fg = '#000') => {
  const n = 25; let s = 20261209; const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const m = Array.from({ length: n }, () => Array.from({ length: n }, () => rnd() < 0.48));
  const finder = (x0, y0) => { for (let y = -1; y < 8; y++) for (let x = -1; x < 8; x++) { const X = x0 + x, Y = y0 + y; if (X < 0 || Y < 0 || X >= n || Y >= n) continue; const ring = x >= 0 && x < 7 && y >= 0 && y < 7, core = x >= 2 && x < 5 && y >= 2 && y < 5, edge = ring && (x === 0 || x === 6 || y === 0 || y === 6); m[Y][X] = edge || core; } };
  finder(0, 0); finder(n - 7, 0); finder(0, n - 7);
  let d = '';
  m.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x} ${y}h1v1h-1z`; }));
  return `<svg viewBox="0 0 ${n} ${n}" width="${px}" height="${px}" shape-rendering="crispEdges" style="display:block" role="img" aria-label="A QR code (a drawing)"><path d="${d}" fill="${fg}"/></svg>`;
};

// ---- the shrimp's screen, small ----------------------------------------------------------------
// The device of the earlier rounds (240 units, 46 corner, its bezel) at any size.
const mini = (px, html, bg = K) => {
  const z = (px * 240 / 268) / 240;
  return `<div style="width:${px}px;height:${px}px;flex:none;display:flex;align-items:center;justify-content:center"><div style="width:240px;height:240px;zoom:${z.toFixed(4)};border-radius:46px;overflow:hidden;position:relative;background:${bg};color:${W};box-shadow:0 0 0 9px #0a0a0b,0 0 0 13px #fbfbfb,0 0 0 14px #bdbdbd;font-family:'Space Grotesk',sans-serif;flex:none">${html}</div></div>`;
};
const dfull = (inner) => `<div style="position:absolute;inset:0;box-sizing:border-box;padding:0 30px;display:flex;flex-direction:column;justify-content:center">${inner}</div>`;
const dby = (kind, name, c, k, right = '') => `<div style="display:flex;align-items:center;gap:8px;height:22px;margin-bottom:8px">${kicon(kind, 22, c, k)}<div style="font-size:15px;line-height:19px;font-weight:600;flex:1;white-space:nowrap">${name}</div><div style="font-size:14px;font-weight:500;opacity:.6">${right}</div></div>`;
const dbtns = (a, b) => `<div style="display:flex;gap:10px;margin-top:14px"><div style="flex:1;height:46px;box-sizing:border-box;border-radius:23px;border:2px solid ${K};display:flex;align-items:center;justify-content:center;font-weight:600;font-size:17px;color:${K}">${a}</div><div style="flex:1;height:46px;border-radius:23px;background:${K};color:${O};display:flex;align-items:center;justify-content:center;font-weight:600;font-size:17px">${b}</div></div>`;
const SCREEN = {
  // What a new shrimp shows while it may pair (the pairing moment gets its own round later).
  qr: () => [`<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center"><div style="background:${W};border-radius:22px;padding:15px">${qr(146)}</div></div>`, K],
  code: () => [dfull(`${dby('device', 'Pair', W, K)}<div style="font-size:54px;line-height:56px;font-weight:700;letter-spacing:-0.03em;white-space:nowrap">482 916</div><div style="font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">Type this on your phone</div>`), K],
  pasta: () => [dfull(`${dby('timer', 'Pasta', W, K)}<div style="font-size:78px;line-height:74px;font-weight:700;letter-spacing:-0.04em">12:40</div><div style="font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">Ends at 18:52</div>`), K],
  trash: () => [dfull(`${dby('reminder', 'Reminder', K, O)}<div style="font-size:28px;line-height:31px;font-weight:700;letter-spacing:-0.03em;color:${K}">Take the trash out</div>${dbtns('Later', 'Done')}`), O],
  change: () => [dfull(`${dby('mail', 'Mail', K, O)}<div style="font-size:24px;line-height:27px;font-weight:700;letter-spacing:-0.02em;color:${K}">Let "Archive or move" run without asking?</div>${dbtns('No', 'Yes')}`), O],
  send: () => [dfull(`${dby('mail', 'Mail', K, O)}<div style="font-size:28px;line-height:31px;font-weight:700;letter-spacing:-0.03em;color:${K}">Send mail to Robin?</div>${dbtns('No', 'Yes')}`), O],
  reminders: () => [dfull(`${dby('reminder', 'Reminders', W, K, '2')}<div style="font-size:28px;line-height:31px;font-weight:700;letter-spacing:-0.03em">Take the trash out</div><div style="font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">At 19:00</div>`), K],
  pomodoro: () => [dfull(`${dby('timer', 'Pomodoro', W, K)}<div style="font-size:78px;line-height:74px;font-weight:700;letter-spacing:-0.04em;color:#8A8580">25:00</div><div style="font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">Paused</div>`), K],
};
const shot = (px, name) => { const [html, bg] = SCREEN[name](); return mini(px, html, bg); };

// ---- the camera's view -------------------------------------------------------------------------
// A desk in the evening with a shrimp on it that shows its code: drawn, so the boards need no
// photograph. (cx, cy) is the middle of the shrimp, `size` its width.
const camera = (cx, cy, size) => `<div style="position:absolute;inset:0;overflow:hidden;background:#14100c">
<div style="position:absolute;inset:0;background:radial-gradient(90% 55% at 78% 4%,#a5814f 0%,#5d4630 34%,#2a2019 70%,#17120e 100%)"></div>
<div style="position:absolute;left:-40px;right:-40px;top:${cy - 40}px;bottom:-40px;background:linear-gradient(#59432f,#33261b 55%,#1b140f);transform:perspective(700px) rotateX(38deg);transform-origin:50% 0"></div>
<div style="position:absolute;left:-30px;top:${cy - 190}px;width:150px;height:170px;border-radius:26px 26px 14px 14px;background:linear-gradient(#d9d2c6,#8f877b);filter:blur(13px);opacity:.75"></div>
<div style="position:absolute;right:-50px;top:${cy - 250}px;width:190px;height:250px;border-radius:120px 120px 20px 20px;background:radial-gradient(circle at 50% 30%,#ffe9bf,#c98f45 60%,#6b4a2a);filter:blur(20px);opacity:.7"></div>
<div style="position:absolute;left:40px;right:-90px;bottom:-30px;height:150px;border-radius:22px;background:repeating-linear-gradient(90deg,#1d1a18 0 26px,#2e2a27 26px 30px),#1d1a18;filter:blur(9px);opacity:.85;transform:rotate(-5deg)"></div>
<div style="position:absolute;left:${cx - size * 0.52}px;top:${cy + size * 0.36}px;width:${size * 1.04}px;height:${size * 0.3}px;border-radius:50%;background:#000;filter:blur(16px);opacity:.75"></div>
<div style="position:absolute;left:${cx - size / 2}px;top:${cy - size / 2}px;transform:perspective(900px) rotateX(7deg) rotateZ(-3deg)">${shot(size, 'qr')}</div>
<div style="position:absolute;inset:0;background:radial-gradient(75% 60% at 50% 45%,transparent 55%,rgba(0,0,0,.45) 100%)"></div>
</div>`;
// The four corners of a viewfinder around a box.
const corners = (x, y, w, h, len, r, sw, c = '#fff') => `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" stroke="${c}" stroke-width="${sw}" stroke-linecap="round" style="position:absolute;left:${x}px;top:${y}px"><path d="M${sw / 2} ${len}V${r}a${r - sw / 2} ${r - sw / 2} 0 0 1 ${r - sw / 2}-${r - sw / 2}H${len}M${w - len} ${sw / 2}H${w - r}a${r - sw / 2} ${r - sw / 2} 0 0 1 ${r - sw / 2} ${r - sw / 2}V${len}M${w - sw / 2} ${h - len}V${h - r}a${r - sw / 2} ${r - sw / 2} 0 0 1-${r - sw / 2} ${r - sw / 2}H${w - len}M${len} ${h - sw / 2}H${r}a${r - sw / 2} ${r - sw / 2} 0 0 1-${r - sw / 2}-${r - sw / 2}V${h - len}"/></svg>`;

// ---- the phone ---------------------------------------------------------------------------------
const sig = (c) => `<svg width="18" height="12" viewBox="0 0 18 12" fill="${c}"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>`;
const wifi = (c) => `<svg width="17" height="12" viewBox="0 0 17 12" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"><path d="M1.5 4.2a10 10 0 0 1 14 0M4.2 7.2a6 6 0 0 1 8.6"/><circle cx="8.5" cy="10.2" r="1.3" fill="${c}" stroke="none"/></svg>`;
const batt = (c) => `<svg width="27" height="13" viewBox="0 0 27 13" fill="none"><rect x=".5" y=".5" width="23" height="12" rx="3.8" stroke="${c}" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="${c}"/><rect x="25" y="4.3" width="1.5" height="4.4" rx=".75" fill="${c}" opacity=".5"/></svg>`;
// The status bar and the home indicator of a phone with a dynamic island (the 390 × 844 base).
const statusIOS = (c) => `<div style="position:absolute;top:0;left:0;right:0;height:54px;z-index:60;pointer-events:none;font-family:Inter,sans-serif"><div style="position:absolute;left:0;width:132px;top:18px;text-align:center;font-size:17px;line-height:22px;font-weight:600;color:${c};letter-spacing:-0.02em">9:41</div><div style="position:absolute;left:132px;top:11px;width:126px;height:37px;border-radius:19px;background:#000"></div><div style="position:absolute;right:0;width:132px;top:23px;display:flex;justify-content:center;align-items:center;gap:6px">${sig(c)}${wifi(c)}${batt(c)}</div></div>`;
const homeBar = (c) => `<div style="position:absolute;bottom:8px;left:126px;width:138px;height:5px;border-radius:3px;background:${c};z-index:60"></div>`;
// Android: a camera hole, the clock on the left, a gesture bar.
const statusAndroid = (c) => `<div style="position:absolute;top:0;left:0;right:0;height:44px;z-index:60;pointer-events:none;font-family:Roboto,sans-serif"><div style="position:absolute;left:24px;top:14px;font-size:14px;line-height:20px;font-weight:500;color:${c};letter-spacing:.01em">9:41</div><div style="position:absolute;left:186px;top:13px;width:18px;height:18px;border-radius:9px;background:#000"></div><div style="position:absolute;right:22px;top:16px;display:flex;align-items:center;gap:6px">${wifi(c)}${sig(c)}<svg width="10" height="15" viewBox="0 0 10 15" fill="${c}"><rect x="0" y="2" width="10" height="13" rx="2.5"/><rect x="3" y="0" width="4" height="3" rx="1"/></svg></div></div>`;
const gestureBar = (c) => `<div style="position:absolute;bottom:9px;left:141px;width:108px;height:4px;border-radius:2px;background:${c};z-index:60"></div>`;
const phone = (inner, bg) => `<div class="ph" style="background:${bg}">${inner}</div>`;

// ---- the system's number pads ------------------------------------------------------------------
// Drawn roughly: these belong to the system, not to us. The fully custom direction draws its own.
const padIOS = (dark) => {
  const bg = dark ? '#2B2B2D' : '#D3D5DB', key = dark ? '#6D6D70' : '#FFFFFF', fg = dark ? '#fff' : '#000';
  const L = ['', 'ABC', 'DEF', 'GHI', 'JKL', 'MNO', 'PQRS', 'TUV', 'WXYZ'];
  const k = (d, l) => `<div style="height:47px;border-radius:9px;background:${key};box-shadow:0 1px 0 rgba(0,0,0,.3);display:flex;flex-direction:column;align-items:center;justify-content:center;color:${fg}"><div style="font-size:25px;line-height:26px">${d}</div>${l !== undefined ? `<div style="font-size:10px;line-height:11px;font-weight:700;letter-spacing:.2em;margin-right:-.2em;height:11px">${l}</div>` : ''}</div>`;
  return `<div style="position:absolute;left:0;right:0;bottom:0;height:296px;background:${bg};padding:7px 6px 0;font-family:Inter,sans-serif"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:7px 6px">${L.map((l, i) => k(i + 1, l)).join('')}<div></div>${k(0)}<div style="height:47px;display:flex;align-items:center;justify-content:center">${ic('del', 26, fg, 1.7)}</div></div></div>`;
};
const padAndroid = (bg, key, fg, accent, onAccent) => {
  const k = (d, s = '') => `<div style="height:52px;border-radius:26px;background:${key};display:flex;align-items:center;justify-content:center;color:${fg};font-size:24px;${s}">${d}</div>`;
  const rows = [[1, 2, 3], [4, 5, 6], [7, 8, 9]].map((r) => r.map((d) => k(d)).join('')).join('');
  return `<div style="position:absolute;left:0;right:0;bottom:0;height:282px;background:${bg};padding:10px 10px 0;font-family:Roboto,sans-serif"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:7px 7px">${rows}${k(ic('del', 24, fg, 1.8))}${k(0)}${k(ic('check', 24, onAccent, 2.4), `background:${accent}`)}</div></div>`;
};

module.exports = { O, W, K, DATA, LINE, ic, kicon, shrimp, rising, qr, mini, shot, SCREEN, camera, corners, statusIOS, statusAndroid, homeBar, gestureBar, phone, padIOS, padAndroid };
