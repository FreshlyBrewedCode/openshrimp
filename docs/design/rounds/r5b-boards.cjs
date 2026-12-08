// Writes the refined round-5 boards (second pass) into boards/: R5b*.dc.html. The pick was
// C · Headline with B's icon-and-badge and D's grid (round-5.md, "Refined direction"). Every
// frame is laid out by the rules below with the real advances of Space Grotesk, so what a board
// shows as cut or dropped is what the rules give. Usage: node r5b-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, CALM2, DIMW, S: S0, shrimp, dev, stack, edge, CSS: CSS0, board, today } = require('./r5-boards.cjs');
const OUT = path.join(__dirname, 'boards');

// ---- surfaces --------------------------------------------------------------------------------
// acc: the accent on that surface (the cross badge). off: the dimmed button after an answer.
const S = {
  calm: { ...S0.calm, acc: O, off: '#5A5652' },
  calm2: { ...S0.calm2, acc: O, off: '#5A5652' },
  work: { ...S0.work, acc: O, off: '#6E6964' },
  note: { ...S0.note, acc: O, off: '#B4AEA6' },
  need: { ...S0.need, acc: K, off: '#C9502C' },
};

// ---- text measuring --------------------------------------------------------------------------
// Advance widths of Space Grotesk in 1/1000 em (measured once in Chromium from the lab's fonts).
const CHARS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~°·…";
const ADV = {
  500: [255,276,470,632,609,765,598,273,389,383,530,620,273,443,276,379,645,435,598,606,630,599,615,559,611,615,276,276,620,620,620,579,1020,632,663,643,665,559,537,661,656,254,602,618,544,874,667,673,603,673,632,609,588,669,619,887,641,617,577,347,379,347,620,620,288,577,641,592,641,584,439,640,615,256,258,551,256,857,615,615,641,641,387,525,458,614,544,792,593,614,519,449,249,449,620,388,203,739],
  600: [255,287,492,634,608,761,594,284,393,387,535,620,284,438,287,384,646,444,596,607,633,600,617,556,606,617,287,287,620,620,620,579,1017,633,663,643,665,556,535,661,656,259,606,622,543,878,668,674,603,674,632,608,588,671,618,892,642,621,576,352,384,352,620,620,292,577,639,589,639,581,437,639,615,261,263,558,261,855,615,613,639,639,391,525,457,615,546,788,592,615,519,458,253,458,620,391,210,769],
  700: [254,298,514,636,606,758,591,294,398,390,540,620,294,432,298,388,648,452,594,608,636,600,618,554,600,618,298,298,620,620,620,578,1014,634,664,644,666,554,534,662,656,264,610,626,542,882,670,676,604,676,632,606,588,672,618,898,644,624,576,358,388,358,620,620,296,578,638,586,638,577,436,638,616,266,268,564,266,854,616,612,638,638,396,524,456,616,548,784,592,616,518,466,258,466,620,394,218,798],
};
const measure = (text, size, weight = 700, ls = 0) => {
  let em = 0;
  for (const ch of text) { const i = CHARS.indexOf(ch); em += (i < 0 ? 600 : ADV[weight][i]) / 1000 + ls; }
  return em * size;
};
const HL = -0.03; // the headline's tracking
const cutTo = (text, width, size, weight, ls) => {
  let t = text;
  while (t.length > 1 && measure(`${t.trimEnd()}…`, size, weight, ls) > width) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
};
// Greedy word wrap; beyond maxLines the last line is cut with an ellipsis.
const wrap = (text, size, width, maxLines, weight = 700, ls = HL) => {
  const m = (t) => measure(t, size, weight, ls);
  const lines = []; let cur = '';
  for (const w of text.split(' ')) {
    const t = cur ? `${cur} ${w}` : w;
    if (!cur || m(t) <= width) cur = t; else { lines.push(cur); cur = w; }
  }
  lines.push(cur);
  if (lines.length <= maxLines && lines.every((l) => m(l) <= width)) return { lines, cut: false };
  const kept = lines.slice(0, maxLines);
  const rest = lines.slice(maxLines - 1).join(' ');
  kept[maxLines - 1] = m(rest) <= width ? rest : cutTo(rest, width, size, weight, ls);
  return { lines: kept.map((l) => (m(l) <= width ? l : cutTo(l, width, size, weight, ls))), cut: true };
};
// The largest size at which the text fits whole in the lines the height allows; else the
// smallest, cut. `opts` is a list of [size, maxLines].
const fitHead = (text, opts, width, weight = 700, ls = HL) => {
  for (const [size, max] of opts) {
    const r = wrap(text, size, width, max, weight, ls);
    if (!r.cut) return { size, ...r };
  }
  const [size, max] = opts[opts.length - 1];
  return { size, ...wrap(text, size, width, max, weight, ls) };
};
const lh = (size) => Math.round(size * 1.05);
const headHtml = (f, extra = '') => `<div class="v" style="font-size:${f.size}px;line-height:${lh(f.size)}px;white-space:nowrap;${extra}">${f.lines.join('<br>')}</div>`;

// ---- kind icons ------------------------------------------------------------------------------
// One style: solid shapes on a 24 grid, details cut out in the surface colour (c = ink,
// k = surface), the weight of the shrimp. The shrimp is the hero icon (kind "agent").
const KIND = {
  timer: (c, k) => `<rect x="9.2" y="1.2" width="5.6" height="3" rx="1.5" fill="${c}"/><circle cx="12" cy="13.6" r="8.6" fill="${c}"/><path d="M12 9v5l3.2 2" stroke="${k}" stroke-width="2.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  reminder: (c) => `<path d="M12 2.2a6.6 6.6 0 0 1 6.6 6.6v4.6l2 3.4a1 1 0 0 1-.9 1.5H4.3a1 1 0 0 1-.9-1.5l2-3.4V8.8A6.6 6.6 0 0 1 12 2.2z" fill="${c}"/><path d="M9.2 20h5.6a2.9 2.9 0 0 1-5.6 0z" fill="${c}"/>`,
  calendar: (c, k) => `<rect x="2.8" y="4.2" width="18.4" height="17" rx="3.8" fill="${c}"/><rect x="6.6" y="1.6" width="2.8" height="5.4" rx="1.4" fill="${c}"/><rect x="14.6" y="1.6" width="2.8" height="5.4" rx="1.4" fill="${c}"/><path d="M2.8 10.2h18.4" stroke="${k}" stroke-width="2"/><rect x="7" y="13.2" width="4.4" height="4.4" rx="1.2" fill="${k}"/>`,
  mail: (c, k) => `<rect x="2.2" y="4.6" width="19.6" height="14.8" rx="3.4" fill="${c}"/><path d="M5.6 8.6l6.4 5 6.4-5" stroke="${k}" stroke-width="2.3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
  message: (c, k) => `<path d="M6.6 3.2h10.8a4 4 0 0 1 4 4v6.2a4 4 0 0 1-4 4H12l-5.2 4v-4h-.2a4 4 0 0 1-4-4V7.2a4 4 0 0 1 4-4z" fill="${c}"/><path d="M7.6 8.4h8.8M7.6 12.2h5.4" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`,
  list: (c, k) => `<rect x="3.2" y="2.6" width="17.6" height="18.8" rx="3.8" fill="${c}"/><path d="M7 8.2h10M7 12h10M7 15.8h6" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`,
  home: (c, k) => `<path d="M12 3.4l8.4 7.2v8.6a1.4 1.4 0 0 1-1.4 1.4H5a1.4 1.4 0 0 1-1.4-1.4v-8.6z" fill="${c}" stroke="${c}" stroke-width="2" stroke-linejoin="round"/><rect x="9.6" y="13" width="4.8" height="8.6" rx="1.2" fill="${k}"/>`,
  light: (c, k) => `<path d="M12 1.8a7.4 7.4 0 0 1 4.2 13.5c-.5.4-.8.9-.8 1.5v.4H8.6v-.4c0-.6-.3-1.1-.8-1.5A7.4 7.4 0 0 1 12 1.8z" fill="${c}"/><rect x="8.8" y="18.6" width="6.4" height="3.8" rx="1.9" fill="${c}"/><path d="M12 12.6V9" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/>`,
  climate: (c, k) => `<rect x="8.8" y="1.6" width="6.4" height="14" rx="3.2" fill="${c}"/><circle cx="12" cy="17" r="5.4" fill="${c}"/><path d="M12 6.4V17" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/><circle cx="12" cy="17" r="2.2" fill="${k}"/>`,
  weather: (c, k) => `<circle cx="8" cy="8" r="5" fill="${c}"/><path d="M8 21.4a4.6 4.6 0 0 1-.6-9.2 6.2 6.2 0 0 1 11.8 1.5 3.9 3.9 0 0 1-.6 7.7z" fill="${c}" stroke="${k}" stroke-width="1.8"/>`,
  music: (c) => `<path d="M9.4 17.4V5.6l10.2-2.2v11.8" stroke="${c}" stroke-width="2.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6.6" cy="17.6" r="3.6" fill="${c}"/><circle cx="16.8" cy="15.4" r="3.6" fill="${c}"/>`,
  lock: (c, k) => `<path d="M7.6 10.4V7.4a4.4 4.4 0 0 1 8.8 0v3" stroke="${c}" stroke-width="2.8" fill="none"/><rect x="3.8" y="9.6" width="16.4" height="12.2" rx="3.6" fill="${c}"/><circle cx="12" cy="15.7" r="2" fill="${k}"/>`,
  chart: (c) => `<rect x="2.8" y="12" width="5.2" height="9.6" rx="1.8" fill="${c}"/><rect x="9.4" y="6.6" width="5.2" height="15" rx="1.8" fill="${c}"/><rect x="16" y="2.4" width="5.2" height="19.2" rx="1.8" fill="${c}"/>`,
  device: (c, k) => `<rect x="1.6" y="6" width="18.2" height="12" rx="3.6" fill="${c}"/><rect x="20.6" y="9.8" width="2.2" height="4.4" rx="1.1" fill="${c}"/><rect x="4.6" y="9" width="4.4" height="6" rx="1.2" fill="${k}"/>`,
  app: (c) => `<rect x="2.6" y="2.6" width="8.2" height="8.2" rx="2.6" fill="${c}"/><rect x="13.2" y="2.6" width="8.2" height="8.2" rx="2.6" fill="${c}"/><rect x="2.6" y="13.2" width="8.2" height="8.2" rx="2.6" fill="${c}"/><circle cx="17.3" cy="17.3" r="4.1" fill="${c}"/>`,
};
const KINDS = ['agent', 'timer', 'reminder', 'calendar', 'mail', 'message', 'list', 'home', 'light', 'climate', 'weather', 'music', 'lock', 'chart', 'device', 'app'];
// A kind icon in ink c on surface k. The shrimp takes its heavier cut below 40 units.
const kicon = (kind, size, c, k) => (kind === 'agent'
  ? shrimp(size, c, k, size < 40)
  : `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="${kind}">${KIND[kind](c, k)}</svg>`);

