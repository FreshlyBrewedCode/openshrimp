// Writes the control-centre boards into boards/: three directions (CcKeys, CcList, CcTiles), the
// comparison of their first screens with the hold (CcFirst) and the position dots (CcDots). Built
// on the refined round-5 components (r5b-boards.cjs): the byline, the kind icons, the badges.
// See control-centre.md. Usage: node cc-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, CALM2, dev, stack, board } = require('./r5-boards.cjs');
const { S, measure, fitHead, lh, headHtml, kicon, badge, iconB, content, P, AG, CSS, CSS0, q, cellB, stateShrimp } = require('./r5b-boards.cjs');
const OUT = path.join(__dirname, 'boards');

// Nothing a board writes may be wider than its room: fail loudly instead of clipping.
const fits = (text, size, weight, width, ls = 0) => {
  const w = measure(text.replace(/<[^>]+>/g, ''), size, weight, ls);
  if (w > width) throw new Error(`"${text}" is ${Math.round(w)} wide at ${size}, room ${width}`);
  return text;
};

// ---- the device in the boards (placeholders, no real names) ----------------------------------
const DEVICE = { time: '14:32', pct: 83, name: 'kitchen', hub: 'studio', key: '7c2e-91ab-40d3', os: 'ShrimpOS', version: '0.1.0' };

