// Writes the boards of round 8 into boards/: R8*.dc.html. The shrimp overlay after two days of
// spoken use: the round the basic overlay (#118) was built to be followed by. Six moments, each
// with two or three options where a real choice exists and one recommended: listening
// (R8Listen), what shows behind the bubble (R8Behind), replies and their time (R8Reply),
// approvals (R8Approve), errors (R8Errors), an answer without words (R8Done); then the builders'
// sheet (R8Build). See round-8-overlay.md. Every frame is built from the pieces of the earlier
// rounds (r5b, r5c, r5d, r7) and the overlay's numbers as built (tokens.json, metrics.Overlay),
// so the boards sit in the same design. Blue is the boards' annotation colour and never on the
// device. Usage: node r8-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, DIMW, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { measure, wrap, iconB, badge, P, F, q, apiFull } = B;
const C = require('./r5c-boards.cjs');
const { over, dimmed, at } = C;
const D = require('./r5d-boards.cjs');
const R7 = require('./r7-boards.cjs');
const { finger, chip, zone, h2, rules } = R7;
const OUT = path.join(__dirname, 'boards');

// ================================================================================================
// THE OVERLAY'S PIECES (as built: the shrimp 36 under the edge, the bubble's bottom at 72)
// ================================================================================================
const FONT = "'Space Grotesk',sans-serif";
const TRW = '#DDD7CF', PALE = '#A8A39C', OFF = '#5A5652'; // track on white, the pale dot, off on black
const BOTTOM = 72, WIDTH = 176;
const sh = (mode = 'talk', rise = 1) => D.pop.shrimp(mode, rise);
// The bubble (r5d's, with room for extras): warm white, a 3-unit black ring, a tail when the
// shrimp speaks.
const bub = (c, { tail = true, bottom = BOTTOM } = {}) => {
  const w = Math.round(c.w) + 32, h = Math.round(c.h) + 22, left = Math.round(120 - w / 2), d = 'M2 0H22L12 16Z', tx = 108 - left;
  return at(`left:${left}px;bottom:${bottom}px;width:${w}px;height:${h}px`, `${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}" fill="${W}" stroke="#000" stroke-width="6" stroke-linejoin="round"/></svg>` : ''}
<div style="position:absolute;inset:0;background:${W};color:#000;border-radius:${Math.min(20, h / 2)}px;box-shadow:0 0 0 3px #000;display:flex;align-items:center;justify-content:center;font:600 17px/21px ${FONT};white-space:nowrap">${c.html}</div>
${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}V-4H2Z" fill="${W}"/></svg>` : ''}`);
};
// A frame: the scene (dimmed unless told), the shrimp, a bubble, anything else on top.
const show = (scene, c, o = {}) => over(scene, `${o.shrimp ?? sh(o.mode, o.rise)}${c ? bub(c, o) : ''}${o.top ?? ''}`, o.dim ?? true);

// ---- what a bubble holds ----------------------------------------------------------------------
// Text: 17 / 600 on up to three lines of 176; longer, 15 on up to four (the floor).
const T = (text, size = 17, o = {}) => {
  const lh = size >= 17 ? 21 : 19, weight = o.weight ?? 600, f = wrap(text, size, o.width ?? WIDTH, o.lines ?? (size >= 17 ? 3 : 4), weight, 0);
  return { n: f.lines.length, cut: f.cut, w: Math.max(...f.lines.map((l) => measure(l, size, weight))), h: f.lines.length * lh, html: `<div style="font:${weight} ${size}px/${lh}px ${FONT};color:${o.color ?? '#000'};white-space:nowrap;text-align:left">${f.lines.join('<br>')}</div>` };
};
const fit = (text, o) => { const a = T(text, 17, o); return a.cut ? T(text, 15, o) : a; };
// Lines given, at a fixed height (a part keeps the size of the largest part).
const L = (lines, rows = lines.length, size = 17) => { const lh = size >= 17 ? 21 : 19; return { w: Math.max(...lines.map((l) => measure(l, size, 600))), h: rows * lh, html: `<div style="font:600 ${size}px/${lh}px ${FONT};white-space:nowrap;text-align:left;height:${rows * lh}px">${lines.join('<br>')}</div>` }; };
// A column of things; a `fill` takes the column's width.
const col = (parts, gap = 7, align = 'flex-start') => {
  const w = Math.ceil(Math.max(...parts.map((p) => p.w ?? p.minW ?? 0))), h = parts.reduce((a, p) => a + p.h, 0) + gap * (parts.length - 1);
  return { w, h, html: `<div style="display:flex;flex-direction:column;align-items:${align};gap:${gap}px;width:${w}px">${parts.map((p) => (p.fill ? p.fill(w) : p.html)).join('')}</div>` };
};
const rowOf = (parts, gap = 8, align = 'center') => ({ w: parts.reduce((a, p) => a + p.w, 0) + gap * (parts.length - 1), h: Math.max(...parts.map((p) => p.h)), html: `<div style="display:flex;align-items:${align};gap:${gap}px">${parts.map((p) => p.html).join('')}</div>` });
// The microphone (glyphs.json `mic`).
const micG = (size, c = '#000') => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="display:block;flex:none" fill="none"><rect x="8.3" y="1.6" width="7.4" height="12.8" rx="3.7" fill="${c}"/><path d="M5.2 10.8C5.2 14.7 8.2 17.6 12 17.6C15.8 17.6 18.8 14.7 18.8 10.8M12 17.6V21.6" stroke="${c}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const LEVEL = [8, 16, 28, 14, 34, 22, 30, 12, 20, 8], FLAT = LEVEL.map(() => 6);
const lvl = (hs = LEVEL, cs) => { const w = hs.length * 11 - 5; return { w, h: 36, html: `<svg viewBox="0 0 ${w} 36" width="${w}" height="36" style="display:block">${hs.map((h, i) => (h ? `<rect x="${i * 11}" y="${(36 - h) / 2}" width="6" height="${h}" rx="3" fill="${cs ? cs[i] : '#000'}"/>` : '')).join('')}</svg>` }; };
const micBox = (c) => ({ w: 105, h: 36, html: `<div style="width:105px;height:36px;display:flex;align-items:center;justify-content:center">${micG(30, c)}</div>` });
const dotsBox = (i = 1) => D.dotsAt(i);
// The time bar: a track on the bubble's white, the fill black, 4 high. `segs` parts, `cur` the
// one that fills, `frac` how far. `right` is what stands at its end (a count, a pause, a mic).
const tbar = ({ segs = 1, cur = 0, frac = 0.5, right, minW = 60 } = {}) => ({
  minW, h: right ? 14 : 4,
  fill: (w) => `<div style="display:flex;align-items:center;gap:7px;width:${w}px;height:${right ? 14 : 4}px"><div style="flex:1;display:flex;gap:4px">${Array.from({ length: segs }, (_, i) => `<div style="flex:1;height:4px;border-radius:2px;background:${TRW};overflow:hidden"><div style="width:${Math.round((i < cur ? 1 : i === cur ? frac : 0) * 100)}%;height:4px;border-radius:2px;background:#000"></div></div>`).join('')}</div>${right ?? ''}</div>`,
});
const count = (t) => `<div style="font:600 14px/14px ${FONT};color:${DIMW};flex:none">${t}</div>`;
const PAUSE = `<svg viewBox="0 0 12 14" width="12" height="14" style="display:block;flex:none"><rect x="1" y="1" width="3.6" height="12" rx="1.6" fill="#000"/><rect x="7.4" y="1" width="3.6" height="12" rx="1.6" fill="#000"/></svg>`;
const MIC14 = micG(14);
const withBar = (c, bar) => col([c, tbar(bar)], 8);
// A reply: the text over its time bar.
const reply = (text, frac = 0.5, bar = {}) => withBar(fit(text), { frac, ...bar });
// The check of a nod, at the dots' place.
const nod = { w: 46, h: 24, html: `<svg viewBox="0 0 46 24" width="46" height="24" style="display:block" fill="none"><path d="M12 12.5l8 8L34 4" stroke="#000" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>` };
// The pills (r5d's), the middle one for "more", and an answered pair.
const pills = (no = 'No', yes = 'Yes') => `${D.pill('l', no, false)}${D.pill('r', yes, true)}`;
const pillAt = (x, w, inner, style) => at(`left:${x - w / 2}px;top:6px;width:${w}px;height:28px;box-sizing:border-box;border-radius:14px;display:flex;align-items:center;justify-content:center;font:600 17px/21px ${FONT};${style}`, inner);
const MORE = pillAt(120, 40, `<svg viewBox="0 0 22 6" width="22" height="6" style="display:block"><circle cx="3" cy="3" r="2.6" fill="${DIM}"/><circle cx="11" cy="3" r="2.6" fill="${DIM}"/><circle cx="19" cy="3" r="2.6" fill="${DIM}"/></svg>`, `border:2px solid ${OFF};background:#000`);
const BACK = pillAt(120, 40, `<svg viewBox="0 0 24 24" width="18" height="18" style="display:block" fill="none" stroke="${DIM}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12H6M11.5 5.5L5 12l6.5 6.5"/></svg>`, `border:2px solid ${OFF};background:#000`);
const CHECK = `<svg viewBox="0 0 20 16" width="20" height="16" style="display:block" fill="none"><path d="M3 8.5l5 5L17 3" stroke="#000" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const answered = `${pillAt(60, 56, 'No', `border:2px solid ${OFF};background:#000;color:${OFF}`)}${pillAt(180, 56, CHECK, `border:2px solid ${W};background:${W}`)}`;
// A dim line inside the bubble (the hub's frame, a detail): 15 / 600 in the dim on white.
const dimLine = (text, width = WIDTH) => T(text, 15, { color: DIMW, lines: 1, width });
// The warning mark that leads an error (the badge shapes, on the bubble's white).
const WARN = { w: 22, h: 21, html: `<div style="width:22px;height:21px;display:flex;align-items:center;justify-content:center;overflow:visible">${badge('warn', 20, 'note')}</div>` };
const err = (text, frac, extra = []) => col([rowOf([WARN, T(text, 17, { width: WIDTH - 30 })], 8, 'flex-start'), ...extra, ...(frac === undefined ? [] : [tbar({ frac })])], 8);
// The shrimp with the "oops" eye (the failed state's eye of the kit).
const oops = () => sh('talk').replace(/<circle cx="23" cy="37" r="[\d.]+" fill="#000"\/>/, '<path d="M19 33l8 8M27 33l-8 8" fill="none" stroke="#000" stroke-width="3.2" stroke-linecap="round"/>');

// ---- the scenes underneath --------------------------------------------------------------------
const pastaW = { s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40', detail: 'Ends at 18:52' };
const weatherW = { s: 'calm', kind: 'weather', name: 'Lisbon', time: ['now'], value: '17°', detail: 'Light rain · high of 19' };
const teaW = { s: 'calm', kind: 'timer', name: 'Tea', value: '5:00', detail: 'Ends at 16:05' };
const sPasta = F(pastaW), sApi = F(apiFull), sWeather = F(weatherW);
const sSplit = dev(stack(P(apiFull, 119, 'top'), P(weatherW, 119, 'bottom')));
const sSplitTea = dev(stack(P(apiFull, 119, 'top'), P(teaW, 119, 'bottom')));
const sPeek = sApi.replace(/<\/div>$/, `${at('left:0;right:0;bottom:0', P(weatherW, 34, 'bottom'))}</div>`);
const sEmpty = R7.frames.e1;
// What an exchange made rides on top while the overlay is up: a quarter pane at the top edge.
const onTop = (w, lit) => dev(stack(P(w, 59, 'top'), lit ? dimmed(P(apiFull, 179, 'bottom')) : P(apiFull, 179, 'bottom')));
const sTop = onTop(weatherW), sTopLit = onTop(weatherW, true), sTeaTop = onTop(teaW), sTeaTopLit = onTop(teaW, true);

// ---- a cell: a frame, what the three buttons do there, a caption ------------------------------
// A row keeps its frames level: every tag has room for two lines, and when one cell of a row says
// what the buttons do, the others keep the strip's room.
const keys = (k) => `<div class="keys">${k.map((t) => `<div${t ? '' : ' class="n"'}><i></i>${t || 'nothing'}</div>`).join('')}</div>`;
const NOKEYS = '<!--keys-->';
const cell = (html, bold, rest, tag, k) => `<div class="cell"><div class="tag">${tag ?? ''}</div>${k ? keys(k) : NOKEYS}${html}<div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const rows3 = (cells) => { const any = cells.some((c) => c.includes('class="keys"')); return R7.rows3(cells.map((c) => c.split(NOKEYS).join(any ? '<div class="keys" style="visibility:hidden"><div><i></i>x</div></div>' : ''))); };
const REC = ' · RECOMMENDED';
const K_LISTEN = ['dismisses', 'sends', ''], K_THINK = ['dismisses', '', ''], K_REPLY = ['away', 'holds it', 'away'], K_PART = ['away', 'holds it', 'next part'], K_ASK = ['No', '', 'Yes'], K_ERR = ['closes', 'listens', 'closes'];