// ---- badges ----------------------------------------------------------------------------------
// A mark on a ring of the surface colour, so it reads on any icon. The core is 48 units, the ring
// 6 more. Check, cross and question are discs; the warning is a triangle; the info is hollow.
const MARKS = ['check', 'cross', 'warn', 'info', 'ask'];
const badge = (mark, size, s) => {
  const { bg, fg, acc } = S[s];
  const fill = mark === 'cross' ? acc : fg;
  const ink = mark === 'cross' ? (s === 'need' ? bg : K) : bg;
  const body = {
    check: `<circle cx="24" cy="24" r="30" fill="${bg}"/><circle cx="24" cy="24" r="24" fill="${fill}"/><path d="M14 25l7 7 13-15" fill="none" stroke="${ink}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    cross: `<circle cx="24" cy="24" r="30" fill="${bg}"/><circle cx="24" cy="24" r="24" fill="${fill}"/><path d="M16 16l16 16M32 16l-16 16" fill="none" stroke="${ink}" stroke-width="5.5" stroke-linecap="round"/>`,
    warn: `<path d="M24 5L45 42H3Z" fill="${bg}" stroke="${bg}" stroke-width="19" stroke-linejoin="round"/><path d="M24 5L45 42H3Z" fill="${fill}" stroke="${fill}" stroke-width="8" stroke-linejoin="round"/><path d="M24 15v13M24 36.5v.01" fill="none" stroke="${ink}" stroke-width="5.5" stroke-linecap="round"/>`,
    info: `<circle cx="24" cy="24" r="30" fill="${bg}"/><circle cx="24" cy="24" r="21" fill="${bg}" stroke="${fill}" stroke-width="6"/><path d="M24 22.5v11M24 14.5v.01" fill="none" stroke="${fill}" stroke-width="5.5" stroke-linecap="round"/>`,
    ask: `<circle cx="24" cy="24" r="30" fill="${bg}"/><circle cx="24" cy="24" r="24" fill="${fill}"/><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 37v.01" fill="none" stroke="${ink}" stroke-width="5.5" stroke-linecap="round"/>`,
  }[mark];
  const px = size * 60 / 48;
  return `<svg viewBox="-6 -6 60 60" width="${px}" height="${px}" style="flex:none;display:block" role="img" aria-label="${mark}">${body}</svg>`;
};
// The building block: a kind icon with a state badge at its lower right. 22 → a 12 badge; large
// icons take 44 %. With a cross the icon goes pale (the dim colour): it did not make it.
const badgeSize = (size) => (size <= 30 ? 12 : Math.round(size * 0.44));
const iconB = (kind, size, s, mark, ink) => {
  const b = badgeSize(size), ring = b * 6 / 48;
  const c = ink ?? (mark === 'cross' && s !== 'need' ? S[s].dim : S[s].fg);
  const off = Math.round(size * 0.16);
  return `<div style="position:relative;width:${size}px;height:${size}px;flex:none">${kicon(kind, size, c, S[s].bg)}${mark ? `<div style="position:absolute;right:${-off - ring}px;bottom:${-Math.round(size * 0.12) - ring}px">${badge(mark, b, s)}</div>` : ''}</div>`;
};

// ---- the byline ------------------------------------------------------------------------------
// [icon 22 + badge] name (15/600) … time (14/500, dim). Order of giving way: the time takes its
// short form (minutes), the time drops, the name is cut.
const ICON = 22, GAP = 9;
const bylineFit = (name, time, width) => {
  const room = width - ICON - GAP;
  const nw = measure(name, 15, 600);
  for (const [i, t] of (time ?? []).entries()) {
    if (nw + 6 + measure(t, 14, 500) <= room) return { name, time: t, note: i ? 'time in minutes' : '' };
  }
  if (nw <= room) return { name, time: null, note: time ? 'time dropped' : '' };
  return { name: cutTo(name, room, 15, 600, 0), time: null, note: time ? 'time dropped, name cut' : 'name cut' };
};
const byline = (w, width, notes) => {
  const f = bylineFit(w.name, w.time, width);
  if (f.note) notes.push(f.note);
  return `<div style="display:flex;align-items:center;gap:${GAP}px;height:${ICON}px">${iconB(w.kind, ICON, w.s, w.mark)}<div class="nm" style="flex:1">${f.name}</div>${f.time ? `<div class="tm" style="color:${S[w.s].dim}">${f.time}</div>` : ''}</div>`;
};

// ---- buttons ---------------------------------------------------------------------------------
const CHECK = (c, size) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${c}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" style="flex:none"><path d="M4 13l5 5 11-12"/></svg>`;
// Two buttons; the second is the filled one. `answered` (0 or 1): the chosen one is filled and
// wears a check, the other is dimmed.
const buttons = (w, h, fs0, gap = 10) => {
  let fs = fs0;
  const { fg, bg, off } = S[w.s];
  const fillBg = w.s === 'calm' || w.s === 'calm2' ? O : fg, fillFg = w.s === 'calm' || w.s === 'calm2' ? K : bg;
  const inner0 = (WIDE - gap) / 2 - 4 - 16; // the room for a label: the button less border and 8 each side
  if (Math.max(...w.choice.map((l) => measure(l, fs, 600))) > inner0 && fs > 15) fs = 15; // a long label steps down once, for both buttons
  const one = (label, i) => {
    let st = `border-color:${fg}`, inner = label;
    if (w.answered === undefined) { if (i === 1) st = `border-color:${fillBg};background:${fillBg};color:${fillFg}`; }
    else if (w.answered === i) { st = `border-color:${fillBg};background:${fillBg};color:${fillFg}`; inner = measure(label, fs, 600) + fs + 5 <= inner0 ? `${CHECK(fillFg, Math.round(fs * 0.95))}${label}` : CHECK(fillFg, Math.round(fs * 1.2)); /* no room for both: the check alone */ }
    else st = `border-color:${off};color:${off}`;
    return `<div class="btn" style="height:${h}px;border-radius:${h / 2}px;font-size:${fs}px;gap:5px;${st}">${inner}</div>`;
  };
  return `<div class="btns" style="gap:${gap}px">${w.choice.map(one).join('')}</div>`;
};