// ---- glyphs the control centre adds ----------------------------------------------------------
// The style of the kind icons: solid shapes on a 24 grid, details cut out in the surface colour
// (c = ink, k = surface).
const GLYPH = {
  // The empty part is cut out from the right; while charging the body is whole and wears a bolt.
  battery: (c, k, { level = 1, charging = false } = {}) => `<rect x="1.4" y="5.6" width="18.6" height="12.8" rx="3.8" fill="${c}"/><rect x="20.8" y="9.6" width="2.2" height="4.8" rx="1.1" fill="${c}"/>${charging
    ? `<path d="M12.2 7.2L7.2 12.7h3.1l-1 4.1 5.1-5.5h-3.1z" fill="${k}"/>`
    : level < 0.97 ? `<rect x="${(4 + 13.4 * level).toFixed(1)}" y="8.2" width="${(13.4 * (1 - level)).toFixed(1)}" height="7.6" rx="1.3" fill="${k}"/>` : ''}`,
  // Signal strength: four bars, the missing ones in the quiet colour.
  bars: (c, k, { n = 4, off = '#5A5652' } = {}) => [6, 10.5, 15, 19.5].map((h, i) => `<rect x="${2 + 5.4 * i}" y="${21.6 - h}" width="3.8" height="${h}" rx="1.5" fill="${i < n ? c : off}"/>`).join(''),
  moon: (c) => `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" fill="${c}" stroke="${c}" stroke-width="1.6" stroke-linejoin="round"/>`,
  sun: (c) => `<circle cx="12" cy="12" r="4.9" fill="${c}"/><path d="M12 1.9v2.5M12 19.6v2.5M1.9 12h2.5M19.6 12h2.5M4.9 4.9l1.7 1.7M17.4 17.4l1.7 1.7M4.9 19.1l1.7-1.7M17.4 6.6l1.7-1.7" stroke="${c}" stroke-width="2.6" stroke-linecap="round" fill="none"/>`,
  power: (c) => `<path d="M7.2 6.5a8.3 8.3 0 1 0 9.6 0M12 2.4v8.8" stroke="${c}" stroke-width="3" stroke-linecap="round" fill="none"/>`,
  speed: (c) => `<path d="M4.4 6.4l6.6 5.6-6.6 5.6M13 6.4l6.6 5.6-6.6 5.6" stroke="${c}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`,
};
const glyph = (name, size, c, k, o) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="${name}">${GLYPH[name](c, k, o)}</svg>`;
// A glyph with a state badge, placed as iconB places it.
const badged = (g, size, s, mark) => {
  const b = size <= 30 ? 12 : Math.round(size * 0.44), ring = b * 6 / 48;
  return `<div style="position:relative;width:${size}px;height:${size}px;flex:none">${g}<div style="position:absolute;right:${-Math.round(size * 0.16) - ring}px;bottom:${-Math.round(size * 0.12) - ring}px">${badge(mark, b, s)}</div></div>`;
};
// The three buttons of the top edge as a hint: the one to press is filled.
const keys = (which, c = W, off = '#5A5652') => `<svg viewBox="0 0 24 7" width="24" height="7" style="flex:none;display:block" role="img" aria-label="${which} button">${['l', 'm', 'r'].map((b, i) => `<circle cx="${3.5 + 8.5 * i}" cy="3.5" r="3.5" fill="${b === which ? c : off}"/>`).join('')}</svg>`;
const hint = (which, text, right) => `<div style="display:flex;align-items:center;gap:6px;font-size:14px;line-height:18px;font-weight:600;white-space:nowrap">${right ? `${text}${keys(which)}` : `${keys(which)}${text}`}</div>`;

// ---- pieces ----------------------------------------------------------------------------------
const line = (icon, name, right = '', extra = '') => `<div style="display:flex;align-items:center;gap:9px;height:22px;${extra}">${icon}<div class="nm" style="flex:1">${name}</div>${right}</div>`;
const tm = (text, c = DIM) => `<div class="tm" style="color:${c}">${text}</div>`;
const v15 = (text) => `<div class="v" style="font-size:15px;line-height:19px;letter-spacing:-0.01em;white-space:nowrap">${text}</div>`;
const big = (text, unit, size = 72) => `<div class="v" style="font-size:${size}px;line-height:70px;height:70px;white-space:nowrap">${text}${unit ? `<span style="font-size:36px;letter-spacing:0;margin-left:${unit === '%' ? 1 : 6}px${unit === '%' ? '' : `;color:${O}`}">${unit}</span>` : ''}</div>`;
const word = (text) => { const f = fitHead(text, [[60, 1], [44, 1], [36, 1]], 180); return `<div class="v" style="font-size:${f.size}px;line-height:70px;height:70px;white-space:nowrap">${text}</div>`; };
const steps = (n, on, c = W, off = GREY) => `<div style="display:flex;gap:4px">${Array.from({ length: n }, (_, i) => `<div style="flex:1;height:8px;border-radius:4px;background:${i < on ? c : off}"></div>`).join('')}</div>`;
const det = (text, c = DIM, extra = '') => `<div style="font-size:15px;line-height:20px;font-weight:500;color:${c};white-space:nowrap;${extra}">${fits(text, 15, 500, 180)}</div>`;
const pair = (k, val) => `<div style="display:flex;justify-content:space-between;align-items:baseline;height:20px"><div style="font-size:15px;font-weight:500;color:${DIM}">${k}</div><div style="font-size:15px;font-weight:600;white-space:nowrap">${fits(val, 15, 600, 140)}</div></div>`;
const aboutRows = `${pair('Hub', DEVICE.hub)}${pair('Key', DEVICE.key)}${pair(DEVICE.os, DEVICE.version)}`;
const batteryIcon = (size, k = K, c = W) => glyph('battery', size, c, k, { charging: true });
const barsIcon = (size, n = 3, k = K) => glyph('bars', size, W, k, { n });
const noHubIcon = (size, s = 'calm') => badged(glyph('bars', size, DIM, S[s].bg, { n: 0 }), size, s, 'cross');

// The scene underneath: one agent, full screen, working (the refined Headline design).
const api = { ...AG.working(0), head: 'Fixing the login redirect', detail: 'bun test' };
const docsAsk = { s: 'need', kind: 'agent', mark: 'ask', name: 'docs', time: ['40s'], head: 'Delete the dist folder?', choice: ['Keep', 'Delete'] };
const fw = { ...AG.done(1), head: 'Display driver ported', time: ['4m'], detail: '12 files · tests pass' };
const pasta = { s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40', detail: 'of 20 minutes' };
const mail = { s: 'calm', kind: 'mail', name: 'Mail', value: '3', unit: 'unread' };
const full = (w) => `<div class="full">${content(w, 'full', 180).html}</div>`;
const scene = full(api);
// A question that arrives while the control centre is open: the ordinary peek, an orange strip
// over the bottom edge. It stays until you leave.
const peek = `<div style="position:absolute;left:0;right:0;bottom:0">${P(docsAsk, 34, 'bottom')}</div>`;
// The power-off confirm: an ask of the OS itself, the ordinary Choice. Left cancels.
const confirmOff = { s: 'need', kind: 'device', mark: 'ask', name: DEVICE.os, head: 'Power off?', choice: ['Cancel', 'Turn off'] };

// ================================================================================================
// A · Three keys: one thing per screen; a word under each button says what it does here.
// ================================================================================================
// The hints sit under the three buttons of the top edge: a tick at the edge, then one or two words.
const hintsA = (l, m, r, s = 'calm') => {
  const fg = S[s].fg;
  const one = (h, pos, align) => (h ? `<div style="position:absolute;top:10px;${pos};display:flex;flex-direction:column;align-items:${align};gap:4px"><div style="width:22px;height:3px;border-radius:2px;background:${h.acc ? O : fg}"></div><div style="font-size:14px;line-height:16px;font-weight:600;white-space:nowrap;text-align:${align === 'center' ? 'center' : align === 'flex-end' ? 'right' : 'left'};color:${h.acc ? O : fg}">${h.t}</div></div>` : '');
  return `${one(l, 'left:30px', 'flex-start')}${one(m, 'left:50%;transform:translateX(-50%)', 'center')}${one(r, 'right:30px', 'flex-end')}`;
};
const innerA = ({ hints: [l, m, r], body, s = 'calm', extra = '' }) => `${hintsA(l, m, r, s)}<div style="position:absolute;left:30px;right:30px;top:60px">${body}</div>${extra}`;
const pageA = (p) => dev(innerA(p), p.s ?? 'calm');
const NOW_HINTS = [{ t: 'Screen<br>off' }, { t: 'More' }, { t: 'Power<br>off' }];
const nowA = (link) => `${line(batteryIcon(22), 'Battery', tm('charging'))}<div style="height:4px"></div>${big(String(DEVICE.pct), '%')}<div style="height:8px"></div>${link}`;
const linkLine = line(barsIcon(22), DEVICE.hub, v15(DEVICE.time));
const noHubLine = line(noHubIcon(22), 'No hub', tm('joining Wi-Fi'));
const A = {
  now: { hints: NOW_HINTS, body: nowA(linkLine) },
  sleep: { hints: [{ t: 'Sooner' }, { t: 'Next' }, { t: 'Later' }], body: `${line(kicon('timer', 22, W, K), 'Screen sleeps')}<div style="height:4px"></div>${big('3', 'min')}<div style="height:8px"></div>${steps(4, 2)}<div style="height:8px"></div>${det('Dims a minute before')}` },
  bright: { hints: [{ t: 'Dimmer' }, { t: 'Next' }, { t: 'Brighter' }], body: `${line(glyph('sun', 22, W, K), 'Brightness')}<div style="height:4px"></div>${big('80', '%')}<div style="height:8px"></div>${steps(5, 4)}<div style="height:8px"></div>${det('You see it as you press')}` },
  speed: { hints: [{ t: 'Calmer' }, { t: 'Next' }, { t: 'Snappier' }], body: `${line(glyph('speed', 22, W, K), 'Speed')}<div style="height:4px"></div>${word('Normal')}<div style="height:8px"></div>${steps(3, 2)}<div style="height:8px"></div>${det('How fast things move')}` },
  about: { hints: [{ t: 'Forget<br>hub' }, { t: 'Done' }, null], body: `${line(kicon('agent', 22, W, K), 'This shrimp')}<div class="v" style="font-size:44px;line-height:46px;margin-top:6px">${DEVICE.name}</div><div style="height:6px"></div>${aboutRows}` },
  confirm: { s: 'need', hints: [{ t: 'Cancel' }, null, { t: 'Turn<br>off' }], body: `${line(iconB('device', 22, 'need', 'ask'), DEVICE.os)}<div style="height:8px"></div>${headHtml(fitHead('Power off?', [[44, 2]], 180))}<div style="height:6px"></div>${det('Hold middle to turn on', K)}` },
  question: { hints: [{ t: 'Screen<br>off' }, { t: 'Answer', acc: true }, { t: 'Power<br>off' }], body: nowA(linkLine), extra: peek },
  nohub: { hints: NOW_HINTS, body: nowA(noHubLine) },
};
// The hold in progress: the control centre is wiped in from the top edge, where the buttons are.
const wipeA = (p, h) => dev(`${scene}<div style="position:absolute;left:0;right:0;top:0;height:${h}px;overflow:hidden;background:#000;border-radius:0 0 26px 26px">${innerA(p)}</div><div style="position:absolute;left:102px;top:${h - 9}px;width:36px;height:4px;border-radius:2px;background:${DIM}"></div>`, 'work');

// ================================================================================================
// B · The list: the control centre is a stack like any other; the open row is the hero.
// ================================================================================================
const stripB = (icon, name, value, s, pos) => `<div class="r" style="background:${S[s].bg};color:${W};height:34px;${pos === 'bottom' ? 'padding-bottom:8px;' : ''}"><div style="display:flex;align-items:center;gap:9px">${icon(S[s].bg)}<div class="nm">${name}</div></div>${value ? v15(value) : ''}</div>`;
const statusB = (nohub) => `<div class="r" style="background:${CALM2};color:${W};height:34px;padding-top:8px">${v15(DEVICE.time)}<div style="display:flex;align-items:center;gap:7px">${nohub ? `${noHubIcon(20, 'calm2')}<div class="nm" style="margin-left:3px">No hub</div>` : barsIcon(20, 3, CALM2)}${batteryIcon(22, CALM2)}${nohub ? '' : v15(`${DEVICE.pct}%`)}</div></div>`;
const openB = (h, inner, pos) => `<div class="pane" style="background:#000;color:${W};height:${h}px;${pos === 'bottom' ? 'padding-bottom:8px;' : ''}">${inner}</div>`;
const headB = (text, size = 28) => `<div class="v" style="font-size:${size}px;line-height:${lh(size)}px;white-space:nowrap;margin-top:3px">${fits(text, size, 700, 180, -0.03)}</div>`;
const sub = (inner) => `<div style="display:flex;align-items:center;gap:7px;font-size:14px;line-height:18px;font-weight:500;color:${DIM};margin-top:3px;white-space:nowrap">${inner}</div>`;
const ROWS = {
  off: { name: 'Screen off', icon: (k) => glyph('moon', 22, W, k), open: () => `${line(glyph('moon', 22, W, K), 'Screen')}${headB('Turn off')}${sub(`${keys('m')}any button wakes it`)}` },
  bright: { name: 'Brightness', value: '80%', icon: (k) => glyph('sun', 22, W, k), open: () => `${line(glyph('sun', 22, W, K), 'Brightness', keys('m'))}${headB('80%')}<div style="height:6px"></div>${steps(5, 4)}` },
  speed: { name: 'Speed', value: 'Normal', icon: (k) => glyph('speed', 22, W, k), open: () => `${line(glyph('speed', 22, W, K), 'Speed', keys('m'))}${headB('Normal')}<div style="height:6px"></div>${steps(3, 2)}` },
  power: { name: 'Power off', icon: (k) => glyph('power', 22, W, k), open: () => `${line(glyph('power', 22, W, K), 'Power')}${headB('Power off')}${sub(`${keys('m')}asks first`)}` },
  sleep: { name: 'Screen sleeps', value: '3 min', icon: (k) => kicon('timer', 22, W, k) },
  about: { name: 'This shrimp', value: DEVICE.name, icon: (k) => kicon('agent', 22, W, k), open: () => `${line(kicon('agent', 22, W, K), 'This shrimp', keys('m'))}${headB(DEVICE.name)}<div style="height:5px"></div>${pair('Hub', DEVICE.hub)}${pair(DEVICE.os, DEVICE.version)}` },
  forget: { name: 'Forget hub', icon: (k) => kicon('lock', 22, W, k) },
};
const PAGES = [['off', 'bright', 'speed', 'power'], ['sleep', 'about', 'forget']];
// The page marks of the list are the position dots (variant 1 of the dots board).
const pageDots = (page) => `<div style="position:absolute;right:13px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:6px">${PAGES.map((_, i) => `<div style="width:8px;height:${i === page ? 20 : 8}px;border-radius:4px;background:${i === page ? W : DIM}"></div>`).join('')}</div>`;
const listB = (page, open, { nohub, extra = '' } = {}) => {
  const ids = PAGES[page], openH = 240 - 34 - (ids.length - 1) * 34 - ids.length * 2;
  let s = 'calm2';
  const rows = ids.map((id, i) => {
    const pos = i === ids.length - 1 ? 'bottom' : undefined;
    if (id === open) { s = 'calm'; return openB(openH, ROWS[id].open(), pos); }
    s = s === 'calm' ? 'calm2' : 'calm';
    return stripB(ROWS[id].icon, ROWS[id].name, ROWS[id].value, s, pos);
  });
  return dev(`${stack(statusB(nohub), ...rows)}${pageDots(page)}${extra}`);
};
// The hold in progress: the edge gauge runs from the middle button round both sides.
const gaugeB = (p) => `<svg viewBox="0 0 240 240" width="240" height="240" style="position:absolute;inset:0" fill="none" stroke="${W}" stroke-width="5" stroke-linecap="round"><path d="M120 2.5H194A43.5 43.5 0 0 1 237.5 46V194A43.5 43.5 0 0 1 194 237.5H120" pathLength="100" stroke-dasharray="${p * 100} 100"/><path d="M120 2.5H46A43.5 43.5 0 0 0 2.5 46V194A43.5 43.5 0 0 0 46 237.5H120" pathLength="100" stroke-dasharray="${p * 100} 100"/></svg>`;
// Changing a value is the stack's own focus: the open row full screen; left and right change it.
const editB = (icon, name, value, stepsHtml, less, more) => dev(`<div class="full">${line(icon, name)}<div style="height:4px"></div>${value}<div style="height:8px"></div>${stepsHtml}<div style="height:14px"></div><div style="display:flex;justify-content:space-between">${hint('l', less)}${hint('r', more, true)}</div></div>`);

// ================================================================================================
// C · Tiles: six tiles, a ring on one of them; the middle button presses it.
// ================================================================================================
const pips = (n, on) => `<div style="display:flex;gap:2px">${Array.from({ length: n }, (_, i) => `<div style="width:8px;height:4px;border-radius:2px;background:${i < on ? W : '#6E6964'}"></div>`).join('')}</div>`;
const TILES = ['off', 'bright', 'speed', 'battery', 'link', 'power'];
const tileC = (id, st) => ({
  off: glyph('moon', 30, W, GREY),
  bright: `${glyph('sun', 26, W, GREY)}${pips(4, st.bright ?? 3)}`,
  speed: `${glyph('speed', 24, W, GREY)}${pips(3, st.speed ?? 2)}`,
  battery: `${batteryIcon(28, GREY)}<div style="font-size:14px;line-height:14px;font-weight:700">${DEVICE.pct}</div>`,
  link: st.nohub ? noHubIcon(28, 'work') : barsIcon(28, 3, GREY),
  power: glyph('power', 30, W, GREY),
}[id]);
const gridC = (focus, st = {}) => `<div style="position:absolute;left:30px;top:54px;display:grid;grid-template-columns:repeat(3,54px);gap:9px">${TILES.map((id) => `<div style="width:54px;height:54px;border-radius:16px;background:${GREY};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;${id === focus ? `outline:3px solid ${W};outline-offset:3px;` : ''}">${tileC(id, st)}</div>`).join('')}</div>`;
const innerC = (focus, name, right, st) => `<div style="position:absolute;left:30px;right:30px;top:26px;display:flex;justify-content:space-between;align-items:center;height:20px">${v15(DEVICE.time)}${tm(DEVICE.name)}</div>${gridC(focus, st)}<div style="position:absolute;left:30px;right:30px;top:178px;display:flex;justify-content:space-between;align-items:center;height:22px"><div class="v" style="font-size:17px;letter-spacing:-0.01em;white-space:nowrap">${name}</div>${right}</div>`;
const pageC = (focus, name, right, st, extra = '') => dev(`${innerC(focus, fits(name, 17, 700, 110), right, st)}${extra}`);
// The hold in progress: what is on screen steps back, a ring closes in the middle.
const ringC = (p, under) => `${under}<div style="position:absolute;inset:0;background:rgba(0,0,0,0.78)"></div><svg viewBox="0 0 104 104" width="104" height="104" style="position:absolute;left:68px;top:62px" fill="none"><circle cx="52" cy="52" r="52" fill="#000"/><circle cx="52" cy="52" r="43" stroke="${GREY}" stroke-width="7"/><circle cx="52" cy="52" r="43" stroke="${W}" stroke-width="7" stroke-linecap="round" pathLength="100" stroke-dasharray="${p * 100} 100" transform="rotate(-90 52 52)"/></svg><div style="position:absolute;left:101px;top:95px">${kicon('app', 38, W, K)}</div>`;
const aboutC = dev(`<div class="full">${line(kicon('agent', 22, W, K), 'This shrimp')}<div class="v" style="font-size:44px;line-height:46px;margin-top:6px">${DEVICE.name}</div><div style="height:6px"></div>${aboutRows}<div style="height:10px"></div><div style="display:flex;justify-content:space-between">${hint('m', 'Back')}${hint('r', 'Forget hub', true)}</div></div>`);

// ================================================================================================
// The boards
// ================================================================================================
const boards = [];
const add = (file, title, w, over, h1, subline, body) => boards.push({ file, title, w, over, h1, sub: subline, body });
const grid = (cells) => `<div class="grid">${cells.join('\n')}</div>`;
const rules = (...qs) => `<div class="rules">${qs.join('')}</div>`;
const confirmFrame = dev(full(confirmOff), 'need');

const firstA = pageA(A.now), firstB = listB(0, 'off'), firstC = pageC('off', 'Screen off', keys('m'));
const holdA = wipeA(A.now, 90), holdB = dev(`${scene}${gaugeB(0.6)}`, 'work'), holdC = dev(ringC(0.6, scene), 'work');

add('CcKeys', 'Control centre A: Three keys', 720, 'CONTROL CENTRE · DIRECTION A', 'A · Three keys',
  'One thing per screen. A word under each of the three buttons says what it does here: the middle button goes to the next screen, left and right act on what is shown. There is no cursor and no edit mode.',
  `${grid([
    cellB(holdA, 'Entering', 'the hold wipes the control centre in from the top edge, where the buttons are; at 1 s it is whole and the hold is done', '1 · HOLD THE MIDDLE BUTTON'),
    cellB(firstA, 'The first screen', 'the battery is the hero; the link and the clock under it; screen off is one press of the left button', '2 · FIRST SCREEN'),
    cellB(pageA(A.sleep), 'Moving on', 'the middle button steps through the screens: now, brightness, speed, screen sleeps, this shrimp', '3 · MIDDLE: THE NEXT SCREEN'),
    cellB(pageA(A.bright), 'Brightness', 'left and right change it at once, in five steps; the screen is its own preview', '4 · CHANGING A VALUE'),
    cellB(pageA(A.speed), 'Speed', 'calm, normal, snappy; the next move already runs at the new speed', '5 · CHANGING A VALUE'),
    cellB(pageA(A.confirm), 'Power off asks first', 'orange: the OS needs you. Left cancels. The first half second after it opens takes no press, so a double press cannot power off', '6 · CONFIRM'),
    cellB(pageA(A.question), 'A question arrives', 'the ordinary peek, and it stays; the middle hint turns orange: one press leaves and opens the question', '7 · A QUESTION WHILE IT IS OPEN'),
    cellB(pageA(A.about), 'The last screen', 'name, hub, key and version; the middle button is "Done" here, so stepping through once ends outside', '8 · ONE STEP IN · THE END'),
    cellB(wipeA(A.now, 58), 'Leaving', 'hold the middle button again and it goes back up; or "Done"; or 20 s without a press', '9 · LEAVING'),
    cellB(pageA(A.nohub), 'Without a hub', 'the link line says so with a cross and why (the clock gives up its place); screen off, brightness and power off need no hub', '10 · NO HUB'),
  ])}