// ================================================================================================
// 1 · OPENING AND LISTENING
// ================================================================================================
const listen = (c, o = {}) => show(sPasta, c, { mode: 'listen', tail: false, ...o });
const grow = lvl([0, 0, 6, 10, 16, 16, 10, 6, 0, 0]);
const micBeside = rowOf([{ w: 24, h: 36, html: `<div style="height:36px;display:flex;align-items:center">${micG(24)}</div>` }, lvl(LEVEL.slice(2, 9))], 8);
const five = rowOf([lvl(LEVEL.slice(1, 9)), { w: 17, h: 36, html: `<div style="font:700 28px/36px ${FONT};letter-spacing:-0.03em;color:#000">5</div>` }], 9);
const paling = lvl(LEVEL, LEVEL.map((_, i) => (i < 2 || i > 7 ? PALE : '#000')));
const listening = {
  file: 'R8Listen', title: 'Listening', over: 'ROUND 8 · THE OVERLAY · 1 · OPENING AND LISTENING', h1: 'The microphone, the waves, the last five seconds',
  sub: 'A double press of the middle button opens the overlay and the microphone. What stands after two days of use: the dim, the shrimp\'s rise (640 ms), the level bars, no transcript, sending only on a middle press, the right button unassigned. Asked for: a microphone first that turns into the waves once you speak (built as a cut since), a visible cue before the 30-second cap cuts a sentence, and something clearer than a silent stop when nothing was heard. Above each frame: what the left, middle and right button do there.',
  body: `${h2('Opening · as built, and kept')}
${rows3([
    cell(listen(micBox()), 'The microphone', 'the shrimp is up (640 ms), the bubble holds a microphone of 30: it is open and nothing has been heard yet', '1 · OPEN, NO SPEECH YET', K_LISTEN),
    cell(listen(lvl()), 'The level', 'your voice: ten bars, redrawn about ten times a second in their box of 105 × 36. No transcript', '2 · YOU SPEAK', K_LISTEN),
    cell(listen(lvl(FLAT)), 'A pause', 'the bars fall to dots. Never the microphone again in this listen: it has heard you', '3 · A PAUSE IN THE SENTENCE', K_LISTEN),
  ])}
${rules(
    q('Touch:', 'a tap on the bubble sends (the middle button); a flick down dismisses (left). Unchanged from round 7.'),
    q('The right button stays unassigned', 'while it listens, as decided.'),
  )}
${h2('How the microphone becomes the waves · three options')}
${rows3([
    cell(listen(lvl()), 'A cut', 'the microphone is replaced by the level in one frame, at the first speech. Cheapest; it can read as a flicker', 'M1 · A CUT · AS BUILT'),
    cell(listen(grow), 'The waves grow out of it', 'the stand goes, the capsule becomes the two middle bars, the rest grow outward: three steps of 80 ms (this is the second), then the live level', `M2 · IT GROWS${REC}`),
    cell(listen(micBeside), 'The microphone stays', 'small at the left, seven bars beside it: the bubble always says "this is the microphone". Less level, and the hero is split in two', 'M3 · SIDE BY SIDE'),
  ])}
${rules(
    q('Recommended: M2.', 'It is the transition that was asked for, and it costs three redraws of one small box (105 × 36, 7 % of the screen): the level is redrawn at that rate anyway. No easing: three fixed steps, 240 ms in all. With reduced motion it is M1.'),
  )}
${h2('The last five seconds before the cap · three options')}
${rows3([
    cell(listen(col([lvl(), tbar({ frac: 0.6, minW: 105 })], 8, 'center')), 'A bar fills under the waves', 'it appears at 25 s and is full at 30 s. The same bar every bubble has that goes on by itself (R8Reply): one meaning, "this moves on when I am full"', `C1 · THE BAR${REC}`, K_LISTEN),
    cell(listen(five), 'A number counts down', '5, 4, 3, 2, 1 at 28 beside eight bars. The clearest from across the desk; one more thing to read while you are forming a sentence', 'C2 · A COUNT', K_LISTEN),
    cell(listen(paling), 'The waves run out', 'the bars go pale from the outside in, a pair a second. Nothing new on screen, but the level then means two things at once', 'C3 · THE WAVES PALE', K_LISTEN),
  ])}
${rules(
    q('Recommended: C1.', 'The bar is already the overlay\'s word for time (it is what was asked for on replies), so the cap needs no second idea. It steps ten times a second, linear, 2 units a step: one or two column strips, eight rows. At 30 s the dots show at once, as built, and what was said is sent as it is; the thinking bubble then says so (R8Errors).'),
    q('Before 25 s nothing counts.', 'Most sentences take under ten seconds; a clock from the start would hurry every one of them.'),
  )}
${h2('Nothing heard · three options')}
${rows3([
    cell(show(sPasta, null, { mode: 'listen', rise: 0.72 }), 'It sinks', 'after 8 s without speech the bubble cuts and the shrimp sinks. Calm, but it reads as a fault: nothing says why it went', 'H1 · IT JUST CLOSES · AS BUILT'),
    cell(listen(micBox(PALE)), 'The microphone goes pale first', 'for the last 2 s (from 6 s) the microphone is pale: speak now or it closes. Then it sinks, without a word', `H2 · PALE, THEN IT SINKS${REC}`, K_LISTEN),
    cell(show(sPasta, withBar(T('I didn\'t hear anything.'), { frac: 0.4 }), {}), 'It says so', 'a bubble for 2.6 s, then it sinks. Clear, but a double press by accident now ends in a sentence', 'H3 · IT SAYS SO', K_REPLY),
  ])}
${rules(
    q('Recommended: H2,', 'and one sentence where a sentence is owed: when you pressed send and no words were found, the shrimp says "I didn\'t catch that." and listens once more (an awaiting reply, R8Reply). Silence after an accidental double press stays silent: playful, not noisy.'),
    q('The numbers:', 'no speech closes after 8 s (kept); pale from 6 s; the cap at 30 s (the hub\'s), the bar from 25 s; the device ends a listen by itself at 35 s if the hub\'s stop never comes (built).'),
  )}`,
};