// ---- the widget at a pane size ---------------------------------------------------------------
// A widget: { s (surface), kind, mark, name, time: [long, short], head, detail, choice, answered }
// or with `value` instead of `head` (a number or a time: timer, count). Returns the inner HTML
// of the pane and what gave way. `usable` is the height between the paddings.
const WIDE = 180;
const OUTCOME = ['check', 'cross', 'warn', 'info'];
const col = (inner, gapNote) => ({ html: inner, row: false, notes: gapNote });
function content(w, size, usable) {
  const notes = [];
  const c = S[w.s];
  if (w.value !== undefined) return valueContent(w, size, notes);
  if (w.choice && size !== 'quarter' && size !== 'strip') return askContent(w, size, usable, notes);
  if (size === 'full' && OUTCOME.includes(w.mark)) {
    // B's form: the icon is the hero mark of the moment; name and time sit beside it.
    const big = 56, f = fitHead(w.head, [[44, 2], [36, 2], [28, 3]], WIDE);
    const tw = w.time ? measure(w.time[0], 14, 500) + 8 : 0;
    const nm = measure(w.name, 15, 600) <= WIDE - tw ? w.name : (notes.push('name cut'), cutTo(w.name, WIDE - tw, 15, 600, 0));
    const room = WIDE - big - 8 - 19 - 3 - f.lines.length * lh(f.size);
    const det = w.detail && room >= 24;
    if (w.detail && !det) notes.push('detail dropped');
    notes.unshift(`icon 56, headline ${f.size}${f.cut ? ', cut' : ''}`);
    return col(`${iconB(w.kind, big, w.s, w.mark)}<div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:8px"><div class="nm">${nm}</div>${w.time ? `<div class="tm" style="color:${c.dim}">${w.time[0]}</div>` : ''}</div><div style="height:3px"></div>${headHtml(f)}${det ? `<div class="det" style="color:${c.dim};margin-top:3px">${w.detail}</div>` : ''}`, notes);
  }
  if (size === 'full') {
    const f = fitHead(w.head, [[44, 3], [36, 3], [28, 4]], WIDE);
    const room = WIDE - ICON - 10 - f.lines.length * lh(f.size);
    const det = w.detail && room >= 28;
    if (w.detail && !det) notes.push('detail dropped');
    const by = byline(w, WIDE, notes);
    notes.unshift(`headline ${f.size}${f.cut ? ', cut' : ''}`);
    return col(`${by}<div style="height:10px"></div>${headHtml(f)}${det ? `<div class="det" style="color:${c.dim};margin-top:7px">${w.detail}</div>` : ''}`, notes);
  }
  if (size === 'half') {
    const f = fitHead(w.head, [[32, 1], [28, 2], [22, 2]], WIDE);
    const by = byline(w, WIDE, notes);
    notes.unshift(`headline ${f.size}${f.cut ? ', cut' : ''}`);
    return col(`${by}<div style="height:5px"></div>${headHtml(f)}`, notes);
  }
  if (size === 'third') {
    const f = fitHead(w.head, [[28, 1], [22, 1]], WIDE);
    const by = byline(w, WIDE, notes);
    notes.unshift(`headline ${f.size}${f.cut ? ', cut' : ''}`);
    return col(`${by}<div style="height:3px"></div>${headHtml(f)}`, notes);
  }
  if (size === 'quarter') {
    const f = fitHead(w.head, [[17, 1]], WIDE);
    const by = byline(w, WIDE, notes);
    notes.unshift(`headline 17${f.cut ? ', cut' : ''}`);
    return col(`${by}<div style="height:1px"></div>${headHtml(f, 'letter-spacing:-0.01em')}`, notes);
  }
  // strip: icon, name, then the headline when at least ten of its characters show, else the
  // time, else nothing (the badge says the state). The name is cut last.
  const room = WIDE - ICON - GAP;
  let name = w.name, right = '';
  const nw = measure(name, 15, 600);
  if (nw > room) { name = cutTo(name, room, 15, 600, 0); notes.push('name cut'); }
  const left = room - Math.min(nw, room) - 10;
  const hw = measure(w.head, 15, 700, -0.01);
  if (hw <= left) right = `<div class="v" style="font-size:15px;letter-spacing:-0.01em">${w.head}</div>`;
  else {
    const cut = cutTo(w.head, left, 15, 700, -0.01);
    if (cut.length - 1 >= 10) { right = `<div class="v" style="font-size:15px;letter-spacing:-0.01em">${cut}</div>`; notes.push('headline cut'); }
    else if (w.time && measure(w.time[w.time.length - 1], 14, 500) <= left) { right = `<div class="tm" style="color:${c.dim}">${w.time[w.time.length - 1]}</div>`; notes.push(w.mark ? 'headline → badge, time' : 'headline dropped, time'); }
    else notes.push(w.mark ? 'headline → badge' : 'headline dropped');
  }
  return { row: true, notes, html: `<div style="display:flex;align-items:center;gap:${GAP}px;min-width:0">${iconB(w.kind, ICON, w.s, w.mark)}<div class="nm">${name}</div></div>${right}` };
}
// An ask keeps its buttons down to a third. Forms by the room: A (full), B (an opened pane,
// 120 usable or more), C (a half), D (a third).
function askContent(w, size, usable, notes) {
  if (size === 'full') {
    let f = fitHead(w.head, [[36, 2], [28, 3], [22, 3]], WIDE), bh = 46;
    if (f.cut) { f = fitHead(w.head, [[22, 4]], WIDE); bh = 40; } // a long question takes the buttons of 40
    const by = byline(w, WIDE, notes);
    notes.unshift(`question ${f.size}${f.cut ? ', cut' : ''}, buttons ${bh}`);
    return col(`${by}<div style="height:8px"></div>${headHtml(f)}<div style="height:${bh === 46 ? 14 : 10}px"></div>${buttons(w, bh, 17)}`, notes);
  }
  if (usable >= 120) {
    const f = fitHead(w.head, [[28, 2], [22, 2]], WIDE);
    const by = byline(w, WIDE, notes);
    notes.unshift(`question ${f.size}${f.cut ? ', cut' : ''}, buttons 40`);
    return col(`${by}<div style="height:6px"></div>${headHtml(f)}<div style="height:9px"></div>${buttons(w, 40, 17)}`, notes);
  }
  if (size === 'half') {
    const f = fitHead(w.head, [[17, 2], [15, 2]], WIDE - ICON - 12, 700, -0.01);
    notes.push(`question ${f.size}${f.cut ? ', cut' : ''} beside the icon, buttons 40`, 'name and time dropped');
    return col(`<div style="display:flex;align-items:center;gap:12px;height:36px">${iconB(w.kind, ICON, w.s, w.mark)}${headHtml(f, 'letter-spacing:-0.01em')}</div><div style="height:7px"></div>${buttons(w, 40, 17)}`, notes);
  }
  const f = fitHead(w.head, [[15, 1]], WIDE - ICON - 12, 700, -0.01);
  notes.push(`question 15${f.cut ? ', cut' : ''} on one line, buttons 34`, 'name and time dropped');
  return col(`<div style="display:flex;align-items:center;gap:12px;height:${ICON}px">${iconB(w.kind, ICON, w.s, w.mark)}${headHtml(f, 'letter-spacing:-0.01em')}</div><div style="height:2px"></div>${buttons(w, 34, 15, 8)}`, notes);
}
// A widget whose hero is a number or a time: the same byline, the value where the headline is.
function valueContent(w, size, notes) {
  const c = S[w.s];
  const unit = w.unit ? `<span style="font-size:0.5em;margin-left:5px;letter-spacing:0">${w.unit}</span>` : '';
  if (size === 'full' || size === 'half') {
    const vs = size === 'full' ? 72 : 48;
    return col(`${byline(w, WIDE, notes)}<div class="v" style="font-size:${vs}px;line-height:${lh(vs)}px;margin-top:${size === 'full' ? 8 : 3}px;white-space:nowrap">${w.value}${unit}</div>${size === 'full' && w.detail ? `<div class="det" style="color:${c.dim};margin-top:6px">${w.detail}</div>` : ''}`, notes);
  }
  const vs = { third: 28, quarter: 24, strip: 15 }[size];
  const txt = size === 'strip' && w.unit ? `${w.value} ${w.unit}` : `${w.value}${size === 'strip' ? '' : unit}`;
  return { row: true, notes, html: `<div style="display:flex;align-items:center;gap:${GAP}px;min-width:0">${iconB(w.kind, ICON, w.s, w.mark)}<div class="nm">${w.name}</div></div><div class="v" style="font-size:${vs}px;${vs === 15 ? 'letter-spacing:-0.01em' : ''}">${txt}</div>${w.edge ? edge(w.edge) : ''}` };
}