${rules(
    q('Buttons:', 'middle = next screen (after the last one: out). Left and right = the two words on screen. Hold middle = in and out.'),
    q('First screen:', 'battery, link, clock; screen off; power off. One step in: brightness, speed, screen sleeps. At the end: this shrimp (name, hub, key, version) with "Forget hub".'),
    q('Touch would add:', 'tapping a word, swiping down from the top edge to open and up to close, swiping sideways between screens.'),
  )}`);

add('CcList', 'Control centre B: The list', 720, 'CONTROL CENTRE · DIRECTION B', 'B · The list',
  'The control centre is a stack like any other: a status strip, then rows, one of them open. Left and right move, the middle button focuses the open row full screen (as it does for a widget), and there left and right change it.',
  `${grid([
    cellB(holdB, 'Entering', 'the edge gauge runs from the middle button round both sides; when the two ends meet (1 s) the list opens', '1 · HOLD THE MIDDLE BUTTON'),
    cellB(firstB, 'The first screen', 'clock, signal and battery in the strip; "Screen off" is open, so the middle button turns the screen off', '2 · FIRST SCREEN'),
    cellB(listB(0, 'bright'), 'Moving to a row', 'right is down: the next row opens and shows its value; the dots at the right say page 1 of 2', '3 · RIGHT: THE ROW BELOW'),
    cellB(editB(glyph('sun', 22, W, K), 'Brightness', big('60', '%'), steps(5, 3), 'Dimmer', 'Brighter'), 'Brightness', 'the middle button focuses the row; left and right change it; the middle button goes back', '4 · CHANGING A VALUE'),
    cellB(editB(glyph('speed', 22, W, K), 'Speed', word('Snappy'), steps(3, 3), 'Calmer', 'Snappier'), 'Speed', 'the same screen for every value', '5 · CHANGING A VALUE'),
    cellB(confirmFrame, 'Power off asks first', 'the ordinary question with its two buttons: left cancels, right turns off; the middle button goes back', '6 · CONFIRM'),
    cellB(listB(0, 'speed', { extra: peek }), 'A question arrives', 'the ordinary peek over the last row, and it stays; leaving opens the question', '7 · A QUESTION WHILE IT IS OPEN'),
    cellB(listB(1, 'about'), 'The second page', 'past the last row: screen sleeps, this shrimp, forget hub; the middle button shows the key', '8 · ONE STEP IN'),
    cellB(dev(`${stack(statusB(), openB(96, ROWS.off.open()), ...['bright', 'speed', 'power'].map((id, i) => stripB(ROWS[id].icon, ROWS[id].name, ROWS[id].value, i % 2 ? 'calm' : 'calm2', i === 2 ? 'bottom' : undefined)))}${gaugeB(0.45)}`), 'Leaving', 'hold the middle button again: the gauge runs once more and the list closes; or 20 s without a press', '9 · LEAVING'),
    cellB(listB(0, 'off', { nohub: true }), 'Without a hub', 'the strip says "No hub" with a cross; every row works without a hub', '10 · NO HUB'),
  ])}