// ================================================================================================
// 3 · REPLIES: TIME BY LENGTH, PARTS, HOLD, AWAITING
// ================================================================================================
// The rule: a part stays 1 s plus 70 ms a character, at least 2 s.
const partMs = (n) => Math.max(2000, 1000 + 70 * n);
// Today (packages/hub/src/talk.ts): 4 s up to 60 characters; longer, pages of four lines, each
// 4 s + 1.5 s a further line, the lines estimated at 17 characters.
const todayMs = (n) => { if (n <= 60) return 4000; const lines = Math.ceil(n / 17), fullP = Math.floor((lines - 1) / 4), last = lines - fullP * 4, page = (k) => 4000 + 1500 * (k - 1); return fullP * page(4) + page(last); };
// Parts: up to three lines of 17. A part ends at the last sentence end after its first line
// when more follows and its third line would not end one, as long as the rest still fits the
// parts that are left (three at most).
const linesOf = (text, size = 17) => wrap(text, size, WIDTH, 99, 600, 0).lines;
const partsOf = (text, max = 3) => {
  const out = []; let rest = text;
  while (rest) {
    const ls = linesOf(rest);
    if (ls.length <= 3) { out.push(ls); break; }
    const three = ls.slice(0, 3).join(' '), re = /[.?!](?= )/g; let cut = -1, m;
    while ((m = re.exec(`${three} `))) if (m.index + 1 > ls[0].length) cut = m.index + 1;
    let head = cut > 0 ? three.slice(0, cut) : three;
    if (linesOf(rest.slice(head.length).trim()).length > 3 * (max - out.length - 1)) head = three;
    out.push(linesOf(head)); rest = rest.slice(head.length).trim();
  }
  return out;
};
const LONG = 'Three new mails. The school wrote about Friday\'s trip. One is an invoice from the dentist. Sam asks if dinner is still on tonight.';
const PARTS = partsOf(LONG);
const PW = Math.max(...PARTS.flat().map((l) => measure(l, 17, 600)));
const part = (i, frac, style = 'segs', right) => {
  const text = { ...L(PARTS[i], 3), w: PW };
  const bar = style === 'count' ? { frac, right: count(`${i + 1}/${PARTS.length}`) } : style === 'both' ? { segs: PARTS.length, cur: i, frac, right: count(`${i + 1}/${PARTS.length}`) } : { segs: PARTS.length, cur: i, frac, right };
  return withBar(text, bar);
};
const partChars = PARTS.map((p) => p.join(' ').length);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const SAMPLES = [
  ['"Clearing it."', 12, 1],
  ['"Timer läuft bis 18:52."', 22, 1],
  ['two lines of 17', 35, 1],
  ['three lines of 17, a full bubble', 55, 1],
  ['four lines of 15, the aim\'s upper end', 80, 1],
  ['the longest reply', 140, 3],
];
const newMs = (n, p) => (p === 1 ? partMs(n) : sum(Array.from({ length: p }, () => partMs(n / p))));
const tbRow = ([label, n, p]) => `<tr><td><b>${label}</b></td><td>${n}</td><td>${p}</td><td><i class="tb" style="width:${Math.round(todayMs(n) / 1000 * 8)}px;background:#b9b9b6"></i>${secs(todayMs(n))}</td><td><i class="tb" style="width:${Math.round(newMs(n, p) / 1000 * 8)}px;background:#111"></i><b>${secs(newMs(n, p))}</b></td></tr>`;
const L15 = linesOf(LONG, 15), F15 = L(L15.slice(0, 4), 4, 15), PAGES15 = Math.ceil(L15.length / 4);
const AWAIT = 'Which city are you in?';
// ================================================================================================
// 2 · THINKING, THE REPLY, THE SCREEN BEHIND (after the reply helpers: it shows a part)
// ================================================================================================
const SAID = 'Rain all day in Lisbon. Take an umbrella.';
const behind = {
  file: 'R8Behind', title: 'Behind the bubble', over: 'ROUND 8 · THE OVERLAY · 2 · THINKING, THE REPLY, THE SCREEN BEHIND', h1: 'What the answer made, behind the bubble',
  sub: 'The screen behind the overlay now changes while the bubble is up (a cut, in the dimmed palette: built after the first spoken playtest, so that what an answer makes is confirmed at once). Two questions are left. The bubble and the shrimp cover the lower two thirds of the screen, which is where a new widget usually lands: how much of it shows? And when the bubble closes, what leads the eye to it? The example: an agent is at work full screen; you ask for the weather; the assistant puts up a weather widget and says two short lines.',
  body: `${h2('Thinking, and the reply arriving')}
${rows3([
    cell(show(sApi, dotsBox(1), { tail: false }), 'Thinking', 'three dots, one lifting every 300 ms. The scene is as it was', '1 · SENT', K_THINK),
    cell(show(sApi, reply(SAID, 0.1)), 'The reply', 'the dots are replaced by the text in one frame; the tail appears, the bar starts. The bubble never animates its size', '2 · THE REPLY ARRIVES', K_REPLY),
    cell(show(sSplit, reply(SAID, 0.35)), 'The widget arrives behind it', 'a cut in the dimmed palette, as built: the OS puts the weather under the agent, and the bubble and the shrimp cover nearly all of it', '3 · THE SCENE CHANGES · AS BUILT', K_REPLY),
  ])}
${h2('What shows behind the bubble · three options')}
${rows3([
    cell(show(sSplit, reply(SAID, 0.35)), 'Where the OS puts it', 'the scene as it will be afterwards. Honest, and mostly hidden: the new pane is the lower half, behind the bubble', 'A1 · IN ITS PLACE · AS BUILT'),
    cell(show(sTop, reply(SAID, 0.35)), 'What was made rides on top', 'while the overlay is up, the widget this exchange made (or changed) is the first pane, a quarter high: its icon, its name and its value in one row, above the bubble whatever the bubble holds', `A2 · ON TOP, AS A QUARTER${REC}`),
    cell(show(sWeather, reply(SAID, 0.35)), 'It takes the whole screen', 'full screen behind the bubble. With a bubble of one line the value shows; with three, a full-screen widget is centred exactly where the bubble is, and only a sliver of its byline is left', 'A3 · FULL SCREEN BEHIND'),
  ])}
${rules(
    q('Recommended: A2.', 'The room that is always free is the top 60 units, and a quarter pane is the form the language already has for exactly that room: one row, the icon, the name, the value at 24 (or a headline at 17). Nothing is designed for it; the widget\'s own collapse does it. It is one more cut under the overlay, nothing moves. The hub names the widgets an exchange made or changed; with several, the last one rides on top.'),
  )}
${h2('How much shows above the bubble (A2)')}
${rows3([
    cell(R7.ann(show(sTop, reply('Here you go.', 0.4)), `${zone(0, 0, 240, 59, 'the pane: 59', 76)}`), 'One line', 'the bubble\'s top edge is at 113: the pane is clear by 54', 'A BUBBLE OF ONE LINE'),
    cell(R7.ann(show(sTop, reply(SAID, 0.4)), `${zone(0, 0, 240, 59)}`), 'Three lines', 'the top edge is at 71: clear by 12. This is the tallest bubble at 17', 'THREE LINES OF 17'),
    cell(R7.ann(show(sTop, part(0, 0.4)), `${zone(0, 0, 240, 59)}`), 'A reply in parts', 'the same height as three lines, in every part (R8Reply): the pane never disappears while you read', 'A PART'),
  ])}
${rules(
    q('The reply that comes with a widget is still short:', 'the widget carries the facts, so the words add what it does not show ("Take an umbrella") or are left out (R8Done). This goes into the reply tool\'s description; the hub does not judge the words.'),
    q('Four lines of 15', 'reach up to 58 and touch the pane\'s last unit: one more reason for parts at 17 (R8Reply).'),
  )}
${h2('When the bubble closes: what leads the eye · three options')}
${rows3([
    cell(show(sSplit, null, { rise: 0.72 }), 'Nothing', 'the bubble cuts, the shrimp sinks over the dimmed scene, then everything returns to full colours at once. Where the new thing is, you find yourself', 'B1 · ALL AT ONCE · AS BUILT'),
    cell(show(sTopLit, null, { rise: 0.72, dim: false }), 'It lights first', 'the moment the bubble goes, the pane on top stands in full colours while the rest is still dimmed and the shrimp sinks; then the rest lights, and it moves to its place', `B2 · LIT FIRST, THEN ITS PLACE${REC}`),
    cell(sPeek, 'The arrival is replayed', 'the old scene returns, then the new widget arrives as it would have without the overlay: a strip rises from the bottom edge. The motion is right, but behind the bubble nothing confirmed anything', 'B3 · ARRIVE AFTERWARDS'),
  ])}
${h2('The recommended sequence (A2 with B2)')}
${rows3([
    cell(show(sTopLit, null, { rise: 0.72, dim: false }), 'The bubble goes, the pane lights', 'one redraw of the top 59 units in full colours, then only the shrimp\'s box per frame while it sinks (640 ms). For those 640 ms the new widget is the one bright thing on the screen', '1 · AT 0 MS'),
    cell(sTop, 'The rest lights, and it holds', 'the shrimp is gone; one redraw of the rest in full colours. The pane stays on top until 1.2 s after the bubble went', '2 · FROM 640 TO 1,200 MS'),
    cell(sSplit, 'It takes its place', 'the ordinary move to the OS\'s scene (960 ms, its easing): the pane travels to where it lives and takes its size there, and the eye goes with it', '3 · THEN THE MOVE'),
  ])}
${rules(
    q('What it costs:', 'under the overlay only cuts, in the dimmed palette. At the close two partial redraws (the top pane, then the rest), the shrimp\'s box for 640 ms, then one move the OS already plays (a pane changing its place and size), with nothing else on screen. No frame draws the dim and a move together, which is what the C6 cannot afford.'),
    q('Alone on the screen,', 'the made widget is still the quarter on top while the bubble is up, over black; afterwards it grows to full screen (the move a pane makes when it is focused).'),
    q('When it does not apply:', 'an exchange that made nothing closes as today. A widget that was removed is simply gone from the scene behind. An unanswered ask keeps its rank: it is where it was when the overlay goes.'),
    q('Buttons and touch', 'are the reply\'s (R8Reply); nothing reaches the scene while the overlay is up, and the 1.2 s hold ends on any press (the press then acts on the scene as always).'),
  )}`,
};