// ---- panes -----------------------------------------------------------------------------------
const PAD = { full: 30, half: 16, third: 10, quarter: 8, strip: 4 };
const HEIGHT = { full: 240, half: 119, third: 78.67, quarter: 58.5, strip: 34 };
const stepOf = (h) => (h >= 239 ? 'full' : h >= 118 ? 'half' : h >= 78 ? 'third' : h >= 58 ? 'quarter' : 'strip');
// One pane of a stack on a device. pos: 'top' | 'bottom' | undefined (the rounded end pushes the
// content 8 units away from it).
const P = (w, h, pos) => {
  const size = stepOf(h);
  const r = content(w, size, h - 2 * PAD[size]);
  const shift = pos === 'top' ? 'padding-top:8px;' : pos === 'bottom' ? 'padding-bottom:8px;' : '';
  return `<div class="${r.row ? 'r' : 'pane'}" style="background:${S[w.s].bg};color:${S[w.s].fg};height:${h}px;position:relative;${shift}">${r.html}</div>`;
};
const F = (w) => dev(`<div class="full">${content(w, 'full', 180).html}</div>`, w.s);
// A pane on its own, off the device, for the size ladders.
const specimen = (w, size) => {
  const h = HEIGHT[size], r = content(w, size, h - 2 * PAD[size]);
  const radius = size === 'full' ? 46 : 12;
  return { notes: r.notes, html: `<div class="${r.row ? 'r' : 'pane'} sp" style="background:${S[w.s].bg};color:${S[w.s].fg};height:${h}px;width:240px;border-radius:${radius}px;position:relative">${r.html}</div>` };
};

// ---- the agents of the boards ----------------------------------------------------------------
const NAMES = ['api', 'shrimp-firmware', 'customer-portal-frontend'];
const AG = {
  working: (i) => ({ s: 'work', kind: 'agent', name: NAMES[i], time: ['2m 14s', '2m'], head: ['Running tests', 'Fixing the login redirect', 'Migrating the session store to SQLite'][i], detail: ['bun test', 'Edit · auth/redirect.ts', 'Bash · bun run migrate'][i] }),
  ask: (i) => ({ s: 'need', kind: 'agent', mark: 'ask', name: NAMES[i], time: ['1m 05s', '1m'], head: ['Delete dist?', 'Delete the dist folder?', 'Run the migration on the staging server?'][i], choice: [['No', 'Yes'], ['Keep', 'Delete'], ['Not now', 'Run it'], ][i] }),
  done: (i) => ({ s: 'note', kind: 'agent', mark: 'check', name: NAMES[i], time: ['now'], head: ['Tests pass', 'Login redirect fixed', 'Session store migrated to SQLite'][i], detail: ['12 files changed', '4 files · tests pass', '31 files · tests pass'][i] }),
  failed: (i) => ({ s: 'calm', kind: 'agent', mark: 'cross', name: NAMES[i], time: ['now'], head: ['3 tests fail', 'Build broke in the auth module', 'Migration stopped at the users table'][i], detail: ['auth.test.ts', 'tsc · 2 errors', 'exit code 1'][i] }),
  warning: (i) => ({ s: 'note', kind: 'agent', mark: 'warn', name: NAMES[i], time: ['3m'], head: ['Rate limited', 'Rate limit hit, retrying', 'Disk almost full, builds may fail soon'][i], detail: ['Retries in 5 min', 'Retries in 5 min', '2 GB left'][i] }),
  info: (i) => ({ s: 'note', kind: 'agent', mark: 'info', name: NAMES[i], time: ['8m'], head: ['PR approved', 'Review comments arrived', 'Two review comments arrived on the PR'][i], detail: ['#482', '#482 · 2 comments', '#482'][i] }),
};
const STATUS_NAME = { working: 'Working', ask: 'Needs you (a question)', done: 'Done', failed: 'Failed', warning: 'Warning', info: 'Info' };
const SIZES = ['full', 'half', 'third', 'quarter', 'strip'];

// ---- board pieces ----------------------------------------------------------------------------
const CSS = `${CSS0}
.nm{font-size:15px;line-height:19px;font-weight:600;white-space:nowrap;min-width:0}
.tm{font-size:14px;line-height:18px;font-weight:500;white-space:nowrap;flex:none}
.btn{white-space:nowrap}
.sp{box-shadow:0 0 0 1px #0a0a0b;font-family:'Space Grotesk',sans-serif}
.note{font:400 12px/16px Inter,sans-serif;color:#5a5a5a;width:240px;margin-top:7px;min-height:32px}
.note b{font-weight:600;color:#161616}
.rowlab{font:700 11px/15px Inter,sans-serif;letter-spacing:0.06em;color:#B23A0A;width:64px;flex:none;padding-top:4px}
.rowlab span{display:block;font-weight:500;color:#5a5a5a;letter-spacing:0}
.mx{display:flex;flex-direction:column;gap:16px}
.mxr{display:flex;gap:32px;align-items:flex-start}
.colh{font:700 12px/16px Inter,sans-serif;letter-spacing:0.06em;color:#161616;width:240px}
.colh span{display:block;font-weight:400;letter-spacing:0;color:#5a5a5a}
.h2{font:600 20px/26px 'Space Grotesk',sans-serif;color:#111;margin:0}
.rules{display:flex;flex-direction:column;gap:8px}
.wide{display:grid;gap:44px 40px}
table.t{border-collapse:collapse;font:400 13px/18px Inter,sans-serif;color:#3a3a3a}
table.t th{font-weight:600;color:#111;text-align:left;padding:6px 14px 6px 0;border-bottom:1px solid #bdbdbd}
table.t td{padding:6px 14px 6px 0;border-bottom:1px solid #d4d4d2;vertical-align:middle}
.yes{font-weight:700;color:#111}.no{color:#a0a0a0}
.tile{display:flex;align-items:center;justify-content:center;flex:none;position:relative}
.gn{font-weight:700;letter-spacing:-0.02em;white-space:nowrap}
.gt{font-weight:500;white-space:nowrap}`;
const q = (b, t) => `<p class="q"><b>${b}</b> ${t}</p>`;
const cellB = (html, bold, rest, tag) => `<div class="cell">${tag ? `<div class="tag">${tag}</div>` : ''}${html}<div class="cap">${bold} <span>· ${rest}</span></div></div>`;
// Rows = pane sizes, columns = widgets; under each pane, what the rules did to it.
const matrix = (cols) => {
  const head = `<div class="mxr"><div class="rowlab"></div>${cols.map((c) => `<div class="colh">${c.label}<span>${c.sub ?? ''}</span></div>`).join('')}</div>`;
  const rows = SIZES.map((size) => `<div class="mxr"><div class="rowlab">${size.toUpperCase()}<span>${Math.round(HEIGHT[size])} high</span></div>${cols.map((c) => { const s = specimen(c.w, size); return `<div>${s.html}<div class="note">${s.notes.join(' · ') || 'everything shows'}</div></div>`; }).join('')}</div>`);
  return `<div class="mx">${head}${rows.join('')}</div>`;
};
const strips = (label, ws) => `<div class="mxr"><div class="rowlab">${label}</div>${ws.map((w) => { const s = specimen(w, 'strip'); return `<div>${s.html}<div class="note">${s.notes.join(' · ') || 'everything shows'}</div></div>`; }).join('')}</div>`;

const boards = [];
const add = (file, title, w, over, h1, sub, body) => boards.push({ file, title, w, over, h1, sub, body });

// ---- 1 · the single-agent widget: every size, every status -----------------------------------
add('R5bSizes', 'The agent widget at every size', 1016, 'ROUND 5 · REFINED · THE SINGLE-AGENT WIDGET', 'Every size, every status',
  'One layout: a byline the OS draws (kind icon with a state badge, the project, since when) and a headline in plain words. The icon is 22 units from the full screen down to the strip. Under each pane: what gave way.',
  `${matrix(['working', 'ask', 'done'].map((k) => ({ label: STATUS_NAME[k].toUpperCase(), w: AG[k](1) })))}
<div style="height:8px"></div>
${matrix(['failed', 'warning', 'info'].map((k) => ({ label: STATUS_NAME[k].toUpperCase(), w: AG[k](1) })))}
<div class="rules">
${q('Drop order, the same at every size:', 'the detail (full only) › the seconds of the time › the time › the headline steps down its sizes › the headline is cut at the end of its last line › the name is cut. In a strip the headline goes before the name is touched: it stays while ten of its characters fit, then the time takes its place, and the badge alone says the state.')}
${q('An outcome or a notice at full screen', 'takes B\'s form: the same icon at 56 with a 25 badge above the name and the time. It is the one place where the icon is not 22.')}
${q('An ask', 'keeps its two buttons down to a third: in a half the question moves beside the icon (two lines at 17 or 15) and name and time give way; in a third it is one line. Below a third there are no buttons, so the OS never leaves an unanswered ask there on its own.')}
</div>`);