${rules(
    q('Buttons:', 'exactly the stack\'s: left and right open the row above and below, middle focuses the open row and goes back. In focus, left and right change the value. Hold middle = in and out.'),
    q('First screen:', 'clock, signal, battery; screen off, brightness, speed, power off. Second page: screen sleeps, this shrimp, forget hub; later mute and volume.'),
    q('Touch would add:', 'tapping a row to open it, dragging along the steps, swiping the list.'),
  )}`);

add('CcTiles', 'Control centre C: Tiles', 720, 'CONTROL CENTRE · DIRECTION C', 'C · Tiles',
  'Six tiles, as on a phone. A ring marks one of them and the line under the grid names it. Left and right move the ring, the middle button presses the tile: an action runs, a value steps on to its next setting.',
  `${grid([
    cellB(holdC, 'Entering', 'the screen steps back and a ring closes in the middle; when it is whole (1 s) the tiles open', '1 · HOLD THE MIDDLE BUTTON'),
    cellB(firstC, 'The first screen', 'the ring starts on "Screen off": the middle button turns the screen off. The battery tile carries its number', '2 · FIRST SCREEN'),
    cellB(pageC('link', 'Wi-Fi good', tm(`hub ${DEVICE.hub}`)), 'Moving the ring', 'left and right, in reading order; the line under the grid says what the tile is and how it stands', '3 · RIGHT, FOUR TIMES'),
    cellB(pageC('bright', 'Brightness', v15('100%'), { bright: 4 }), 'Brightness', 'each press of the middle button is one step up, after the last it starts again: 25, 50, 75, 100', '4 · CHANGING A VALUE'),
    cellB(pageC('speed', 'Speed', v15('Snappy'), { speed: 3 }), 'Speed', 'calm, normal, snappy, round again', '5 · CHANGING A VALUE'),
    cellB(confirmFrame, 'Power off asks first', 'the ordinary question with its two buttons: left cancels, right turns off', '6 · CONFIRM'),
    cellB(pageC('speed', 'Speed', v15('Normal'), {}, peek), 'A question arrives', 'the ordinary peek under the line of words, and it stays; leaving opens the question', '7 · A QUESTION WHILE IT IS OPEN'),
    cellB(aboutC, 'Behind the link tile', 'name, hub, key and version; the right button asks to forget the hub', '8 · ONE STEP IN'),
    cellB(dev(ringC(0.45, innerC('off', 'Screen off', keys('m')))), 'Leaving', 'hold the middle button again; or 20 s without a press', '9 · LEAVING'),
    cellB(pageC('link', 'No hub', tm('joining Wi-Fi'), { nohub: true }), 'Without a hub', 'the link tile wears a cross; the line says why', '10 · NO HUB'),
  ])}