const replies = {
  file: 'R8Reply', title: 'Replies', over: 'ROUND 8 · THE OVERLAY · 3 · REPLIES', h1: 'How long a bubble stays, and a reply in parts',
  sub: 'Readable as it is, but a bubble stays longer than its words need, and a longer reply in several pages was awkward to follow (today a long text turns its pages by itself at an unknown moment, in the smallest type, and starts again). Asked for: time on screen tied to length, which part this is (for example 1/3), a calm bar that fills until the bubble closes or moves on, and a press and hold on the glass that pauses it. A reply is still at most 140 characters, aimed under 80.',
  body: `${h2('Time on screen follows the length')}
${rows3([
    cell(show(sPasta, reply('Clearing it.', 0.5)), '2.0 s', '12 characters: the floor. It stayed 4 s', 'A SHORT ONE', K_REPLY),
    cell(show(sPasta, reply('Timer läuft bis 18:52.', 0.5)), '2.5 s', '22 characters, one line. German or English, the rule counts characters', 'ONE LINE', K_REPLY),
    cell(show(sPasta, reply('Trash goes out at 7. I set a reminder for a quarter to.', 0.5)), '4.9 s', '55 characters, three lines of 17: a full bubble', 'A FULL BUBBLE', K_REPLY),
  ])}
<table class="t tt" style="width:100%"><tr><th>A reply</th><th style="width:76px">Characters</th><th style="width:44px">Parts</th><th style="width:236px">Today</th><th style="width:170px">Proposed</th></tr>
${SAMPLES.map(tbRow).join('\n')}</table>
${rules(
    q('The rule: a bubble stays 1 s plus 70 ms for every character, and never under 2 s.', 'One second to find the words, then about fourteen characters a second, an unhurried reading pace at arm\'s length. In parts, every part gets its own second. The numbers are a first setting for the desk (<code>tune</code>), and a reading pace (slower, faster) is a setting for the phone later.'),
    q('The bar says it:', 'every bubble that goes on by itself carries a bar that fills, left to right, linear, in steps of 100 ms, 4 units high in the bubble\'s white track. A bubble without a bar waits for you (an approval). When the bar is full the bubble closes, turns to the next part, or the microphone opens.'),
    q('The device runs this clock, not the hub:', 'it knows its parts and it is the one that pauses. It tells the hub when the reply has been shown; the hub then closes the exchange or opens the listen, and keeps a generous time-out of its own.'),
  )}
${h2('Which part this is · three options')}
${rows3([
    cell(show(sPasta, part(1, 0.5, 'count')), 'A count and one bar', '"2/3" at 14 beside a bar that fills once per part. What was asked for, literally; two things to read', 'P1 · 2/3 AND A BAR', K_PART),
    cell(show(sPasta, part(1, 0.5)), 'The bar is the count', 'one segment per part (the catalog\'s steps): the first is full, the second fills, the third waits. Which part and how long, in one element and no type', `P2 · SEGMENTS${REC}`, K_PART),
    cell(show(sPasta, part(1, 0.5, 'both')), 'Both', 'segments and the number. Nothing is left to learn; the bubble\'s last row is its busiest', 'P3 · SEGMENTS AND 2/3', K_PART),
  ])}
${rules(
    q('Recommended: P2.', 'A reply has at most three parts, and three segments are counted at a glance, which a 14-unit "2/3" at arm\'s length is not. The bar sits in the same place in every part, because the bubble keeps the size of its largest part and its bottom edge never moves. If the number is missed on the desk, P3 adds it without changing anything else.'),
  )}
${h2(`One reply of ${LONG.length} characters, in parts (P2)`)}
${rows3(PARTS.map((p, i) => cell(show(sPasta, part(i, [0.7, 0.4, 0.55][i] ?? 0.5)), `Part ${i + 1} of ${PARTS.length}`, `${partChars[i]} characters, ${secs(partMs(partChars[i]))}. ${['The text of a part is cut in at once; nothing slides', 'A part ends where a sentence ends, when the rest still fits the parts that are left', 'After the last part the reply ends as any reply: the bubble goes, the shrimp sinks'][i] ?? ''}`, `${i + 1} · ${secs(partMs(partChars[i])).toUpperCase()}`, ['away', 'holds it', i === PARTS.length - 1 ? 'away' : 'next part'])))}
${rules(
    q('Parts do not start again.', `Today's pages loop until the hub closes the bubble. Here every part shows once: ${secs(sum(partChars.map(partMs)))} for this reply, where today's pages take ${secs(todayMs(LONG.length))}.`),
  )}
${h2('The type in parts · two options')}
${rows3([
    cell(show(sPasta, withBar(F15, { segs: PAGES15, cur: 0, frac: 0.5 })), 'Fewer parts, smaller type', `four lines of 15, the floor: this reply in ${PAGES15} parts, cut wherever the fourth line ends. The bubble is 110 high and reaches up to the middle of the screen`, 'F1 · FOUR LINES OF 15 · AS BUILT', K_PART),
    cell(show(sPasta, part(0, 0.5)), 'More parts, the size that reads', `three lines of 17: the same reply in ${PARTS.length} parts. The bubble stays 97 high, so more of the screen behind it shows`, `F2 · THREE LINES OF 17${REC}`, K_PART),
    cell(show(sPasta, withBar(fit('Lisbon tomorrow: 17 degrees, light rain until the evening, then clearing up.'), { frac: 0.5 })), 'One bubble at 15 stays', 'a reply that fits four lines of 15 (about 85 characters, the aim) is still one bubble: no part is made to save a line', 'NOT IN PARTS'),
  ])}
${rules(
    q('Recommended: F2,', 'for text that does not fit one bubble. 17 is the size the bubble was approved at; with the segments, a third part costs a second and is no longer a surprise. One bubble is: three lines of 17, else four lines of 15, else parts of three lines of 17 (at most three).'),
  )}
${h2('Hold to pause')}
${rows3([
    cell(R7.ann(show(sPasta, part(1, 0.5, 'segs', PAUSE)), `${finger(198, 192)}`), 'A finger on the glass holds it', 'from touch-down the bar stands still and a pause mark shows at its end. Let go and it runs on, with at least 1 s left', 'TOUCH · PRESS AND HOLD', ['away', 'goes on', 'next part']),
    cell(show(sPasta, part(1, 0.5, 'segs', PAUSE)), 'The middle button holds it too', 'a short press: held, the same picture. Again: it runs on. So nothing here needs the touch panel', 'BUTTONS · MIDDLE', ['away', 'goes on', 'next part']),
    cell(R7.ann(show(sPasta, part(0, 0.6)), `${finger(198, 192)}${chip(160, 52, 'tap: next part')}`), 'A tap moves on', 'a touch shorter than 0.5 s is a tap: the next part, and on the last part the reply goes away (as a tap sends away a reply today)', 'TOUCH · A TAP', K_PART),
  ])}
<table class="t" style="width:100%"><tr><th>While the overlay shows</th><th>Left</th><th>Middle</th><th>Right</th><th>Touch</th></tr>
<tr><td><b>a reply that ends</b>, one bubble or the last part</td><td>away</td><td class="yes">holds it; again: goes on</td><td>away</td><td>tap: away · hold: holds it · flick down: away</td></tr>
<tr><td><b>a part with more to come</b></td><td>away (all of it)</td><td class="yes">holds it; again: goes on</td><td class="yes">the next part</td><td>tap: the next part · hold: holds it · flick down: away</td></tr>
<tr><td><b>a reply that awaits</b></td><td>dismisses</td><td>listens now</td><td>—</td><td>hold: holds it · flick down: dismisses · tap: nothing (the microphone opens from a button)</td></tr></table>
${rules(
    q('New here:', 'the right button turns a part (right means next everywhere), and the middle button holds a reply instead of sending it away. Left stays the way out of every overlay state. Until now any of the three sent a reply away.'),
    q('A hold on the glass is an exception to round 7,', 'where touch has no hold and a contact that rests is a grip. While a bubble with a bar shows, a contact holds the bar from touch-down; under 0.5 s it was a tap, over it a hold. A grip therefore only pauses a bubble, which is what you want when you pick the device up to read it. Two contacts stay ignored.'),
    q('A held bubble is not held forever:', 'after 30 s it runs on by itself, so nothing rests on the glass and keeps a white bubble lit.'),
    q('No way back a part on the buttons.', 'Left is the way out and stays it. With a hold, a part is not missed; the whole text is on the phone (the round\'s document).'),
  )}
${h2('A reply that awaits yours · three options')}
${rows3([
    cell(show(sPasta, fit(AWAIT)), 'The question, then the microphone', 'the words stay for their time, then the bubble turns to the microphone. Nothing says that it will, or when', 'W1 · NO CUE · AS BUILT', ['dismisses', 'listens', '']),
    cell(show(sPasta, withBar(fit(AWAIT), { frac: 0.6, right: MIC14 })), 'The bar runs into a microphone', 'the same bar, with a small microphone at its end: when it is full, the microphone opens. Read once, known for good', `W2 · THE BAR ENDS IN A MICROPHONE${REC}`, ['dismisses', 'listens', '']),
    cell(show(sPasta, col([fit(AWAIT), lvl()], 8, 'center'), { mode: 'listen' }), 'The question stays while you answer', 'the level opens under the words. Good for "which city?"; the bubble grows by 44 and the shrimp speaks and listens at once', 'W3 · THE QUESTION STAYS', ['dismisses', 'sends', '']),
  ])}
${rows3([
    cell(show(sPasta, withBar(fit(AWAIT), { frac: 1, right: MIC14 })), 'The bar is full', `after ${secs(partMs(AWAIT.length))} (the same rule), or at once on a middle press`, 'W2 · THEN', ['dismisses', 'listens', '']),
    cell(listen(micBox()), 'The microphone', 'the tail goes, the shrimp\'s eye widens, the bubble holds the microphone: as after a double press, with the same 8 s', 'W2 · IT LISTENS', K_LISTEN),
    cell(listen(lvl()), 'You answer', 'the waves grow out of the microphone (R8Listen). Middle sends', 'W2 · YOUR TURN', K_LISTEN),
  ])}
${rules(
    q('Recommended: W2.', 'It keeps one bubble whose content changes and adds the one thing that was missing, the announcement. W3 is the better picture for a question you have to remember, and worth trying if questions are forgotten by the time the microphone shows; it needs a decision because the shrimp then speaks and listens in one bubble.'),
    q('An awaiting reply is one bubble.', 'A question in parts would open the microphone under a text you have only a third of. The reply tool refuses an awaiting text over 85 characters.'),
  )}`,
};