for (const k of Object.keys(AG)) {
  const cross = k === 'working' || k === 'done' || k === 'ask'
    ? strips('STRIP<span>crossed</span>', [{ ...AG[k](0), head: AG[k](2).head }, { ...AG[k](2), head: AG[k](0).head }, { ...AG[k](1), head: AG[k](0).head }]) : '';
  add(`R5bLen${k[0].toUpperCase()}${k.slice(1)}`, `Lengths: ${k}`, 1016, 'ROUND 5 · REFINED · LENGTHS', `${STATUS_NAME[k]}: short, medium, long`,
    'The same widget with a short, a medium and a long project name and headline. Texts are fitted with the real advances of Space Grotesk; nothing below 14 units.',
    `${matrix([0, 1, 2].map((i) => ({ label: ['SHORT', 'MEDIUM', 'LONG'][i], sub: `${AG[k](i).name.length} + ${AG[k](i).head.length} characters`, w: AG[k](i) })))}${cross ? `<div class="mx">${cross}</div><p class="q"><b>Crossed:</b> a short name with a long headline, a long name with a short headline, and the medium name with a short one.</p>` : ''}`);
}

// ---- 2 · the five comparison screens ---------------------------------------------------------
const api = AG.working(0), fw = { ...AG.done(1), head: 'Display driver ported', time: ['4m'], detail: '12 files · tests pass' };
const docsAsk = { s: 'need', kind: 'agent', mark: 'ask', name: 'docs', time: ['40s'], head: 'Delete the dist folder?', choice: ['Keep', 'Delete'] };
const pasta = (s = 'calm') => ({ s, kind: 'timer', name: 'Pasta', value: '12:40', edge: 0.38 });
const trash = (s = 'calm') => ({ s, kind: 'reminder', name: 'Trash out', value: '19:00' });
const mail = (s = 'calm') => ({ s, kind: 'mail', name: 'Mail', value: '3', unit: 'unread' });
const apiFull = { ...AG.working(0), head: 'Fixing the login redirect', detail: 'bun test' };
const refined = {
  s1: [F(apiFull), 'One agent', 'the headline says what it does; the byline signs it'],
  s2: [dev(stack(P({ ...apiFull }, 119, 'top'), P(fw, 119, 'bottom'))), 'Two agents', 'same icon, same place; the badge says done'],
  s3: [dev(stack(P(apiFull, 34, 'top'), P(docsAsk, 168), P(trash(), 34, 'bottom'))), 'Three panes', 'shrimp, shrimp with a question, bell'],
  s4: [dev(stack(P(apiFull, 34, 'top'), P(fw, 34), P(docsAsk, 34), P(pasta(), 60), P(trash('calm2'), 34), P(mail(), 34, 'bottom'))), 'Accordion of six', 'a column of 22-unit icons; names whole, headlines as far as they fit'],
  s5a: [F({ ...AG.done(0), detail: '12 files changed' }), 'Done', 'B\'s form: the agent with a check'],
  s5b: [F(AG.failed(0)), 'Failed', 'the shrimp pales, the cross is the only orange'],
  s5c: [F({ s: 'note', kind: 'device', mark: 'warn', name: 'ShrimpOS', time: ['now'], head: 'Battery at 12%', detail: 'Plug me in' }), 'Warning', 'the device with a triangle'],
  s5d: [F({ s: 'note', kind: 'device', mark: 'info', name: 'ShrimpOS', time: ['now'], head: 'Update ready', detail: 'Version 0.3 · installs tonight' }), 'Info', 'the device with a ring'],
};
const pair = (k, tag) => `${cellB(...today.frames[k], `${tag} · TODAY`)}${cellB(...refined[k], `${tag} · REFINED`)}`;
add('R5bCompare', 'Today and refined: screens 1 to 4', 720, 'ROUND 5 · REFINED · SCREENS 1 TO 4 OF 5', 'Today and refined',
  'The same four screens as the first pass, at the same pane sizes: today on the left, the refined direction on the right.',
  `<div class="grid">${['s1', 's2', 's3', 's4'].map((k, i) => pair(k, `SCREEN ${i + 1}`)).join('\n')}</div>
<div class="rules">${q('Screen 4:', 'kept at today\'s panes to compare like with like (the timer open, the ask in a strip). With the refined rule an unanswered ask opens to a third; see "Kinds told apart".')}</div>`);
add('R5bOutcomes', 'Today and refined: outcomes', 720, 'ROUND 5 · REFINED · SCREEN 5 OF 5', 'Outcomes and notices',
  'Done, failed, a warning and an info at full screen take B\'s form inside the C base: a big kind icon with the state badge, then the headline. Below a full screen they are the ordinary byline with the 12-unit badge.',
  `<div class="grid">${[['s5a', 'DONE'], ['s5b', 'FAILED'], ['s5c', 'WARNING'], ['s5d', 'INFO']].map(([k, t]) => pair(k, t)).join('\n')}
${cellB(dev(stack(P({ ...AG.done(1), time: ['4m'] }, 119, 'top'), P(AG.failed(0), 119, 'bottom'))), 'In a half', 'the ordinary byline; the badge is 12', 'SMALLER PANES')}
${cellB(dev(stack(P({ ...AG.done(1), time: ['4m'] }, 78.67, 'top'), P({ ...AG.warning(0), time: ['3m'] }, 78.67), P({ ...AG.info(1), name: 'docs' }, 78.67, 'bottom'))), 'In thirds', 'check, triangle, ring: told apart by shape', 'SMALLER PANES')}</div>`);

// ---- 3 · kinds told apart by icon ------------------------------------------------------------
const reminderCard = { s: 'need', kind: 'reminder', name: 'Reminders', time: ['now'], head: 'Take the trash out', choice: ['Later', 'Done'] };
add('R5bMixed', 'Kinds told apart by icon', 720, 'ROUND 5 · REFINED · MIXED SCREENS', 'Kinds told apart by icon',
  'Agents, a timer, a reminder and an unread count on one screen. Every pane starts with its kind icon at the same size and place; a widget with a number keeps the number where an agent has its headline.',
  `<div class="grid">
${cellB(dev(stack(P(apiFull, 34, 'top'), P(fw, 34), P(docsAsk, 34), P(pasta(), 60), P(trash('calm2'), 34), P(mail(), 34, 'bottom'))), 'Accordion of six', 'three shrimps, a timer, a bell, an envelope; the timer open', 'SIX WIDGETS')}
${cellB(dev(stack(P(apiFull, 30, 'top'), P(fw, 30), P(docsAsk, 80), P(pasta(), 30), P(trash('calm2'), 30), P(mail(), 30, 'bottom'))), 'The ask opens to a third', 'proposed: the five strips give 4 units each (30), so the buttons show', 'SIX WIDGETS')}
${cellB(dev(stack(P(apiFull, 78.67, 'top'), P(pasta('calm'), 78.67), P({ ...mail('calm2') }, 78.67, 'bottom'))), 'Three equal panes', 'an agent, a timer, a count', 'THREE PANES')}
${cellB(dev(stack(P(apiFull, 34, 'top'), P(reminderCard, 168), P(mail(), 34, 'bottom'))), 'A reminder card', 'the Reminders app: its text, Later / Done; a bell, no badge', 'THREE PANES')}
${cellB(dev(stack(P({ ...apiFull, name: 'shrimp-firmware' }, 119, 'top'), P(pasta('calm'), 58.5), P(mail('calm2'), 58.5, 'bottom'))), 'A half and two quarters', 'the open agent keeps two lines', 'THREE PANES')}
${cellB(dev(stack(P(pasta('calm'), 119, 'top'), P(reminderCard, 119, 'bottom'))), 'A timer and the card in a half', 'a value widget at half; the card in the compact ask form', 'TWO PANES')}
</div>`);