${rules(
    q('Buttons:', 'left and right move the ring, middle presses the tile. Hold middle = in and out.'),
    q('First screen:', 'screen off, brightness, speed, battery, link, power off. Behind the battery and the link tile: their details. A second page of tiles (past the last one) for screen sleeps, mute and volume.'),
    q('Touch would add:', 'the most: every tile is a button of 54 units (9 mm). The ring and the line of words could then go.'),
  )}`);

// ---- the first screens side by side, and the hold --------------------------------------------
const letGo = dev(`<div class="full">${line(iconB('device', 22, 'need', 'warn'), DEVICE.os)}<div class="v" style="font-size:60px;line-height:64px;margin-top:6px">Let go</div>${det('Holding on powers off', K, 'margin-top:4px')}</div>`, 'need');
const bye = dev(`<div class="full" style="align-items:flex-start">${stateShrimp('idle', 84, W, K)}<div class="v" style="font-size:44px;line-height:46px;margin-top:4px">Off</div>${det('Hold middle to turn on', DIM, 'margin-top:4px')}</div>`);
add('CcFirst', 'Control centre: the first screens and the hold', 720, 'CONTROL CENTRE · COMPARISON', 'Three first screens',
  'The same moment in the three directions: the hold in progress on the left, the screen it opens on the right. In all three, turning the screen off is the hold and one press.',
  `${grid([
    cellB(holdA, 'A · the hold', 'wiped in from the top edge', 'A · THREE KEYS'), cellB(firstA, 'A · first screen', 'one hero (the battery), a word under each button', 'A · THREE KEYS'),
    cellB(holdB, 'B · the hold', 'the edge gauge, from the button round both sides', 'B · THE LIST'), cellB(firstB, 'B · first screen', 'a status strip and four rows, one open', 'B · THE LIST'),
    cellB(holdC, 'C · the hold', 'the screen steps back, a ring closes', 'C · TILES'), cellB(firstC, 'C · first screen', 'six tiles, a ring, one line of words', 'C · TILES'),
  ])}