// ================================================================================================
// 4 · APPROVALS
// ================================================================================================
const ask = (c, top = pills()) => show(sPasta, c, { top });
const Q_MAIL = 'Send mail to robin@example.com?', Q_DEL = 'Delete an event from Calendar?';
const SERVER = 'Allow the assistant to send this email on your behalf to 1 recipient? This action cannot be undone.';
const quote = (text, lines = 2) => T(`“${text}”`, 17, { lines });
const detail = (rowsD) => col(rowsD.map(([k, v]) => rowOf([{ ...T(k, 15, { color: DIMW, lines: 1 }) }, T(v, 15, { lines: 1, width: WIDTH - 8 - measure(k, 15, 600) })], 8, 'flex-start')), 3);
const approvals = {
  file: 'R8Approve', title: 'Approvals', over: 'ROUND 8 · THE OVERLAY · 4 · APPROVALS', h1: 'One short question, and what the Yes rests on',
  sub: 'An approval is the shrimp\'s question in the bubble, with No under the left button and Yes under the right (decided, and kept). Two things were rough: a server\'s own long question was unreadable in the bubble, and saying Yes to every small step of one request wore thin. The hub writes the question itself now, short and in plain words; a server\'s words are quoted and shortened. This board gives that a form, a place for the detail, and ideas (only ideas) for a row of small approvals.',
  body: `${h2('The hub\'s question')}
${rows3([
    cell(ask(fit(Q_MAIL)), 'A short question', 'the hub\'s own words, at most 60 characters: 17 on up to three lines, else 15 on four. No bar: an approval waits for you', '1 · THE QUESTION', K_ASK),
    cell(ask(col([fit(Q_DEL), dimLine('“Dentist” · Fri 15:00')], 5)), 'With a detail line', 'what the Yes rests on, one line at 15 in the dim colour, cut at the end: here the event that would go', '2 · A QUESTION AND ITS DETAIL', K_ASK),
    cell(show(sPasta, dotsBox(0), { tail: false, top: answered }), 'Answered', 'the chosen pill fills with a check, the other goes dim, for 400 ms; the bubble is already the thinking dots. No press answers during those 400 ms', '3 · GOT IT', K_THINK),
  ])}
${rules(
    q('Touch:', 'a tap on a pill answers (each from its half of the top band, 120 × 46: round 7). A flick down does nothing here: left is "No", and a flick never answers.'),
    q('The detail line is data,', 'so it is always quoted or labelled, never part of the hub\'s sentence, and always in the dim colour: you can tell the hub\'s question from what a server or a mail put into it without reading either.'),
  )}
${h2('A server\'s own question · three options')}
${rows3([
    cell(ask(fit(`Gmail asks: ${SERVER}`)), 'One run of text', 'the frame and the server\'s words in one style. At 15 on four lines it is cut after 90 characters; uncut it would turn pages under the pills', 'S1 · ONE TEXT · AS BUILT', K_ASK),
    cell(ask(col([dimLine('Gmail asks'), quote(SERVER)], 4), `${pills()}${MORE}`), 'Who asks, then the quote', 'the hub\'s frame in the dim colour, the server\'s words in quotation marks at 17, cut after two lines. The rest is one press away', `S2 · A FRAME AND A QUOTE${REC}`, ['No', 'more', 'Yes']),
    cell(ask(fit('Gmail asks: go ahead?'), `${pills()}${MORE}`), 'Only the hub\'s words', 'the server\'s text never shows unless you ask for it. The calmest bubble; you say Yes to "go ahead?" without having seen what', 'S3 · THE HUB\'S WORDS ONLY', ['No', 'more', 'Yes']),
  ])}
${rules(
    q('Recommended: S2.', 'The words a Yes rests on belong on the screen that asks for it, and two quoted lines (about 35 characters) are what the bubble can hold at the size that reads. The quotation marks and the dim frame keep the security rule visible: the hub\'s words are the hub\'s, the rest is quoted.'),
  )}
${h2('The detail: one press on the middle button, or a tap on the bubble')}
${rows3([
    cell(ask(col([fit(Q_MAIL), dimLine('“Friday” · 1 attachment')], 5), `${pills()}${MORE}`), 'More is there', 'a third, quiet pill under the middle button, only when the hub has more than the bubble shows', '1 · THE QUESTION', ['No', 'more', 'Yes']),
    cell(ask(detail([['To', 'robin@example.com'], ['Subject', '“Friday”'], ['Body', '“Hi Robin, are we still on…”'], ['File', 'trip-plan.pdf']]), `${pills()}${BACK}`), 'The detail', 'the hub\'s labelled lines, up to four at 15, each cut at the end; the pills stay, so Yes and No answer from here too. Middle again: back to the question', '2 · MIDDLE, OR A TAP ON THE BUBBLE', ['No', 'back', 'Yes']),
    cell(ask(detail([['Command', ''], ['', 'date -Iseconds; date'], ['', '… -d \'+15 min\'']]), `${pills()}${BACK}`), 'A command shows both ends', 'its start and its end, so nothing hides behind the cut (the hub\'s rule). Anything longer than four lines is on the phone', '2 · THE DETAIL OF "RUN A COMMAND?"', ['No', 'back', 'Yes']),
  ])}
${rules(
    q('Why the middle button and not a long press:', 'in the overlay a hold means nothing, and the middle button is the one press an approval has free. A long press would be the first hold in the overlay and sits badly beside "a short press answers". On the glass, a tap on the bubble does the same; the pills keep their own hit areas.'),
    q('What the detail is not:', 'a place to read a mail. Four lines; beyond that the phone has the same question with every line (the round\'s document).'),
  )}
${h2('A row of small approvals in one turn · ideas only, each needs a decision')}
${rows3([
    cell(ask(col([dimLine('1 of 3'), fit('Read your calendar?')], 4)), 'Say how many', 'when the hub holds several approvals of one turn, a dim count leads the question. Three known presses annoy less than an unknown number', 'I1 · A COUNT · WEAKENS NOTHING', K_ASK),
    cell(ask(col([dimLine('2 of 3'), fit('Read your mail?')], 4)), 'Stay up between them', 'after "got it" the next question is cut into the same bubble: the shrimp does not sink and rise, the pills do not move. Press, press, press; each still its own Yes, and each pill dead for 400 ms after a new question', 'I2 · ONE RHYTHM · WEAKENS NOTHING', K_ASK),
    cell(ask(fit('Always read the clock without asking?')), 'Offer the standing rule', 'after the second Yes to the same read-only tool in a day, the hub asks the question it already has for loosening a setting. A No is remembered for a week', 'I3 · ASK ONCE MORE, THEN NEVER · AN EXPLICIT YES', K_ASK),
  ])}
${rows3([
    cell(ask(col([dimLine('3 small things'), fit('Read the clock, your calendar and your mail?')], 4), `${D.pill('l', 'No', false)}${pillAt(180, 72, 'Yes, all', `border:2px solid ${W};background:${W};color:#000`)}`), 'One question for the reads', 'tools marked as only reading are asked in one bubble. This weakens: one Yes covers three things, and the list is the only check', 'I4 · ONE YES FOR SEVERAL · WEAKENS', ['No', '', 'Yes, all']),
    cell(ask(col([fit('Add to calendar: Dentist, Fri 15:00?'), dimLine('then 2 more like it')], 5), `${D.pill('l', 'No', false)}${pillAt(180, 56, 'Yes', `border:2px solid ${W};background:${W};color:#000`)}`), 'Yes for this exchange', 'holding Yes for 0.8 s answers this one and the same tool until the shrimp sinks. This weakens too, for minutes and one tool, and it is the overlay\'s first hold', 'I5 · HOLD: YES TO THE REST · WEAKENS', ['No', '', 'Yes · hold: all']),
    cell(show(sTeaTop, nod, { tail: false }), 'Do not ask at all', 'the date approval existed only because the brain asked a shell for the time. The hub can hand it the time, and a timer "in 15 minutes" needs no command: the best approval is the one nobody has to give', 'I6 · FEWER ASKS AT THE SOURCE · NO SCREEN', K_THINK),
  ])}
${rules(
    q('Recommended order:', 'I6 first (it is a hub change, not a design), then I1 and I2 together (they change how it feels and weaken nothing), then I3 for tools that only read. I4 and I5 trade safety for comfort and are not recommended.'),
    q('Nothing here answers for you.', 'No idea adds a default, a time-out that means Yes, or a Yes that carries over to a tool that changes things. No answer stays a No.'),
  )}`,
};