// ---- 4 · the multi-entity grid ---------------------------------------------------------------
// State shrimps: the playful form, for the grid. Extras sit up and to the right of the body.
const ARCS = [[22, 58, 174], [20, 35, 236], [19, 35, 274], [17, 35, 312], [15, 33, 350], [13, 30, 26], [11, 26, 60]];
const star = (x, y, r) => `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;
const stateShrimp = (state, size, body, eye) => {
  const b = state === 'failed' ? (body === K ? '#8A8580' : DIM) : body;
  const eyes = {
    working: `<circle cx="23" cy="37" r="4.2" fill="${eye}"/>`,
    asks: `<circle cx="23" cy="37" r="5" fill="${eye}"/>`,
    done: `<path d="M17.5 39.5q5.5-8 11 0" fill="none" stroke="${eye}" stroke-width="3.4" stroke-linecap="round"/>`,
    failed: `<path d="M19 33l8 8M27 33l-8 8" fill="none" stroke="${eye}" stroke-width="3" stroke-linecap="round"/>`,
    idle: `<path d="M18 38h10" fill="none" stroke="${eye}" stroke-width="3.2" stroke-linecap="round"/>`,
  }[state];
  const extra = {
    working: `<circle cx="88" cy="16" r="6.5" fill="${b}"/><circle cx="102" cy="0" r="4.5" fill="${b}"/><circle cx="79" cy="-3" r="3.2" fill="${b}"/>`,
    asks: `<circle cx="78" cy="22" r="3.6" fill="${b}"/><circle cx="96" cy="4" r="17" fill="${b}"/><g transform="translate(79.5 -12.5) scale(0.6875)"><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 37v.01" fill="none" stroke="${eye}" stroke-width="5.6" stroke-linecap="round"/></g>`,
    done: `<path d="${star(92, 8, 15)}${star(108, 30, 8)}${star(74, -6, 7)}" fill="${b}"/>`,
    failed: `<path d="M90 -8C99 5 99 14 90 17C81 14 81 5 90 -8Z" fill="${b}"/>`,
    idle: `<path d="M80 2h12l-12 13h12M99 -13h8l-8 9h8" fill="none" stroke="${b}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  }[state];
  return `<svg viewBox="0 -18 118 118" width="${size}" height="${size}" fill="none" stroke="${b}" style="flex:none;display:block" role="img" aria-label="Shrimp, ${state}">
${ARCS.map(([sw, len, rot]) => `<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="${sw}" stroke-dasharray="${len} ${360 - len}" transform="rotate(${rot} 50 50)"/>`).join('')}
<path d="M50 71L33 64L37 76L32 88L50 81Z" fill="${b}" stroke="none"/>
<path d="M15 50C4 56 2 70 8 82M18 52C10 62 10 74 16 84" stroke-width="4" stroke-linecap="round"/>${eyes}${extra}</svg>`;
};
// An entity of the grid: its state picks the tile's surface, the shrimp's face and the badge.
const ENT = {
  working: { s: 'work', mark: null },
  asks: { s: 'need', mark: 'ask' },
  done: { s: 'note', mark: 'check' },
  failed: { s: 'calm2', mark: 'cross' },
  idle: { s: 'calm2', mark: null },
};
const tile = (state, size, ground = 'calm') => {
  const e = ENT[state], c = S[e.s];
  const b = size >= 60 ? Math.round(size * 0.3) : size >= 44 ? 16 : 12;
  const bd = e.mark ? `<div style="position:absolute;right:${-Math.round(b * 0.32)}px;bottom:${-Math.round(b * 0.32)}px">${badge(e.mark, b, ground)}</div>` : '';
  return `<div class="tile" style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.28)}px;background:${c.bg}">${stateShrimp(state, Math.round(size * 0.84), c.fg, c.bg)}${bd}</div>`;
};
const CREW = [
  ['api', 'working', 'Fixing the login redirect'], ['shrimp-firmware', 'done', 'Display driver ported'], ['docs', 'asks', 'Delete the dist folder?'],
  ['web', 'working', 'Updating the dependencies'], ['infra', 'failed', 'Deploy stopped at migrate'], ['billing', 'idle', 'Waiting for you'],
  ['search', 'working', 'Indexing the new docs'], ['mobile', 'done', 'Release notes written'], ['hub', 'working', 'Porting the layout tests'],
  ['lab', 'idle', 'Idle'], ['ci', 'working', 'Running the nightly build'], ['plugin', 'done', 'Hooks installed'],
];
const VERB = { working: 'working', asks: 'asks', done: 'done', failed: 'failed', idle: 'idle' };
// The grid at full screen (180 × 180 inside the padding). Breakpoints: 1, 2, 3 rows with text;
// 4 = 2 × 2 with names; 5–6 = 3 × 2; 7–9 = 3 × 3; 10–12 = 4 × 3; 13–16 = 4 × 4.
const tiles = (list, size, cols, gap, ground) => `<div style="display:grid;grid-template-columns:repeat(${cols},${size}px);gap:${gap}px">${list.map(([, st]) => tile(st, size, ground)).join('')}</div>`;
const urgent = (list) => { const a = list.find(([, st]) => st === 'asks') ?? list.find(([, st]) => st === 'failed') ?? list.find(([, st]) => st === 'done'); return a ? `${a[0]} ${VERB[a[1]]}` : `${list.length} working`; };
const caption = (list, w = 180) => {
  const asks = list.filter(([, st]) => st === 'asks').length;
  return `<div style="display:flex;justify-content:space-between;align-items:baseline;width:${w}px"><div class="nm">${urgent(list)}</div><div class="tm" style="color:${DIM}">${list.length} agents${asks > 1 ? ` · ${asks} ask` : ''}</div></div>`;
};
const gridFull = (n) => {
  const list = CREW.slice(0, n);
  if (n === 1) { const [name, st, text] = list[0]; const f = wrap(text, 16, 180, 2, 500, 0); return `${tile(st, 88)}<div class="gn" style="font-size:28px;line-height:30px;margin-top:10px">${name}</div><div class="gt" style="font-size:16px;line-height:21px;color:${DIM};margin-top:2px">${f.lines.join('<br>')}</div>`; }
  if (n === 2) return list.map(([name, st, text]) => { const f = wrap(text, 15, 102, 2, 500, 0); return `<div style="display:flex;align-items:center;gap:14px">${tile(st, 64)}<div><div class="gn" style="font-size:20px;line-height:23px">${measure(name, 20, 700, -0.02) > 102 ? cutTo(name, 102, 20, 700, -0.02) : name}</div><div class="gt" style="font-size:15px;line-height:19px;color:${DIM}">${f.lines.join('<br>')}</div></div></div>`; }).join('<div style="height:22px"></div>');
  if (n === 3) return list.map(([name, st, text]) => `<div style="display:flex;align-items:center;gap:12px">${tile(st, 48)}<div><div class="gn" style="font-size:17px;line-height:20px">${measure(name, 17, 700, -0.02) > 120 ? cutTo(name, 120, 17, 700, -0.02) : name}</div><div class="gt" style="font-size:14px;line-height:18px;color:${DIM}">${measure(text, 14, 500) > 120 ? cutTo(text, 120, 14, 500, 0) : text}</div></div></div>`).join('<div style="height:16px"></div>');
  if (n === 4) return `<div style="display:grid;grid-template-columns:84px 84px;gap:8px 12px">${list.map(([name, st]) => `<div style="display:flex;flex-direction:column;align-items:center">${tile(st, 64)}<div class="nm" style="font-size:14px;line-height:18px;margin-top:4px">${measure(name, 14, 600) > 84 ? cutTo(name, 84, 14, 600, 0) : name}</div></div>`).join('')}</div>`;
  if (n <= 6) return `${tiles(list, 54, 3, 9)}<div style="height:14px"></div>${caption(list)}`;
  if (n <= 9) return tiles(list, 54, 3, 9);
  if (n <= 12) return `${tiles(list, 40, 4, 6.66)}<div style="height:12px"></div>${caption(list)}`;
  return tiles(list, 40, 4, 6.66);
};
const G = (n) => dev(`<div class="full">${gridFull(n)}</div>`, 'calm');
add('R5bGrid', 'The multi-entity grid', 1016, 'ROUND 5 · REFINED · THE MULTI-ENTITY WIDGET', 'One icon per entity',
  'A second agent widget, and a general building block (one icon per device in a smart home later): one pane, one tile per entity in its status colour, the state badge on the tile. Up to three entities each has its text beside it; four is the breakpoint to a grid with names; from five it is one icon per entity. Agents get the playful state shrimps here.',
  `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${[1, 2, 3, 4, 6, 9, 12].map((n) => cellB(G(n), `${n} ${n === 1 ? 'agent' : 'agents'}`, { 1: 'tile 88, name 28, text 16', 2: 'rows: tile 64, name 20, text 15 on two lines', 3: 'rows: tile 48, name 17, text 14 on one line', 4: 'the breakpoint: 2 × 2, tile 64, names 14, no text', 6: '3 × 2, tile 54, no names; a caption names the most urgent', 9: '3 × 3, tile 54; no room for a caption', 12: '4 × 3, tile 40; the shrimp faces stop reading, colour and badge carry' }[n])).join('\n')}
<div class="cell" style="justify-content:center"><div class="rules">
${q('Breakpoints:', '1 · 2 · 3 rows with text › 4: 2 × 2 with names › 5–6: 3 × 2 › 7–9: 3 × 3 › 10–12: 4 × 3 › 13–16: 4 × 4. More than 16: the last tile is a count.')}
${q('Order:', 'by arrival and stable, so a tile keeps its place when states change.')}
${q('A question', 'still arrives as the single-agent ask (a peek, then a split): the grid has no buttons.')}
</div></div>
</div>
<h2 class="h2">State shrimps, large enough to judge</h2>
<div style="display:flex;gap:20px;padding:0 20px;justify-content:space-between">${['working', 'asks', 'done', 'failed', 'idle'].map((st) => `<div style="display:flex;flex-direction:column;align-items:center;gap:10px"><div style="background:#000;padding:14px;border-radius:22px">${tile(st, 132)}</div><div class="cap">${st} <span>· ${{ working: 'grey tile, bubbles', asks: 'orange tile, a thought', done: 'white tile, sparkles', failed: 'pale, a drop, a cross', idle: 'near-black tile, asleep' }[st]}</span></div></div>`).join('')}</div>
<div style="display:flex;flex-wrap:wrap;gap:20px 26px;padding:0 20px;align-items:flex-end">${[88, 64, 54, 48, 40].map((sz) => `<div style="display:flex;flex-direction:column;gap:8px"><div style="background:#000;padding:10px;border-radius:16px;display:flex;gap:8px">${['working', 'asks', 'done', 'failed', 'idle'].slice(0, sz > 60 ? 3 : 5).map((st) => tile(st, sz)).join('')}</div><div class="cap">tile ${sz} <span>· shrimp ${Math.round(sz * 0.84 * 100 / 118)}</span></div></div>`).slice(1).join('')}</div>
<div class="rules">${q('The tile is a small surface:', 'grey works, white is news, orange asks, near-black is quiet. The badge is the same mark as everywhere else, ringed in the pane\'s black. The face is the playful third signal and the first to stop reading (below a tile of about 48).')}</div>`);