<h2 class="h2">The hold, in every direction</h2>
<table class="t"><tr><th>Held for</th><th>On screen</th><th>What it does</th></tr>
<tr><td><b>under 0.3 s</b></td><td>nothing</td><td>a short press, as today (it fires on release)</td></tr>
<tr><td><b>0.3 s</b></td><td>the hold starts to show</td><td>letting go now does nothing more than today</td></tr>
<tr><td><b>0.5 s</b></td><td></td><td>an open notice is marked seen, as today</td></tr>
<tr><td><b>1 s</b></td><td>the control centre is whole</td><td>it opens while the button is still down: the change is the signal to let go</td></tr>
<tr><td><b>2 s</b></td><td>"Let go", orange</td><td>a warning; nothing else happens</td></tr>
<tr><td><b>several seconds</b></td><td>black</td><td>the power chip cuts the power by itself (to be measured on the board)</td></tr></table>
${grid([
    cellB(letGo, 'Still down at 2 s', 'the whole screen says it, in orange, until the button is up', 'HELD TOO LONG'),
    cellB(bye, 'After "Turn off"', 'the shrimp sleeps and says how to turn it on; shown for 2 s, then the power goes', 'POWERED OFF ON PURPOSE'),
  ])}
${rules(
    q('A question is never missed and never answered by accident:', 'it peeks in orange over the bottom edge and stays there. The control centre does not give way by itself, and its buttons never answer the question, so the screen cannot change under a finger. Leaving lands on the question.'),
    q('The "No hub" strip', 'does not rise over the control centre: its link line says the same. The pairing screens ("Not paired", "Other hub") stay as they are; the hold opens the control centre over them too, and "This shrimp" shows the key they ask for.'),
  )}`);

// ---- the position dots -----------------------------------------------------------------------
// Five widgets; one is in focus. The shape says where you are, the colour says the status.
const FIVE = [api, fw, docsAsk, pasta, mail];
const QUIET = { calm: DIM, calm2: DIM, work: DIM, note: '#B4AEA6', need: '#C9502C' };
const dotColor = (w, s) => (w.s === 'need' ? (s === 'need' ? K : O) : w.s === 'note' ? S[s].fg : QUIET[s]);
const dotsCol = (cur, { d = 8, long = 20, gap = 6, right = 13, only } = {}) => {
  const s = FIVE[cur].s;
  return `<div style="position:absolute;right:${right}px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:${gap}px">${FIVE.map((w, i) => `<div style="width:${d}px;height:${i === cur ? long : d}px;border-radius:${d / 2}px;background:${i === cur ? S[s].fg : dotColor(w, s)};${only && !only(w, i) ? 'visibility:hidden;' : ''}"></div>`).join('')}</div>`;
};
const rail = (cur) => {
  const s = FIVE[cur].s, len = (140 - 3 * (FIVE.length - 1)) / FIVE.length;
  return `<div style="position:absolute;right:5px;top:50px;display:flex;flex-direction:column;align-items:flex-end;gap:3px">${FIVE.map((w, i) => `<div style="width:${i === cur ? 8 : 4}px;height:${len}px;border-radius:2px;background:${i === cur ? S[s].fg : dotColor(w, s)}"></div>`).join('')}</div>`;
};
const focus = (cur, marks) => dev(`${full(FIVE[cur])}${marks}`, FIVE[cur].s);
const four = (mk, caps) => [0, 3, 2, 1].map((cur, i) => cellB(focus(cur, mk(cur)), ...caps[i]));
const SURF_CAP = [
  ['Working', 'the first of five; the white dot is the agent that is done, the orange one asks'],
  ['Calm', 'the fourth of five; the orange dot says something above needs you'],
  ['Needs you', 'on orange the marks are black; the quiet ones take the darker orange of the tracks'],
  ['News', 'on white the marks are black, the quiet ones light grey; orange still reads'],
];
add('CcDots', 'Position dots in full screen', 720, 'CONTROL CENTRE · POSITION DOTS', 'Where am I?',
  'One widget full screen (focus) hides the others. Marks on the right edge say how many there are and which one this is: the long mark is this one, in the order left (up) and right (down) step through. The colour is the status of each: quiet, white for news, orange for "needs you". Five widgets here: an agent working, one done, one asking, a timer, the mail.',
  `<h2 class="h2">1 · Dots, always there</h2>