// ================================================================================================
// 5 · ERRORS
// ================================================================================================
const LOST = 'I lost the connection. One moment.';
const errors = {
  file: 'R8Errors', title: 'Errors', over: 'ROUND 8 · THE OVERLAY · 5 · ERRORS IN PLAIN WORDS', h1: 'When it does not work, it says so',
  sub: 'On the desk, voice mode simply stopped when the link dropped under a listen, and a sentence cut at the 30-second cap was sent without a word. An error is a short bubble the shrimp speaks: what happened, and what to do, in one short sentence or two. Four are drawn: the link dropped, voice is not available, the brain did not answer, the sentence was cut at the cap.',
  body: `${h2('What an error looks like · three options')}
${rows3([
    cell(show(sPasta, withBar(fit('I lost the connection. Try again.'), { frac: 0.4 })), 'A bubble like any other', 'the words carry it alone. From across the desk it is one more reply', 'E1 · PLAIN · AS BUILT', K_ERR),
    cell(show(sPasta, err('I lost the connection. Try again.', 0.4)), 'The warning mark leads it', 'the system\'s warning badge, 20, where an icon leads a pane: "this is not an answer" is said before a word is read. No red, no orange', `E2 · THE MARK${REC}`, K_ERR),
    cell(show(sPasta, withBar(fit('I lost the connection. Try again.'), { frac: 0.4 }), { shrimp: oops() }), 'The shrimp says oops', 'its eye is the cross of the kit\'s failed shrimp. Playful, and too small to be seen at arm\'s length: the eye is 9 units', 'E3 · THE OOPS EYE', K_ERR),
  ])}
${rules(
    q('Recommended: E2.', '"A mark says what happened" is the language\'s rule for a failed widget, and the warning badge already exists at every size. The oops eye can come with it later; alone it does not carry.'),
    q('Buttons, on every error:', 'left and right close it, the middle button listens again at once (it is the talk button, and nearly every error ends in "try again"). A tap closes; a flick down closes. Its time is the reply rule with a floor of 3 s, and it has the bar: it goes by itself.'),
  )}
${h2('The link dropped while it listened or thought')}
${rows3([
    cell(show(sPasta, err(LOST)), 'It says so and waits', 'the device\'s own bubble (the hub is not there to say anything). No bar: it waits for the link, for up to 10 s', '1 · THE LINK DROPS', ['closes', '', 'closes']),
    cell(show(sPasta, withBar(fit('I\'m back. Say it again?'), { frac: 0.5, right: MIC14 })), 'The link is back', 'within the 10 s: an awaiting bubble, then the microphone opens by itself. What you said is gone and it says so by asking again', '2A · BACK IN TIME', ['dismisses', 'listens', '']),
    cell(show(sPasta, err('Still no connection. Try again later.', 0.4)), 'It is not', 'after 10 s: this bubble for 3.6 s, then the shrimp sinks. The "Reconnecting" strip of the splash round takes over on the scene', '2B · STILL DOWN', ['closes', '', 'closes']),
  ])}
${rules(
    q('Two steps instead of one:', 'today one bubble says "I lost the connection. Try again." and closes after 5 s, whether or not trying again can work. A short drop is the common case on the desk: waiting ten seconds turns most of them into "say it again" with the microphone already open.'),
  )}
${h2('Voice is not available · the brain did not answer')}
${rows3([
    cell(show(sPasta, err('Voice isn\'t set up yet.', 0.4, [dimLine('openshrimp voice setup', WIDTH)])), 'Voice is not set up', 'what is missing and, in the dim line, where to fix it: the command today, "In the app: Voice" once the app has it. The middle button does not listen here: it cannot', 'VOICE · NOT SET UP', ['closes', '', 'closes']),
    cell(show(sPasta, err('I couldn\'t hear you just now. Try again?', 0.4)), 'Voice failed this once', 'the speech model did not load or gave up. Nothing was sent', 'VOICE · FAILED THIS TIME', K_ERR),
    cell(show(sPasta, err('My brain didn\'t answer. Try again?', 0.4)), 'The brain did not answer', 'the assistant\'s agent failed, timed out or was never there ("I have no brain set up yet." is its sibling). The sentence was heard and is not repeated back', 'THE BRAIN', K_ERR),
  ])}
${h2('The sentence was cut at the cap')}
${rows3([
    cell(listen(col([lvl(), tbar({ frac: 1, minW: 105 })], 8, 'center')), 'The bar is full', 'the five seconds of R8Listen have run out: the microphone closes', '1 · AT 30 S', K_LISTEN),
    cell(show(sPasta, col([dotsBox(1), dimLine('Stopped at 30 s')], 7, 'center'), { tail: false }), 'Sent as it is, and it says so', 'the thinking dots, at once, with one dim line under them for as long as it thinks: you know why it stopped listening and that the 30 s were sent', '2 · IT THINKS', K_THINK),
    cell(show(sPasta, withBar(fit('Got the first part. What comes after “and then”?'), { frac: 0.5, right: MIC14 })), 'The assistant knows too', 'the hub marks the sentence as cut, so the brain can ask for the rest instead of guessing', '3 · THE REPLY', ['dismisses', 'listens', '']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:210px">What happened</th><th>The bubble says</th><th style="width:150px">Then</th><th style="width:90px">Who says it</th></tr>
<tr><td><b>the link dropped, listening or thinking</b></td><td>I lost the connection. One moment.</td><td>waits up to 10 s</td><td>the device</td></tr>
<tr><td><b>the link is back in time</b></td><td>I'm back. Say it again?</td><td>listens</td><td>the device</td></tr>
<tr><td><b>the link stays down</b></td><td>Still no connection. Try again later.</td><td>closes</td><td>the device</td></tr>
<tr><td><b>voice is not set up</b></td><td>Voice isn't set up yet. <span style="color:#8a8a8a">· openshrimp voice setup</span></td><td>closes</td><td>the hub</td></tr>
<tr><td><b>voice failed this once</b></td><td>I couldn't hear you just now. Try again?</td><td>closes; middle listens</td><td>the hub</td></tr>
<tr><td><b>sent, but no words in it</b></td><td>I didn't catch that.</td><td>listens once more</td><td>the hub</td></tr>
<tr><td><b>the brain failed or timed out</b></td><td>My brain didn't answer. Try again?</td><td>closes; middle listens</td><td>the hub</td></tr>
<tr><td><b>no brain is set up</b></td><td>I have no brain set up yet.</td><td>closes</td><td>the hub (as today)</td></tr>
<tr><td><b>the cap cut the sentence</b></td><td>(the dots) Stopped at 30 s</td><td>thinks on</td><td>the device</td></tr>
<tr><td><b>this link may not talk</b></td><td>I can't talk over this link yet.</td><td>closes</td><td>the hub (as today)</td></tr>
<tr><td><b>the exchange is on another shrimp</b></td><td>I'm talking on your other shrimp.</td><td>closes</td><td>the hub (as today)</td></tr></table>
${rules(
    q('The words:', 'first person, what happened, then what to do; no codes, no "error", never more than three lines of 17 beside the mark (about 45 characters). Hub-written bubbles are English for now, as the approval questions are.'),
    q('Nothing fails silently any more:', 'every way a listen can end without an answer has a line in this table, except the one that should stay silent, eight seconds of nothing after a double press (R8Listen).'),
  )}`,
};