// The grid in a half pane (87 × 180 inside the padding), and its one-line form below a half.
const gridHalf = (n) => {
  const list = CREW.slice(0, n);
  if (n === 1) { const [name, st, text] = list[0]; return `<div style="display:flex;align-items:center;gap:14px">${tile(st, 64)}<div><div class="gn" style="font-size:20px;line-height:23px">${name}</div><div class="gt" style="font-size:15px;line-height:19px;color:${DIM}">${wrap(text, 15, 102, 2, 500, 0).lines.join('<br>')}</div></div></div>`; }
  if (n === 2) return list.map(([name, st, text]) => `<div style="display:flex;align-items:center;gap:10px">${tile(st, 38)}<div><div class="gn" style="font-size:15px;line-height:18px">${measure(name, 15, 700, -0.02) > 130 ? cutTo(name, 130, 15, 700, -0.02) : name}</div><div class="gt" style="font-size:14px;line-height:17px;color:${DIM}">${measure(text, 14, 500) > 130 ? cutTo(text, 130, 14, 500, 0) : text}</div></div></div>`).join('<div style="height:8px"></div>');
  if (n <= 4) return `${tiles(list, 40, 4, 6.66)}<div style="height:8px"></div>${caption(list)}`;
  if (n <= 8) return tiles(list, 40, 4, 6.66);
  return `${tiles(list, 26, 6, 4.8)}`;
};
const gridLine = (n, size) => {
  const list = CREW.slice(0, n), count = (st) => list.filter(([, s]) => s === st).length;
  const pairs = [['ask', 'asks'], ['cross', 'failed'], ['check', 'done']].filter(([, st]) => count(st)).map(([m, st]) => `<div style="display:flex;align-items:center;gap:1px">${badge(m, 14, 'calm')}<div class="v" style="font-size:15px;letter-spacing:-0.01em">${count(st)}</div></div>`).join('');
  return { row: true, html: `<div style="display:flex;align-items:center;gap:${GAP}px">${kicon('agent', ICON, W, K)}<div class="nm">${n} agents</div></div><div style="display:flex;gap:6px;align-items:center">${pairs}</div>` };
};
const GP = (inner, h, pos, row) => `<div class="${row ? 'r' : 'pane'}" style="background:#000;color:${W};height:${h}px;${pos === 'top' ? 'padding-top:8px;' : pos === 'bottom' ? 'padding-bottom:8px;' : ''}">${inner}</div>`;
add('R5bGridHalf', 'The grid in a split pane', 720, 'ROUND 5 · REFINED · THE GRID IN A SPLIT', 'The grid in a half pane',
  'An experiment: the grid beside another widget. A half is 87 × 180 units inside the padding.',
  `<div class="grid">
${[1, 2, 3, 4, 6, 9, 12].map((n) => cellB(dev(stack(GP(gridHalf(n), 119, 'top'), P(n % 2 ? pasta('calm2') : { ...mail('calm2') }, 119, 'bottom'))), `${n} ${n === 1 ? 'agent' : 'agents'} in a half`, { 1: 'as two at full screen', 2: 'rows: tile 38, name 15, text 14 cut', 3: 'one row of tiles 40 and the caption', 4: 'the same row, full', 6: 'two rows of 40; no caption', 9: 'tiles of 26: colour and badge only', 12: 'tiles of 26; the faces are gone' }[n])).join('\n')}
${cellB(dev(stack(GP(gridHalf(6), 119, 'top'), P(docsAsk, 119, 'bottom'))), 'The use that matters', 'the grid above, the question of the orange one below')}
${cellB(dev(stack(GP(gridLine(6).html, 34, 'top', true), P(pasta('calm2'), 119), GP(gridLine(12).html, 78.67, 'bottom', true))), 'Below a half', 'one line: the kind icon, the count, a badge with a number per state that matters')}
<div class="cell" style="justify-content:center"><div class="rules">
${q('Verdict: allow it in a half, not below.', 'Up to eight agents a half holds tiles of 40, the same as twelve at full screen, so nothing new has to be read. From nine the tiles are 26 and only colour and badge carry: usable, but the grid is then a status light, not a view.')}
${q('Below a half', 'the grid is not a grid: it collapses to one line with counts. That is one more form, and it reuses the badge.')}
${q('Why allow it at all:', 'a question arrives as its own pane, so the grid has to share the screen in the one moment that matters.')}
</div></div>
</div>`);