${grid(four((cur) => dotsCol(cur), SURF_CAP.map(([b, r]) => [b, r])))}
${rules(q('Sizes:', 'dots of 8 units (1.3 mm), the long one 8 × 20, 6 apart, centred on the right edge 13 units in: inside the 30-unit margin, so they never touch content, and with up to six widgets (90 units) they stay on the straight part of the edge, clear of the corners.'))}
<h2 class="h2">2 · A rail on the edge, always there</h2>
${grid(four((cur) => rail(cur), [
    ['Working', 'the edge between the corners is cut into one segment per widget; this one is wider'],
    ['Calm', 'reads as a scroll bar: the position is exact, the count is harder to tell'],
    ['Needs you', 'black on orange'],
    ['News', 'black on white'],
  ]))}
${rules(q('Sizes:', 'segments 4 units wide (this one 8), 5 units in from the edge, along the 140 units between the corners.'))}
<h2 class="h2">3 · Larger dots, only when they matter</h2>
${grid([
    cellB(focus(3, dotsCol(3, { d: 10, long: 24, gap: 7, right: 12 })), 'Just moved', 'for 2 s after a press of left or right, after a wake, and when a widget arrives or leaves: dots of 10', 'BRIEF'),
    cellB(focus(3, dotsCol(3, { d: 10, long: 24, gap: 7, right: 12, only: (w) => w.s === 'need' })), 'At rest', 'the dots are gone; the orange one stays for as long as that widget needs you', 'AT REST'),
    cellB(focus(0, dotsCol(0, { d: 10, long: 24, gap: 7, right: 12, only: (w) => w.s === 'need' })), 'At rest, working', 'the same on grey', 'AT REST'),
    cellB(focus(2, ''), 'At rest on the question', 'nothing: this is the one that needs you', 'AT REST'),
  ])}