// ================================================================================================
// 6 · A REPLY WITH NO TEXT
// ================================================================================================
const named = rowOf([{ w: 26, h: 24, html: `<div style="width:26px;height:24px;display:flex;align-items:center">${iconB('timer', 22, 'note', 'check')}</div>` }, T('Tea', 17)], 9);
const done = {
  file: 'R8Done', title: 'An answer without words', over: 'ROUND 8 · THE OVERLAY · 6 · A REPLY WITH NO TEXT', h1: 'When the widget is the answer',
  sub: '"Put a five minute timer on the screen." The timer appears; a bubble that says "Five minute timer\'s on the screen" repeats what was asked and covers what was made. Replies that only repeat should be shorter, or absent when the result is visible. So the assistant may answer with no text at all. What does the overlay do then? The scene behind already shows the timer: on top, as a quarter pane, dimmed (R8Behind).',
  body: `${h2('Three options')}
${rows3([
    cell(show(sTeaTop, nod, { tail: false }), 'A nod', 'the thinking dots become a check, in the same small bubble, for 1.2 s. No tail: nothing is said. Then the shrimp sinks and the timer lights', `N1 · A CHECK${REC}`, ['away', '', 'away']),
    cell(show(sTeaTopLit, null, { rise: 0.72, dim: false }), 'It just goes', 'the dots cut, the shrimp sinks, the timer lights. The fastest, and exactly what a dropped link looked like: nothing says "done" apart from the widget', 'N2 · IT SINKS', ['', '', '']),
    cell(show(sTeaTop, named), 'It names what it made', 'the widget\'s icon with the check badge and its name, for 2 s: the byline as a bubble. It says which one, twice: the pane on top already does', 'N3 · THE WIDGET\'S NAME', K_REPLY),
  ])}
${rules(
    q('Recommended: N1.', 'A check in the dots\' place is the smallest thing that still says "that worked", and it covers nothing of what was made: the bubble is 78 × 46 and its top edge is at 122, the pane ends at 59, so the cut from dots to check redraws one small box. The check is the mark the language already uses for done; "Done" as a word is what a widget may not write either.'),
    q('N3 where the result is not on screen:', 'an app that started without a widget, a reminder set for tomorrow, a seventh widget waiting off screen. There the name is the confirmation: the icon of what it was, the check badge, its name.'),
  )}
${h2('The recommended sequence')}
${rows3([
    cell(show(sApi, dotsBox(2), { tail: false }), 'Thinking', 'the agent\'s pane is still what is behind', '1 · THINKING', K_THINK),
    cell(show(sTeaTop, nod, { tail: false }), 'The timer and the nod', 'the timer is cut in on top, a quarter high and dimmed; the dots become the check. 1.2 s', '2 · MADE', ['away', '', 'away']),
    cell(show(sTeaTopLit, null, { rise: 0.72, dim: false }), 'The bubble goes, the timer lights', 'its pane in full colours at once, the rest still dimmed; the shrimp sinks in 640 ms', '3 · AT 1,200 MS', ['', '', '']),
  ])}
${rows3([
    cell(sTeaTop, 'The rest lights, and it holds', 'on top for a beat, counting, until 1.2 s after the nod went', '4 · UNTIL 2,400 MS'),
    cell(sSplitTea, 'It takes its place', 'the ordinary move to where the OS puts it, under the agent (960 ms)', '5 · THE MOVE'),
    cell(show(sEmpty, nod, { tail: false }), '"Clear the screen"', 'the same nod when the result is that something is gone: behind it the widgets have left, and the empty state\'s shrimp shows', 'THE RESULT IS AN EMPTY SCREEN', ['away', '', 'away']),
  ])}
${rules(
    q('When there are words after all:', 'a reply that comes with a widget is short and adds something (R8Behind). The reply tool\'s description says: "if what you did shows on the screen, reply with no text". Whether the model follows is prompt work; the overlay is ready for both.'),
    q('From double press to the lit widget:', 'the nod adds 1.2 s to a turn that took the assistant 3 to 20 s; any press ends it early. Nothing in it moves except the shrimp sinking.'),
  )}`,
};