// ---- 5 · the icon set and the badge system ---------------------------------------------------
const SURF = [['calm', 'black'], ['calm2', 'calm 2'], ['work', 'grey'], ['note', 'white'], ['need', 'orange']];
const KIND_USE = { agent: 'any agent; the hero icon', timer: 'timers, stopwatches', reminder: 'reminders, alarms', calendar: 'events, dates', mail: 'mail, inboxes', message: 'chats, mentions', list: 'lists, tasks', home: 'the home, rooms', light: 'lights, switches', climate: 'temperature, heating', weather: 'weather', music: 'music, media', lock: 'doors, locks, security', chart: 'numbers, trends, money', device: 'the device itself, batteries', app: 'anything else (the fallback)' };
const swatch = (s, inner, wd = 96, hg = 60) => `<div style="width:${wd}px;height:${hg}px;border-radius:12px;background:${S[s].bg};display:flex;align-items:center;justify-content:center;gap:18px;box-shadow:0 0 0 1px #0a0a0b">${inner}</div>`;
const ALLOW = { // mark × status
  none: ['yes', 'yes', 'yes', 'yes'], check: ['quiet', 'no', 'yes', 'no'], cross: ['quiet', 'no', 'yes', 'yes'], warn: ['quiet', 'no', 'yes', 'yes'], info: ['yes', 'no', 'yes', 'no'], ask: ['no', 'no', 'no', 'yes'],
};
const MARK_NAME = { none: 'no badge', check: 'check', cross: 'cross', warn: 'warning triangle', info: 'info ring', ask: 'question' };
const MARK_MEANS = { none: 'nothing to report', check: 'it worked', cross: 'it failed', warn: 'it goes on, but look', info: 'something to know', ask: 'waiting for your answer' };
add('R5bIcons', 'The icon set and the badge system', 1016, 'ROUND 5 · REFINED · ICONS AND BADGES', 'A kind icon with a state badge',
  'The building block of the whole system: the primary icon says what kind of thing a pane is, the secondary badge says what state it is in. Sixteen kinds in one style (solid shapes on a 24 grid, details cut out in the surface colour, the weight of the shrimp); five marks.',
  `<h2 class="h2">The kind icons: a fixed set the assistant picks from</h2>
<div style="display:grid;grid-template-columns:repeat(8,1fr);gap:18px 10px">${KINDS.map((k) => `<div style="display:flex;flex-direction:column;align-items:center;gap:8px"><div style="width:96px;height:96px;border-radius:20px;background:#000;display:flex;align-items:center;justify-content:center">${kicon(k, 60, W, K)}</div><div style="display:flex;gap:6px;align-items:center"><div style="width:34px;height:34px;border-radius:8px;background:#000;display:flex;align-items:center;justify-content:center">${kicon(k, 22, W, K)}</div><div style="width:34px;height:34px;border-radius:8px;background:${W};display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1px #bdbdbd">${kicon(k, 22, K, W)}</div></div><div class="cap" style="text-align:center;font-size:12px;line-height:15px">${k}<br><span>${KIND_USE[k]}</span></div></div>`).join('')}</div>
<p class="q"><b>Large (60) and at the size of the byline (22, on black and on white).</b> The shrimp takes a heavier cut below 40 units: thicker antennae, a larger eye.</p>
<h2 class="h2">The badge on every surface</h2>
<table class="t"><tr><th>Mark</th>${SURF.map(([, n]) => `<th>${n}</th>`).join('')}<th>Means</th></tr>
${MARKS.map((m) => `<tr><td><b>${MARK_NAME[m]}</b></td>${SURF.map(([s]) => `<td>${swatch(s, `${iconB('agent', 22, s, m)}${iconB(m === 'warn' ? 'device' : m === 'info' ? 'mail' : 'agent', 44, s, m)}`, 124, 68)}</td>`).join('')}<td>${MARK_MEANS[m]}</td></tr>`).join('\n')}</table>
<div class="rules">
${q('Sizes:', 'icon 22, badge 12 with a ring of 1.5 in the surface colour, sitting 5 units out to the right and 4 below the icon\'s box. Large icons (the full-screen outcome, the grid\'s tiles) take a badge of 44 % (56 → 25). The slot is 22 wide; the badge overhangs into the 9-unit gap before the name.')}
${q('Colours:', 'the badge is the text colour with the mark cut in the surface colour, so it is black on white and orange, warm white on the dark surfaces. One exception: the cross is the accent (orange, with a black cross; black with an orange cross on the orange surface), and with it the icon goes pale. The info is hollow, so it weighs least. All fills are opaque.')}
${q('Shapes, not colours:', 'three discs told apart by their mark (check, cross, question), a triangle, a ring.')}
</div>
<h2 class="h2">Which mark may go with which status</h2>
<table class="t"><tr><th>Mark</th><th>calm (black)</th><th>working (grey)</th><th>notice (white)</th><th>needs you (orange)</th><th>For an agent</th></tr>
${Object.keys(ALLOW).map((m) => `<tr><td><b>${MARK_NAME[m]}</b></td>${ALLOW[m].map((a) => `<td class="${a === 'no' ? 'no' : 'yes'}">${a === 'yes' ? 'yes' : a === 'quiet' ? 'yes, once quiet' : 'rejected'}</td>`).join('')}<td>${{ none: 'working, idle', check: 'done', cross: 'failed', warn: 'a warning', info: 'an info', ask: 'needs you (set by the OS when a Choice is unanswered)' }[m]}</td></tr>`).join('\n')}</table>
<div class="rules">${q('Failed', 'is drawn on black here, as in round 4 and the first pass (a notice with the black surface). Whether it should be white like other news is an open question.')}
${q('"Once quiet":', 'a notice that the OS has let go quiet after five minutes keeps its mark on the calm surface; a widget cannot ask for calm with a check itself. A working widget never wears a mark: grey means "not finished". Orange with a check is rejected by the validator.')}</div>`);

// ---- 6 · moments: the ask in small panes, the answer, the toast ------------------------------
const askLong = { ...docsAsk, name: 'shrimp-firmware', head: 'Run the migration on staging?', choice: ['Not now', 'Run it'] };
const toast = (() => {
  const text = wrap('Trash goes out at 7. I set a reminder.', 16, 118, 3, 600, 0);
  return dev(`${stack(P({ s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40' }, 142, 'top'), `<div style="height:96px;flex:none;background:${CALM2}"></div>`)}
<div style="position:absolute;left:14px;bottom:-12px">${stateShrimp('done', 84, O, CALM2)}</div>
<div style="position:absolute;left:88px;bottom:20px;width:134px;box-sizing:border-box;background:${W};color:${K};border-radius:16px;padding:8px 10px 9px;font:600 16px/19px 'Space Grotesk',sans-serif;white-space:nowrap">${text.lines.join('<br>')}<svg viewBox="0 0 12 14" width="12" height="14" style="position:absolute;left:-9px;bottom:12px"><path d="M12 0v14L0 9z" fill="${W}"/></svg></div>`);
})();
add('R5bMoments', 'The ask in small panes, the answer, the toast', 720, 'ROUND 5 · REFINED · MOMENTS', 'Asking, answering, speaking',
  'An ask keeps its buttons down to a third. While exactly one unanswered question shows its buttons, the left device button picks the first option and the right one the second. The chosen option shows a check for one second.',
  `<div class="grid">
${cellB(dev(stack(P(apiFull, 119, 'top'), P(docsAsk, 119, 'bottom'))), 'An ask in a half', 'the question beside the icon, buttons of 40: 83 of the 87 units (today it needs 98 and loses the buttons)', 'ASK')}
${cellB(dev(stack(P(apiFull, 119, 'top'), P({ ...docsAsk, answered: 1 }, 119, 'bottom'))), 'Answered', 'the chosen button filled with a check, the other dimmed, for one second', 'ANSWERED')}
${cellB(F(askLong), 'An ask at full screen', 'byline, the question on up to three lines, buttons of 46', 'ASK')}
${cellB(F({ ...askLong, answered: 0 }), 'Answered with the left button', 'the outlined option fills when it is the one chosen; a label too long to sit beside the check gives way to it', 'ANSWERED')}
${cellB(dev(stack(P(pasta('calm'), 78.67, 'top'), P(askLong, 78.67), P(apiFull, 78.67, 'bottom'))), 'An ask in a third', 'one line of question (cut here), buttons of 34 with 15-unit labels', 'ASK')}
${cellB(dev(stack(P(pasta('calm'), 78.67, 'top'), P({ ...askLong, answered: 1 }, 78.67), P(apiFull, 78.67, 'bottom'))), 'Answered in a third', 'the same check', 'ANSWERED')}
${cellB(dev(stack(P(docsAsk, 119, 'top'), P(reminderCard, 119, 'bottom'))), 'Two questions at once', 'both show buttons, so the device buttons answer neither: open one first', 'EDGE CASE')}
${cellB(toast, 'The assistant speaks', 'exploratory, one first idea: the orange shrimp leans in from the corner with a speech bubble, in a pane of 96 that rises like a peek; the screen above makes room; it leaves by itself', 'EXPLORATORY · THE TOAST')}
</div>
<div class="rules">${q('The toast is not designed yet.', 'It is here to show where the assistant\'s own shrimp lives: in elevated moments (this, and the celebration), never in a byline. Open: how long it stays, whether a button dismisses it, whether it may carry one action.')}</div>`);

// ---- write -----------------------------------------------------------------------------------
// Board heights are measured from the rendered pages; a board that grows needs its height here
// and in boards/canvas.json. R5B_HEIGHTS (JSON) overrides them while measuring.
const HEIGHTS = { R5bSizes: 2194, R5bLenWorking: 1278, R5bLenAsk: 1278, R5bLenDone: 1278, R5bLenFailed: 1105, R5bLenWarning: 1105, R5bLenInfo: 1105, R5bCompare: 1866, R5bOutcomes: 2178, R5bMixed: 1438, R5bGrid: 1946, R5bGridHalf: 2004, R5bIcons: 2115, R5bMoments: 2052 };
if (process.env.R5B_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R5B_HEIGHTS));
if (require.main === module) {
  for (const b of boards) {
    const html = board(b.title, b.w, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(CSS0, CSS);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(boards.length, 'boards written:', boards.map((b) => b.file).join(' '));
}

// The pieces the later rounds build on (r5c-boards.cjs, r5d-boards.cjs, cc-boards.cjs).
module.exports = { S, measure, cutTo, wrap, fitHead, lh, headHtml, KIND, kicon, badge, badgeSize, iconB, ICON, GAP, WIDE, content, P, F, ARCS, star, CREW, AG, apiFull, fw, docsAsk, askLong, pasta, trash, mail, reminderCard, toast, CSS, CSS0, cellB, q, stateShrimp };