<h2 class="h2">Where there are none</h2>
${grid([
    cellB(dev(stack(P(api, 119, 'top'), P(fw, 119, 'bottom'))), 'A split', 'everything is on screen', 'NO DOTS'),
    cellB(dev(stack(P(api, 34, 'top'), P(fw, 34), P(docsAsk, 34), P({ ...pasta, edge: 0.38 }, 60), P(mail, 34, 'bottom'))), 'An accordion', 'the strips are the map', 'NO DOTS'),
  ])}
${rules(
    q('One widget:', 'no dots. More than six: six dots; the last one stands for the rest (the OS shows at most six widgets today).'),
    q('Recommendation:', 'the dots of 1 with the behaviour of 3: all of them for 2 s after a move, a wake or a change in the list, and at rest only the ones that need you (orange) or have news (white). The screen stays calm, and a hidden question is always marked.'),
  )}`);

// ---- write -----------------------------------------------------------------------------------
// Board heights are measured from the rendered pages; a board that grows needs its height here
// and in boards/canvas.json. CC_HEIGHTS (JSON) overrides them while measuring.
if (require.main === module) {
const HEIGHTS = { CcKeys: 2516, CcList: 2480, CcTiles: 2444, CcFirst: 2361, CcDots: 3438 };
if (process.env.CC_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.CC_HEIGHTS));
for (const b of boards) {
  fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), board(b.title, b.w, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(CSS0, CSS));
}
console.log(boards.length, 'boards written:', boards.map((b) => b.file).join(' '));
}

// The pieces the second pass builds on (cc2-boards.cjs).
module.exports = { fits, DEVICE, GLYPH, glyph, badged, keys, hint, line, tm, v15, big, det, pair, pips, full, api, docsAsk, fw, pasta, mail, peek, confirmOff, QUIET };