// ================================================================================================
// THE BUILDERS' SHEET
// ================================================================================================
const PX = Math.round(120 - PW / 2);
const sheetReply = R7.ann(show(sPasta, part(0, 0.5)), `${zone(PX, 82, Math.round(PW), 63)}${zone(PX, 153, Math.round(PW), 4)}${chip(120, 54, 'text: 3 × 21')}${chip(120, 182, 'bar: 4 high, 8 under the text')}`);
const sheetAsk = R7.ann(ask(col([dimLine('Gmail asks'), quote(SERVER)], 4), `${pills()}${MORE}`), `${zone(0, 0, 100, 46)}${zone(100, 0, 40, 46)}${zone(140, 0, 100, 46)}${chip(120, 58, 'hit areas: 100 · 40 · 100')}`);
const sheetErr = R7.ann(show(sPasta, err('My brain didn\'t answer. Try again?', 0.4)), `${chip(62, 52, 'mark 20')}${chip(154, 52, 'text in 146')}`);
const build = {
  file: 'R8Build', title: 'The builders\' sheet', over: 'ROUND 8 · THE OVERLAY · THE BUILDERS\' SHEET', h1: 'The recommended overlay in numbers',
  sub: 'Everything recommended on the six boards, as units, milliseconds and presses, for the core (shrimp_core::overlay), the simulator (sim/overlay.ts) and the hub\'s talk flow. Nothing here is built or decided; it is what "yes to the recommendations" would mean. Units are the 240 design units; the panel draws them at 2×.',
  body: `${h2('1 · Where things sit')}
${rows3([
    cell(sheetReply, 'A reply with its bar', 'the bubble\'s bottom edge stays 72 above the screen\'s. Inside: the text, 8, the bar (4 high, radius 2, the bubble\'s text width; segments 4 apart). With something at its end (a pause, a microphone of 14, a count) the row is 14 high and the bar is centred in it, 7 from that thing', 'REPLY'),
    cell(sheetAsk, 'An approval', 'the frame line at 15 in the dim on white, 4, the quote at 17 on two lines. The pills as built (56 × 28 at 60 and 180); the middle pill is 40 × 28 at 120, outlined in the off colour, and exists only with detail', 'APPROVAL'),
    cell(sheetErr, 'An error', 'the warning badge (20) at the left of the first line, 8, the text at 17 in 146 on up to three lines; a dim line of 15 under it where there is one; 8; the bar', 'ERROR'),
  ])}
<div class="two"><table class="t"><tr><th>Element</th><th>Units</th></tr>
<tr><td><b>the time bar</b></td><td>4 high, radius 2; track <code>trackOnWhite</code>, fill <code>black</code>; up to 3 segments, 4 apart</td></tr>
<tr><td><b>the bar's end mark</b></td><td>the pause (two bars of 3.6 × 12), or <code>mic</code> at 14; the row is 14 high</td></tr>
<tr><td><b>the nod</b></td><td>a check in the dots' box (46 wide, 24 high), stroke 5, black; no tail</td></tr>
<tr><td><b>microphone to waves</b></td><td>bars 5 and 6 at 16, 4 and 7 at 10, 3 and 8 at 6; then all ten</td></tr>
<tr><td><b>the pale microphone</b></td><td><code>mic</code> at 30 in the dots' pale grey (<code>#A8A39C</code>)</td></tr>
<tr><td><b>the dim line</b></td><td>15 / 600, <code>dimOnWhite</code>, one line, cut at the end</td></tr>
<tr><td><b>the warning mark</b></td><td><code>badgeWarning</code> at 20 on the white surface</td></tr>
<tr><td><b>a quote</b></td><td>17 / 600 in “ ”, two lines, cut with …</td></tr>
<tr><td><b>the detail view</b></td><td>up to four lines of 15: the label in <code>dimOnWhite</code>, 8, the value in black</td></tr>
<tr><td><b>the middle pill</b></td><td>40 × 28 at x 120, border 2 in <code>off</code>, three dots or the back arrow in <code>dim</code></td></tr></table>
<table class="t"><tr><th>Time</th><th>ms</th></tr>
<tr><td><b>a bubble stays</b></td><td>1,000 + 70 a character, at least 2,000; per part</td></tr>
<tr><td><b>an error stays</b></td><td>the same, at least 3,000</td></tr>
<tr><td><b>the bar steps</b></td><td>every 100, linear</td></tr>
<tr><td><b>microphone to waves</b></td><td>3 steps of 80</td></tr>
<tr><td><b>the microphone pales</b></td><td>at 6,000 without speech; closes at 8,000</td></tr>
<tr><td><b>the cap's bar</b></td><td>from 25,000 to 30,000</td></tr>
<tr><td><b>"got it" on a pill</b></td><td>400; the pills are dead that long after a new question</td></tr>
<tr><td><b>the nod</b></td><td>1,200</td></tr>
<tr><td><b>the made widget</b></td><td>lit at the bubble's end, the rest at 640; holds until 1,200, then <code>move</code> (960)</td></tr>
<tr><td><b>link lost: waits</b></td><td>10,000</td></tr>
<tr><td><b>a held bubble runs on</b></td><td>after 30,000; with at least 1,000 left</td></tr>
<tr><td><b>unchanged</b></td><td>rise and sink 640, dots 300 a step, double press 250, silence 8,000</td></tr></table></div>
${h2('2 · Buttons and touch, every state')}
<table class="t" style="width:100%"><tr><th style="width:190px">The overlay</th><th>Left</th><th>Middle</th><th>Right</th><th>Touch</th></tr>
<tr><td><b>listens</b></td><td>dismisses</td><td>sends</td><td>—</td><td>tap the bubble: sends · flick down: dismisses</td></tr>
<tr><td><b>thinks</b></td><td>dismisses</td><td>—</td><td>—</td><td>flick down: dismisses</td></tr>
<tr><td><b>a reply that ends</b> (one bubble, the last part)</td><td>away</td><td class="yes">holds it / goes on</td><td>away</td><td>tap: away · <span class="yes">hold: holds it</span> · flick down: away</td></tr>
<tr><td><b>a part with more to come</b></td><td>away</td><td class="yes">holds it / goes on</td><td class="yes">the next part</td><td><span class="yes">tap: the next part · hold: holds it</span> · flick down: away</td></tr>
<tr><td><b>a reply that awaits</b></td><td>dismisses</td><td>listens now</td><td>—</td><td><span class="yes">hold: holds it</span> · flick down: dismisses</td></tr>
<tr><td><b>the nod</b></td><td>away</td><td>—</td><td>away</td><td>tap: away</td></tr>
<tr><td><b>an approval</b></td><td>No</td><td class="yes">more / back, when there is detail</td><td>Yes</td><td>tap a pill: answers · <span class="yes">tap the bubble: more / back</span> · a flick does nothing</td></tr>
<tr><td><b>an error</b></td><td>closes</td><td class="yes">listens again</td><td>closes</td><td>tap: closes · flick down: closes</td></tr></table>
${rules(
    q('Bold is new;', 'everything else is the overlay as built. A hold of a button still means nothing in the overlay.'),
  )}
${h2('3 · What changes hands')}
<table class="t" style="width:100%"><tr><th style="width:230px">Today</th><th>Recommended</th></tr>
<tr><td>the hub times a reply (4 s, or its estimate of the pages)</td><td>the device runs the reply's clock and says when it has been shown (one new event); the hub closes or listens on that, with a time-out of its own behind it</td></tr>
<tr><td>the device pages a long text at 15 and loops</td><td>parts of three lines at 17, at most three, each once; a part ends at a sentence's end when the rest still fits the parts that are left</td></tr>
<tr><td>the scene under the overlay is the OS's scene, dimmed</td><td>the hub names the widgets an exchange made or changed; while the overlay is up the last of them rides on top as a quarter pane; when the bubble goes it lights first, holds until 1.2 s, and moves to its place</td></tr>
<tr><td>an approval is one text</td><td>the question, an optional frame ("Gmail asks"), an optional quote or detail line, and up to four detail lines for the second view: the fields the hub's question already has</td></tr>
<tr><td>a reply always has text</td><td>a reply may be empty: the nod. An awaiting reply is at most 85 characters</td></tr>
<tr><td>the cap's stop shows the dots</td><td>the dots and "Stopped at 30 s"; the hub tells the brain the sentence was cut</td></tr></table>
${rules(
    q('What it costs on the C6:', 'nothing here animates the screen. The bar is a rectangle a few units wide, ten times a second; the microphone\'s change is three small redraws; every change of a bubble is a cut; the scene under the overlay only cuts. The one move is the made widget going to its place, after the shrimp has sunk, which is a move the OS plays today.'),
    q('Fonts and glyphs:', 'no new size (17 / 600, 15 / 600, 14 / 600 and 28 / 700 are baked); the check and the pause are shapes; the microphone at 14 and the warning badge at 20 are new sizes of glyphs that exist.'),
  )}`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R8_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const R8CSS = `
.cell .tag{min-height:32px;display:flex;align-items:flex-end}
.keys{display:grid;grid-template-columns:90px 60px 90px;width:240px;margin:-8px 0 -6px;text-align:center;font:600 11px/13px Inter,sans-serif;color:#161616}
.keys i{display:block;width:26px;height:5px;border-radius:3px;background:#161616;margin:0 auto 4px}
.keys .n{color:#a6a6a3;font-weight:500}
.keys .n i{background:#c4c4c2}
.tt td{white-space:nowrap}
.tb{display:inline-block;height:9px;border-radius:2px;vertical-align:0;margin-right:8px}`;
const HEIGHTS = { R8Listen: 2924, R8Behind: 3460, R8Reply: 5301, R8Approve: 3540, R8Errors: 3282, R8Done: 2112, R8Build: 2468 };
if (process.env.R8_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R8_HEIGHTS));
const all = [listening, behind, replies, approvals, errors, done, build];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${R7.R7CSS}${R8CSS}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
module.exports = { partMs, todayMs, partsOf };
