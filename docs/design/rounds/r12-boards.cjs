// Writes the boards of round 12 into boards/: R12*.dc.html. An agent's question moves into the
// agents' grid, and answering it is more than yes or no: the asking grid in three directions
// (R12Grid) and the decided one, B, in every moment (R12Moments), two grids and other questions on
// one screen (R12Share), the question opened in three directions (R12Open) and the decided one, P,
// step by step (R12Answer), what comes after (R12After), the same question on the phone
// (R12Phone), and everything at the panel's real size (R12True). See round-12-questions.md.
// Every frame is built from the pieces of the earlier rounds: no new colour, no new type size.
// All projects and sentences are invented. Blue is the boards' annotation colour, never on the
// device. Usage: node r12-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, DIMW, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { S, measure, cutTo, wrap, fitHead, headHtml, kicon, badge, iconB, content, P, q } = B;
const C = require('./r5c-boards.cjs');
const { over, dimmed, at, cellOf } = C;
const D = require('./r5d-boards.cjs');
const R = require('./r10-boards.cjs');
const { h2, rules, cell, rows3, tl, pill, phone, pane, pcol, ic, thumb, sec, shrimpPane, pcell, prows } = R;
const OUT = path.join(__dirname, 'boards');

const FONT = "'Space Grotesk',sans-serif";
const HALF = '#80351F', TRACK = '#C9502C';
const DEC = ' · DECIDED';

// ================================================================================================
// THE AGENTS (invented). `st`: asks, rest (a question put off), failed, done, working, idle.
// ================================================================================================
const A = {
  db: { name: 'webshop', st: 'asks', time: '2m', task: 'Rework the checkout', head: 'Which database for the orders?' },
  perm: { name: 'webshop', st: 'asks', time: '6m', task: 'Update the packages', head: 'Delete the old build folder?' },
  open: { name: 'webshop', st: 'asks', time: '4m', task: 'Speed up the search', head: 'How fresh must the results be?' },
  notes: { name: 'webshop', st: 'working', time: '9m', task: '', head: 'Writing the release notes' },
  login: { name: 'webshop', st: 'done', time: '12m', task: '', head: 'Flaky login test fixed' },
  mig: { name: 'webshop', st: 'working', time: '1m', task: '', head: 'Moving the product photos' },
  ship: { name: 'webshop', st: 'failed', time: '3m', task: '', head: 'Label printing broke' },
  old: { name: 'webshop', st: 'idle', time: '1h', task: '', head: 'Looking at the logs' },
  de: { name: 'haushaltsbuch-import', st: 'asks', time: '1m', task: 'Kontoauszüge einlesen', head: 'Doppelte Buchungen zusammenführen?' },
  de2: { name: 'haushaltsbuch-import', st: 'working', time: '5m', task: '', head: 'Kategorien aufräumen' },
  de3: { name: 'haushaltsbuch-import', st: 'done', time: '8m', task: '', head: 'Tests laufen durch' },
  ga: { name: 'garden-notes', st: 'asks', time: '3m', task: 'Plan the beds', head: 'Keep last year\'s photos?' },
  ga2: { name: 'garden-notes', st: 'working', time: '7m', task: '', head: 'Sorting the seed list' },
};
const ONE = [A.db, A.login, A.notes, A.mig, A.old]; // one of five asks
const THREE = [A.perm, A.open, A.db, A.login, A.notes]; // three ask at once
const GERMAN = [A.de, A.de3, A.de2];
const GARDEN = [A.ga, A.ga2];
const quiet = (list) => list.map((e) => (e.st === 'asks' ? { ...e, st: 'working' } : e));
const asksOf = (list) => list.filter((e) => e.st === 'asks').length;
const MARKOF = { asks: 'ask', rest: 'ask', done: 'check', failed: 'cross' };

// ---- the roster on orange: only who asks is black, everyone else steps back -------------------
const recolour = (html, ink) => html.split(`"${K}"`).join(`"${ink}"`).split('"#000"').join(`"${ink}"`);
const onOrange = (e) => {
  const ink = e.st === 'asks' ? K : e.st === 'idle' ? TRACK : HALF;
  const full = iconB('agent', 22, 'need', MARKOF[e.st]);
  return e.st === 'asks' ? full : recolour(full, ink);
};
const onBlack = (e) => {
  if (e.st === 'asks') return iconB('agent', 22, 'gAsk', 'ask');
  if (e.st === 'failed') return iconB('agent', 22, 'calm', 'cross');
  return iconB('agent', 22, e.st === 'idle' ? 'gOff' : 'gOn', MARKOF[e.st]);
};
const barBlack = (on) => `<div style="width:16px;height:3px;border-radius:2px;margin-top:6px;background:${on ? K : 'transparent'}"></div>`;
const roster = (list, point, orange) => `<div style="display:grid;grid-template-columns:repeat(6,30px);row-gap:5px;justify-items:center">${list.map((e, i) => (orange ? `<div style="display:flex;flex-direction:column;align-items:center">${onOrange(e)}${barBlack(i === point)}</div>` : cellOf(onBlack(e), i === point))).join('')}</div>`;

// The hero of a grid: the pointed agent as a headline widget. While several ask, the byline says
// which question this is in the place of the time.
const heroOf = (list, point, s) => {
  const e = list[point], n = asksOf(list), i = list.slice(0, point + 1).filter((x) => x.st === 'asks').length;
  return { s, kind: 'agent', mark: MARKOF[e.st], name: e.name, time: [e.st === 'asks' && n > 1 ? `${i} of ${n}` : e.time], head: e.head };
};
// A question is never cut in the hero while there is a smaller form: three lines of 22 at full, two of
// 17 in a half. (The calm hero keeps its sizes.)
const hero = (list, point, s, size) => {
  const w = heroOf(list, point, s), full = size === 'full';
  if (size === 'quarter') return `${topLine(s, w.name, w.time[0], w.mark)}<div style="font:700 17px/20px ${FONT};letter-spacing:-0.01em;white-space:nowrap">${measure(w.head, 17, 700) > 184 ? cutTo(w.head, 180, 17, 700, -0.01) : w.head}</div>`;
  let f = fitHead(w.head, full ? [[32, 1], [28, 2], [22, 3]] : [[28, 1], [22, 1]], 180), ls = '';
  if (f.cut) { f = fitHead(w.head, [[17, 2]], 180, 700, -0.01); ls = 'letter-spacing:-0.01em'; }
  return `${topLine(s, w.name, w.time[0], w.mark)}<div style="height:${full ? 5 : 3}px"></div>${headHtml(f, ls)}`;
};
// A · the whole grid turns orange (the way back, if B does not hold up in use).
const gA = (list, point = 0) => dev(`<div class="full">${hero(list, point, 'need', 'full')}${list.length > 1 ? `<div style="height:16px"></div>${roster(list, point, true)}` : ''}</div>`, 'need');
const gAin = (list, h, pos, point = 0) => `<div class="pane" style="background:${O};color:${K};height:${h}px;${pos === 'top' ? 'padding-top:8px' : 'padding-bottom:8px'}">${hero(list, point, 'need', h < 70 ? 'quarter' : 'half')}${list.length > 1 && h > 90 ? `<div style="height:9px"></div>${roster(list, point, true)}` : ''}</div>`;
const gAstrip = (list, h, pos) => { const n = asksOf(list); return n > 1 ? `<div class="r" style="background:${O};color:${K};height:${h}px;${pos === 'top' ? 'padding-top:8px' : ''}"><div style="flex:1">${topLine('need', list[0].name, `${n} ask`, 'ask')}</div></div>` : P({ s: 'need', kind: 'agent', mark: 'ask', name: list[0].name, head: list[0].head }, h, pos); };
// The grid when nobody asks (as built).
const gCalm = (list, point = 0) => dev(`<div class="full">${content(heroOf(list, point, 'calm'), 'half', 87).html}${list.length > 1 ? `<div style="height:16px"></div>${roster(list, point, false)}` : ''}</div>`);
// B · the question is an orange head on the black grid.
// B, decided · the head carries the colour of what it shows: orange for a question, black for an agent
// that does not ask. The roster below stays on black. An agent alone in its project has no roster.
const headS = (list, point) => (list[point].st === 'asks' ? 'need' : 'calm');
const gB = (list, point = 0) => {
  if (list.length === 1) return gA(list);
  const s = headS(list, point), two = list.length > 6, h = two ? 142 : 158;
  return dev(stack(`<div class="pane" style="background:${S[s].bg};color:${S[s].fg};height:${h}px;padding-top:${two ? 12 : 16}px">${hero(list, point, s, 'full')}</div>`, `<div class="pane" style="background:#000;color:${W};height:${238 - h}px;justify-content:flex-start;padding-top:${two ? 12 : 15}px">${roster(list, point, false)}</div>`));
};
// In a half, or in the open pane of a stack: head and roster. Below a half: the head alone.
const gBin = (list, h = 119, pos = 'top', point = 0) => {
  if (h < 100 || list.length === 1) return gAin(list, h, pos, point);
  const s = headS(list, point), rh = h > 140 ? 54 : 42, hh = h - rh - 2;
  return `<div class="pane" style="background:${S[s].bg};color:${S[s].fg};height:${hh}px;${pos === 'top' ? 'padding-top:8px' : 'padding-bottom:3px'}">${hero(list, point, s, h > 140 ? 'full' : 'half')}</div><div class="pane" style="background:#000;color:${W};height:${rh}px;justify-content:flex-start;padding-top:${rh > 42 ? 11 : 6}px">${roster(list, point, false)}</div>`;
};
// A calm grid below a half: its project, the count, the states (as #320 builds it).
const gLine = (list, h, s = 'calm', pos = 'x') => {
  const n = (st) => list.filter((e) => e.st === st).length, marks = [['failed', 'cross'], ['done', 'check']].filter(([st]) => n(st));
  const right = marks.map(([st, m]) => `<div style="display:flex;align-items:center;gap:3px;font:600 15px/20px ${FONT}">${badge(m, 14, s)}${n(st)}</div>`).join('');
  const room = 180 - 31 - 14 - marks.length * 30, name = list[0].name;
  return `<div class="pane" style="background:${S[s].bg};color:${W};height:${h}px;${pos === 'top' ? 'padding-top:8px' : pos === 'bottom' ? 'padding-bottom:8px' : ''}"><div style="display:flex;align-items:center;gap:9px;height:22px">${iconB('agent', 22, s)}<div class="nm" style="flex:1">${measure(name, 15, 600) > room ? cutTo(name, room, 15, 600, 0) : name} ${list.length}</div>${right}</div></div>`;
};
// C · the list of questions: the questions are the rows, the rest is one line.
const restLine = (list) => { const c = (st) => list.filter((e) => e.st === st).length; return [c('done') && `${c('done')} done`, c('working') && `${c('working')} at work`, c('idle') && `${c('idle')} quiet`].filter(Boolean).join(' · '); };
const headRow = (name, right) => `<div style="display:flex;align-items:center;gap:9px;height:22px">${iconB('agent', 22, 'need', 'ask')}<div class="nm" style="flex:1">${name}</div><div class="tm" style="color:${K}">${right}</div></div>`;
const qRow = (text, on, size = 15) => `<div style="margin:0 -12px;padding:0 12px;height:38px;border-radius:12px;box-sizing:border-box;display:flex;align-items:center;font:700 ${size}px/17px ${FONT};letter-spacing:-0.01em;${on ? `background:${K};color:${O}` : `color:${K}`}"><div style="white-space:nowrap">${wrap(text, size, 178, 2, 700, -0.01).lines.join('<br>')}</div></div>`;
const gC = (list, point = 0) => { const qs = list.filter((e) => e.st === 'asks'); return dev(`<div class="full">${headRow(list[0].name, qs.length > 1 ? `${qs.length} ask` : qs[0].time)}<div style="height:8px"></div>${qs.map((e, i) => qRow(e.head, i === point)).join('<div style="height:3px"></div>')}<div style="height:8px"></div><div class="tm" style="color:${K}">${restLine(list)}</div></div>`, 'need'); };
const gCin = (list, point = 0) => { const qs = list.filter((e) => e.st === 'asks'); return `<div class="pane" style="background:${O};color:${K};height:119px;padding-top:8px">${headRow(list[0].name, qs.length > 1 ? `${qs.length} ask` : qs[0].time)}<div style="height:4px"></div>${qRow(qs[point].head, true)}<div style="height:4px"></div><div class="tm" style="color:${K}">${qs.length > 1 ? `${qs.length - 1} more questions` : restLine(list)}</div></div>`; };

// ================================================================================================
// THE QUESTION OPENED
// ================================================================================================
// The card: pills at the top edge (y 6, 28 high) under the buttons that answer, the byline at 44,
// what the agent is working on at 66, the text from 90 on: at most 122 high.
const TXT = [[28, 3], [22, 4], [17, 5]];
const lineH = (size) => (size >= 36 ? 38 : size >= 28 ? 30 : size >= 22 ? 25 : size === 17 ? 22 : 19);
const textBlock = (text, opts = TXT, width = 180) => {
  for (const [size, max] of opts) {
    const f = wrap(text, size, width, max, size > 17 ? 700 : 600, size > 17 ? -0.03 : 0);
    if (!f.cut || size === opts[opts.length - 1][0]) {
      if (f.cut) throw new Error(`"${text}" is cut`);
      return `<div style="font:${size > 17 ? 700 : 600} ${size}px/${lineH(size)}px ${FONT};letter-spacing:${size > 17 ? -0.03 : 0}em;white-space:nowrap">${f.lines.join('<br>')}</div>`;
    }
  }
};
const mono = (text) => `<div style="font:600 15px/20px ${FONT};white-space:nowrap;margin-top:8px;padding:5px 10px;border-radius:10px;background:${TRACK};width:160px">${wrap(text, 15, 160, 2, 600, 0).lines.join('<br>')}</div>`;
const small = (text, c = K) => `<div style="font:500 14px/18px ${FONT};color:${c};white-space:nowrap">${measure(text, 14, 500) > 180 ? cutTo(text, 180, 14, 500, 0) : text}</div>`;
const midPill = (s, glyph) => at(`left:100px;top:6px;width:40px;height:28px;box-sizing:border-box;border-radius:14px;border:2px solid ${s === 'need' ? HALF : S[s].off};display:flex;align-items:center;justify-content:center`, glyph === 'back'
  ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="${S[s].fg}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12H6M11.5 5.5L5 12l6.5 6.5"/></svg>`
  : `<svg viewBox="0 0 22 6" width="22" height="6"><circle cx="3" cy="3" r="2.6" fill="${S[s].fg}"/><circle cx="11" cy="3" r="2.6" fill="${S[s].fg}"/><circle cx="19" cy="3" r="2.6" fill="${S[s].fg}"/></svg>`);
const topLine = (s, name, right, mark) => { const room = 180 - 31 - (right ? measure(right, 14, 500) + 8 : 0); return `<div style="display:flex;align-items:center;gap:9px;height:22px">${iconB('agent', 22, s, mark)}<div class="nm" style="flex:1">${measure(name, 15, 600) > room ? cutTo(name, room, 15, 600, 0) : name}</div>${right ? `<div class="tm" style="color:${S[s].dim}">${right}</div>` : ''}</div>`; };
const pillsOf = (l, m, r, s, modes = ['line', 'fill'], p) => `${l ? pill('l', l, s, modes[0], p) : ''}${m && !modes.includes('chosen') ? midPill(s, m) : ''}${r ? pill('r', r, s, modes[1], p) : ''}`;
const qcard = ({ s = 'need', name = 'webshop', right = '', mark = 'ask', task = '', text, extra = '', l, m, r, modes, p, opts }) => dev(`<div style="position:absolute;left:30px;right:30px;top:44px">${topLine(s, name, right, mark)}${task ? small(task, S[s].dim) : ''}<div style="height:${task ? 6 : 10}px"></div>${textBlock(text, opts)}${extra}</div>${pillsOf(l, m, r, s, modes, p)}`, s);

// The list of answers: rows of 32 as outlined pills, the one you point at filled; three to a page.
const row = (text, on, s = 'need', got = false) => `<div style="height:32px;box-sizing:border-box;border-radius:16px;border:2px solid ${S[s].fg};display:flex;align-items:center;padding:0 14px;font:600 17px/21px ${FONT};white-space:nowrap;${on ? `background:${S[s].fg};color:${S[s].bg}` : ''}"><div style="flex:1">${measure(text, 17, 600) > 152 - (got ? 22 : 0) ? cutTo(text, 152 - (got ? 22 : 0), 17, 600, 0) : text}</div>${got ? R.CHECKG(on ? S[s].bg : S[s].fg) : ''}</div>`;
const pagePips = (n, cur, s = 'need') => (n > 1 ? at('left:0;right:0;top:222px;display:flex;justify-content:center;gap:5px', Array.from({ length: n }, (_, i) => `<div style="width:${i === cur ? 14 : 6}px;height:4px;border-radius:2px;background:${i === cur ? S[s].fg : S[s].off}"></div>`).join('')) : '');
const listCard = ({ s = 'need', name = 'webshop', right = '', mark = 'ask', text, opts = [[22, 2], [17, 2]], items, on = -1, got = [], pages = 1, page = 0 }) => dev(`<div style="position:absolute;left:30px;right:30px;top:24px">${topLine(s, name, right, mark)}<div style="height:6px"></div><div style="height:50px;display:flex;align-items:center">${textBlock(text, opts)}</div><div style="height:8px"></div><div style="display:flex;flex-direction:column;gap:5px">${items.map((t, i) => row(t, i === on, s, got.includes(i))).join('')}</div></div>${pagePips(pages, page, s)}`, s);

// The microphone and the level, black on the card (round 8's shapes).
const mic = (size, c = K) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="display:block;flex:none" fill="none"><rect x="8.3" y="1.6" width="7.4" height="12.8" rx="3.7" fill="${c}"/><path d="M5.2 10.8C5.2 14.7 8.2 17.6 12 17.6C15.8 17.6 18.8 14.7 18.8 10.8M12 17.6V21.6" stroke="${c}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const LEVEL = [8, 16, 28, 14, 34, 22, 30, 12, 20, 8];
const waves = (k = 1.5) => `<svg viewBox="0 0 105 36" width="${105 * k}" height="${36 * k}" style="display:block">${LEVEL.map((h, i) => `<rect x="${i * 11}" y="${(36 - h) / 2}" width="6" height="${h}" rx="3" fill="${K}"/>`).join('')}</svg>`;
const listenCard = (inner, { name = 'webshop', head }) => dev(`<div style="position:absolute;left:30px;right:30px;top:44px">${topLine('need', name, 'your reply', 'ask')}${small(head)}</div>${at('left:0;right:0;top:108px;height:84px;display:flex;align-items:center;justify-content:center', inner)}${pillsOf('Cancel', '', 'Done', 'need')}`, 'need');
// A short outcome on black: a mark, a sentence, a dim line.
const said = ({ name = 'webshop', mark = 'check', text, line = '', right = '', s = 'calm' }) => dev(`<div class="full">${topLine(s, name, right, mark)}<div style="height:10px"></div>${textBlock(text, [[36, 2], [28, 3], [22, 4]])}${line ? `<div style="height:8px"></div>${small(line, S[s].dim)}` : ''}</div>`, s);

// Direction T: the shrimp asks and listens.
const bubT = (text, foot) => { const f = wrap(text, 17, 176, 3, 600, 0); if (f.cut) throw new Error(`bubble "${text}"`); const w = Math.max(...f.lines.map((l) => measure(l, 17, 600)), 60); return { w, h: f.lines.length * 21 + (foot ? 22 : 0), html: `<div style="text-align:left">${f.lines.join('<br>')}${foot ? `<div style="margin-top:6px;height:16px;display:flex;align-items:center;gap:6px;font:600 14px/16px ${FONT};color:${DIMW}">${mic(15)}${foot}</div>` : ''}</div>` }; };
const talkT = (scene, text, foot, extra = '') => over(scene, `${D.pop.shrimp(foot ? 'listen' : 'talk')}${D.bub(bubT(text, foot), 72)}${extra}`);

const pasta = { s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40', detail: 'Ends at 18:52' };
const pasta2 = { ...pasta, s: 'calm2' };
const pizza = { s: 'need', kind: 'timer', mark: 'ask', name: 'Pomodoro', time: ['now'], head: 'Time for a break?', choice: ['Stop', 'Break'] };
const OPENTEXT = 'The search can be ten times faster if new products show up five minutes late. Is that all right?';
const DETEXT = 'In 14 Monaten gibt es 212 doppelte Buchungen. Zusammenführen oder nur markieren?';
const HEARD = 'Five minutes is fine, but a sold-out product has to disappear at once.';
const HEARDDE = 'Nur markieren, und die Beträge über hundert Euro zeig mir einzeln.';

const KG = ['previous', 'opens it', 'next'], KP = ['hold', 'more', 'hold'];

// ================================================================================================
// 1 · THE ASKING GRID: THREE DIRECTIONS
// ================================================================================================
const gridBoard = {
  file: 'R12Grid', title: 'The asking grid: three directions', over: 'ROUND 12 · QUESTIONS · 1 · THE ASKING GRID', h1: 'The question lives in the grid',
  sub: 'Today an agent that asks gets its own orange widget beside the grid. Here the grid itself asks: one project, one widget. Three ways to draw it, each on the same three moments. In all three the middle button opens the question, and nothing can be answered from the grid.',
  body: `${h2('One of five asks')}
${rows3([
    cell(gA(ONE), 'The whole grid is orange', 'the question is the hero. In the roster only the one that asks is black, the others step back', 'A · THE GRID TURNS ORANGE · THE WAY BACK', KG),
    cell(gB(ONE), 'An orange head', 'the question on orange, the roster on black as today, with all its colours', `B · AN ORANGE HEAD${DEC}`, KG),
    cell(gC(ONE), 'A list of questions', 'the questions are the rows. The roster is one line of words', 'C · THE LIST', KG),
  ])}
${h2('Three ask at once')}
${rows3([
    cell(gA(THREE), '"1 of 3"', 'the byline counts in the place of the time, and three icons are black. Right: the next question', 'A', KG),
    cell(gB(THREE), '"1 of 3"', 'the same count; three orange icons on black', 'B', KG),
    cell(gC(THREE), 'All three at once', 'the only one where you read every question without a press. At 15, the smallest size', 'C', KG),
  ])}
${h2('Beside a timer')}
${rows3([
    cell(dev(stack(gAin(THREE, 119, 'top'), P(pasta, 119, 'bottom'))), 'In a half', 'the question on two lines, the roster under it', 'A'),
    cell(dev(stack(gBin(THREE), P(pasta2, 119, 'bottom'))), 'In a half', 'three bands. The timer on the second dark tone keeps the roster with its question (board 3)', 'B'),
    cell(dev(stack(gCin(THREE), P(pasta, 119, 'bottom'))), 'In a half', 'one question and a number: the list is gone', 'C'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:170px"></th><th>A · turns orange</th><th>B · orange head</th><th>C · the list</th></tr>
<tr><td><b>From across the desk</b></td><td class="yes">one orange screen: this project needs you</td><td>orange and black: two things?</td><td>one orange screen, small words</td></tr>
<tr><td><b>Which one is asking</b></td><td class="yes">black on orange</td><td class="yes">orange on black</td><td>named, not shown</td></tr>
<tr><td><b>How the others are</b></td><td>pale, the badges still there</td><td class="yes">as today</td><td>a count</td></tr>
<tr><td><b>Four or more questions</b></td><td class="yes">nothing changes</td><td class="yes">nothing changes</td><td>the list is full</td></tr>
<tr><td><b>In a half</b></td><td class="yes">one widget</td><td>three bands, so the next widget changes its tone</td><td>one question left of the list</td></tr>
<tr><td><b>To build</b></td><td class="yes">the grid on another surface</td><td>a pane with two surfaces, which no widget has</td><td>a new form beside the grid</td></tr></table>
${rules(
    q('Decided: B.', 'It is the most useful one: the question stands out, and the other agents keep their colours, so a failed one is still seen.'),
    q('The way back is A.', 'B puts two colours into one widget, which no widget has done before. If that confuses in daily use, the whole grid turns orange. The question, the order and the buttons stay the same, so only the drawing changes.'),
    q('The name:', 'in a grid of one project every agent has the same name. The byline says the project; what the agent is working on stands on the opened question (board 4).'),
  )}`,
};

// ================================================================================================
// 2 · THE ASKING GRID, IN EVERY MOMENT
// ================================================================================================
const twelve = [A.perm, A.open, A.db, A.ship, A.login, { ...A.login }, A.notes, A.mig, { ...A.mig }, { ...A.notes }, A.old, { ...A.old }];
const moments = {
  file: 'R12Moments', title: 'The asking grid, in every moment', over: 'ROUND 12 · QUESTIONS · 2 · THE ASKING GRID, B', h1: 'Small, full, read, answered',
  sub: 'The orange head from one agent to twelve, how you step between several questions, what stays still while you read, and when the orange goes.',
  body: `${h2('From one agent to twelve')}
${rows3([
    cell(gB([A.db]), 'One agent', 'no roster, because there is nobody else. So the whole widget is the head', 'ONE'),
    cell(gB(GERMAN), 'Three, a long German question', 'from two on, an asking grid has the roster. Three rows of text, as the calm grid has, would hide the question. The name is cut, the question is not', 'TWO OR THREE'),
    cell(gB(twelve), 'Twelve, three ask', 'the most the small board shows today. Three orange ones ask, and the one that failed still shows its orange cross', 'TWELVE'),
  ])}
${h2('Stepping between three questions')}
${rows3([
    cell(gB(THREE, 0), 'The oldest is first', 'who has waited longest is asked first', '1 OF 3', KG),
    cell(gB(THREE, 1), 'Right: the next one', 'those who ask stand first in the roster, so right always reaches the next question', '2 OF 3 · RIGHT', KG),
    cell(gB(THREE, 3), 'Past the questions', 'the head is black for an agent that does not ask. Below, the three still call in orange', 'RIGHT, TWICE MORE', KG),
  ])}
${h2('While you read, nothing moves')}
${rows3([
    cell(gB([A.open, A.db, A.login, A.notes, A.mig], 1), 'You are on this one', 'you stepped to it. From now on every icon keeps its place', '1 · 14:02:10'),
    cell(gB([A.open, A.db, A.login, { ...A.perm }, A.mig], 1), 'Another one asks', 'the fourth icon turns orange where it stands, and "2 of 2" becomes "2 of 3". The question you read stays', '2 · 14:02:25'),
    cell(gB([A.open, A.db, { ...A.perm }, A.login, A.mig], 0), 'A minute after your last press', 'now the order lands: those who ask first, and the pointer goes back to the oldest', '3 · 14:03:25'),
  ])}
${h2('When the orange goes')}
${rows3([
    cell(gB([A.db, A.login, A.notes, A.mig, A.old]), 'One question left', 'a day later it still stands there. A question has no time limit', '1 · ASKING'),
    cell(gCalm([A.login, A.notes, { ...A.db, st: 'working', time: 'now', head: 'Rework the checkout' }, A.mig, A.old], 2), 'It goes on', 'answered, here or at the computer: the agent reports another state and the question is gone', '2 · THE AGENT GOES ON'),
    cell(gCalm([A.login, { ...A.db, st: 'rest' }, A.notes, A.mig, A.old], 1), 'Put off', '"Later": the agent keeps its question mark in white, behind the news. Orange again after 30 minutes, if the agent still asks', '2B · LATER'),
  ])}
${h2('What lights a dark screen')}
${tl([
    ['The first question', [['dark', 5], ['lights up, orange', 9, 'o'], ['nobody comes: dark again', 9]]],
    ['A second one', [['dark', 5], ['lights up: "1 of 2"', 9, 'o'], ['dark again', 9]]],
    ['Screen is on', [['orange already', 9, 'o'], ['another asks: only the count', 9, 'o'], ['stays', 5, 'o']]],
    ['Nothing new', [['new words for it, back from "Later", an agent at work', 23]]],
  ])}
${rules(
    q('A new question lights the screen once.', 'Never the same one twice, and never because its text was rewritten. If the grid is already on the screen, nothing jumps.'),
    q('The pointer', 'starts on the oldest question and goes back to it a minute after your last press. A change elsewhere never pulls it away from a question. Today it jumps to whoever changed last; with questions in the grid that would swap the text under your thumb.'),
    q('An asking grid is not put away.', 'A flick to the side and the hold on the left do nothing on it, as on every question. "Later" is the way.'),
  )}`,
};

// ================================================================================================
// 3 · SHARING THE SCREEN
// ================================================================================================
const share = {
  file: 'R12Share', title: 'Sharing the screen', over: 'ROUND 12 · QUESTIONS · 3 · BESIDE OTHERS', h1: 'Two colours in one widget, beside others',
  sub: 'The orange head is drawn here where it is hardest: in halves, in thirds, with three projects, beside an app and under the assistant. Two proposed rules keep one grid one widget.',
  body: `${h2('In a half')}
${rows3([
    cell(dev(stack(gBin(THREE), P(pasta, 119, 'bottom'))), 'Without a rule', 'the roster and the timer are both black. The icons could belong to either: it reads as three widgets', 'THE TROUBLE'),
    cell(dev(stack(gBin(THREE), P(pasta2, 119, 'bottom'))), 'With rule 1', 'the widget under a roster takes the second dark tone the stack already has. Orange and black are one, grey is the other', 'PROPOSED'),
    cell(dev(stack(gBin(THREE), gBin(GERMAN, 119, 'bottom'))), 'Two projects ask', 'no rule needed: every orange head starts a new widget. The older question is on top', 'TWO GRIDS', ['the lower', 'the oldest', 'the upper']),
  ])}
${h2('In a third')}
${rows3([
    cell(dev(stack(gBin(THREE, 78.67), gLine(quiet(GERMAN), 78.67), gLine(quiet(GARDEN), 78.67, 'calm2', 'bottom'))), 'One project asks', 'rule 2: below a half the roster goes and the head fills the pane. The calm grids are one line with their name', 'PROPOSED'),
    cell(dev(stack(gBin(THREE, 78.67), gBin(GERMAN, 78.67, 'x'), gLine(quiet(GARDEN), 78.67, 'calm', 'bottom'))), 'Two ask', 'each with its name and its question on two lines. "1 of 3" says that more wait in the first', 'TWO OF THREE'),
    cell(dev(stack(gBin(THREE, 78.67), gBin(GERMAN, 78.67, 'x'), gBin(GARDEN, 78.67, 'bottom'))), 'All three ask', 'a whole orange screen with three questions. Two colours never show here, so nothing can be read as two widgets', 'ALL THREE'),
  ])}
${h2('One open, the others folded')}
${rows3([
    cell(dev(stack(gBin(THREE, 168), gAstrip(GERMAN, 34, 'x'), P(pasta, 34, 'bottom'))), 'You stepped to it', 'the open grid has its roster again. The other question is a strip and stays orange', '1 · THREE WIDGETS'),
    cell(dev(stack(gAstrip(THREE, 34, 'top'), gBin(GERMAN, 168, 'x'), P(pasta2, 34, 'bottom'))), 'One step to the right', 'the other project opens. The folded one says how many: "3 ask"', '2 · RIGHT'),
    cell(dev(stack(gBin(THREE, 58.5), gLine(quiet(GERMAN), 58.5), gLine(quiet(GARDEN), 58.5, 'calm2'), P(pasta, 58.5, 'bottom'))), 'In a quarter', 'the same two rules, the question on one line. The middle button opens the whole question', 'FOUR WIDGETS'),
  ])}
${h2('An app asks, or the assistant')}
${rows3([
    cell(dev(stack(gBin(ONE), P(pizza, 119, 'bottom'))), 'An app asks beside it', 'the app\'s question keeps its two buttons. The grid has none: you open it first', '1 · AN APP'),
    cell(dev(stack(gBin(ONE, 78.67), P(pizza, 159.3, 'bottom'))), 'The app\'s question opened', 'only an opened question takes a hold', '2 · RIGHT, RIGHT', ['hold: Stop', 'full screen', 'hold: Break']),
    cell(over(dev(stack(gBin(ONE), P(pasta2, 119, 'bottom'))), `${D.pop.shrimp('talk')}${D.bub(bubT('Send the mail to Robin?', ''), 72)}${D.pill('l', 'No', false)}${D.pill('r', 'Yes', true)}`), 'The assistant asks', 'the shrimp stands over everything, because you are talking to it. The grid waits, dimmed', '3 · THE ASSISTANT', ['No', '', 'Yes']),
  ])}
${rules(
    q('Rule 1, proposed:', 'a roster counts as a black pane. The calm widget under it takes the second dark tone, as two calm widgets on top of each other do today.'),
    q('Rule 2, proposed:', 'two colours only where the roster shows: on the full screen, in a half and in the open pane. Below that an asking grid is all orange, with its name, the count and the question.'),
    q('Never below first:', 'a widget that asks stands above every widget that does not. Among those who ask, the oldest question is on top, questions from apps included.'),
    q('With two questions on the screen a hold does nothing', 'until one of them is open. An asking grid counts as a question here, so a thumb that meant the grid never answers the app.'),
  )}`,
};

// ================================================================================================
// 4 · THE QUESTION OPENED: THREE DIRECTIONS
// ================================================================================================
const permCard = (o = {}) => qcard({ right: '6m', task: A.perm.task, text: A.perm.head, opts: [[22, 2]], extra: mono('rm -rf build/2025'), l: 'Deny', m: 'more', r: 'Allow', ...o });
const openCard = (o = {}) => qcard({ right: '4m', task: A.open.task, text: OPENTEXT, l: 'Later', m: 'back', r: 'Reply', ...o });
const DBS = ['PostgreSQL', 'SQLite', 'Keep the files'];
const dbCard = (o = {}) => listCard({ right: '2m', text: A.db.head, items: DBS, pages: 2, ...o });
const KP2 = ['hold: Deny', 'more', 'hold: Allow'], KR = ['hold: Later', 'back', 'hold: Reply'], KL = ['up', 'takes it', 'down'];
const openBoard = {
  file: 'R12Open', title: 'The question opened: three directions', over: 'ROUND 12 · QUESTIONS · 4 · THE QUESTION OPENED', h1: 'One press in, and you can answer',
  sub: 'The middle button opens the pointed question on the whole screen. A long question arrives as a short text. Three ways to answer it, each on the same three questions. An agent that is simply finished asks nothing, so it has no card.',
  body: `${h2('A permission')}
${rows3([
    cell(permCard(), 'Two answers at hand', 'hold left or right for 0.8 s. The command itself stands there, never a summary of it', `P · AT HAND${DEC}`, KP2),
    cell(listCard({ right: '6m', text: A.perm.head, items: ['Allow', 'Deny', 'Deny and say why'], on: 0, pages: 2 }), 'A list', 'step to an answer, take it with the middle button. No room for the command', 'L · ONE LIST', KL),
    cell(talkT(permCard({ l: '', m: '', r: '' }), 'Delete the old build folder?', 'say yes or no'), 'You say it', 'the shrimp asks and listens', 'T · TALK', ['away', 'sends', '']),
  ])}
${h2('A choice of three')}
${rows3([
    cell(dbCard({ on: 1 }), 'The answers are the list', 'more than two answers do not fit two buttons, so here P is a list too', 'P', KL),
    cell(dbCard({ on: 1 }), 'The same list', 'no difference here', 'L', KL),
    cell(talkT(dbCard(), 'PostgreSQL, SQLite, or keep the files?', 'which one?'), 'You say it', '"The second one." Something has to understand that', 'T', ['away', 'sends', '']),
  ])}
${h2('An open question with a long text')}
${rows3([
    cell(openCard(), 'The text gets the room', 'about 100 characters at 17, the size of a bubble. The whole text is on the phone', 'P', KR),
    cell(listCard({ right: '4m', text: 'May new products show up 5 min late?', opts: [[17, 2]], items: ['Reply', 'Later'], on: 0 }), 'The list takes the room', 'half the text is left', 'L', KL),
    cell(talkT(openCard({ l: '', m: '', r: '' }), 'Faster search, but new products five minutes late?', 'your reply'), 'It listens at once', 'the shortest way, if you can talk right now', 'T', ['away', 'sends', '']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:170px"></th><th>P · at hand</th><th>L · one list</th><th>T · talk</th></tr>
<tr><td><b>Yes to a permission</b></td><td class="yes">open, hold</td><td>open, step, press</td><td>open, speak, press, check</td></tr>
<tr><td><b>Room for the question</b></td><td class="yes">about 100 characters</td><td>about 45</td><td>about 55</td></tr>
<tr><td><b>In a quiet room, in a call</b></td><td class="yes">works</td><td class="yes">works</td><td>does not</td></tr>
<tr><td><b>Like the other questions</b></td><td class="yes">a hold, as in apps and updates</td><td>a third way to answer</td><td>like talking to the assistant</td></tr>
<tr><td><b>Who reads your words</b></td><td class="yes">only the agent</td><td class="yes">only the agent</td><td>a model first, then the agent</td></tr></table>
${rules(
    q('Decided: P.', 'The text is the reason to open the question, so it gets the screen. The two likeliest answers sit under the buttons, as on every other question of the shrimp. More than two answers become a list.'),
    q('The list is not lost:', 'it is how P shows a choice.'),
    q('Why not T:', 'it needs a quiet moment and a free voice, and a model between you and the agent. In P you talk only when the answer is a sentence, and your words go out as you said them.'),
  )}`,
};

// ================================================================================================
// 5 · ANSWERING, STEP BY STEP
// ================================================================================================
const DONEK = ['', '', ''];
const answer = {
  file: 'R12Answer', title: 'Answering, step by step', over: 'ROUND 12 · QUESTIONS · 5 · ANSWERING, P', h1: 'An answer goes out at once',
  sub: 'The decided way, press by press. A picked answer leaves the shrimp at once and cannot be undone. A spoken one is shown before you send it.',
  body: `${h2('Yes or no')}
${rows3([
    cell(permCard(), 'The question', 'for its first 0.4 s it takes no answer', '1 · OPENED', KP2),
    cell(permCard({ modes: ['off', 'hold'] }), 'Hold right', 'the pill fills from 0.3 s and is taken at 0.8 s. Letting go earlier does nothing', '2 · HOLD · 0.5 s', ['', '', 'held']),
    cell(permCard({ modes: ['off', 'chosen'] }), 'Out at once', 'the pill wears its check, and the answer is on its way (board 6)', '3 · 0.8 s', DONEK),
  ])}
${h2('A choice')}
${rows3([
    cell(dbCard(), 'Nothing is picked yet', 'so a second press on the middle button only goes back to the grid', '1 · OPENED', ['last', 'back', 'first']),
    cell(dbCard({ on: 1 }), 'Step, then take', 'right and left move, middle takes and sends. By touch: a tap picks a row, a second tap takes it', '2 · RIGHT, RIGHT', KL),
    cell(listCard({ right: '2m', text: A.db.head, items: ['Say it yourself', 'Later'], on: 0, pages: 2, page: 1 }), 'None of them', 'after the last option the list goes on with the other ways. A fourth option would stand here too', '3 · TWO MORE STEPS', KL),
  ])}
${h2('Several questions in one ask')}
${rows3([
    cell(dbCard({ right: '1 of 2', on: 1 }), 'One after the other', 'the agent asked two things at once. The byline of an opened question counts them', '1 · THE FIRST', KL),
    cell(listCard({ right: '2 of 2', text: 'What should move first?', items: ['Orders', 'Customers', 'Invoices'], on: 2, got: [0], pages: 2 }), 'More than one may be picked', 'middle sets or clears a check and nothing leaves yet', '2 · THE SECOND', ['up', 'checks it', 'down']),
    cell(listCard({ right: '2 of 2', text: 'What should move first?', items: ['Send 2', 'Say it yourself', 'Later'], on: 0, pages: 2, page: 1 }), 'The last one sends', 'the agent gets all its answers together. Go away before, and what you picked is kept', '3 · SEND', KL),
  ])}
${h2('A reply in your own words')}
${rows3([
    cell(openCard({ modes: ['off', 'hold'] }), 'Hold right: "Reply"', 'a spoken answer starts with a hold, so the microphone never opens by accident', '1 · THE QUESTION', ['', '', 'held']),
    cell(listenCard(mic(48), { head: 'Speed up the search' }), 'It listens', 'the card stays orange and no shrimp comes: you are talking to the agent, not to the assistant', '2 · SPEAK', ['Cancel', 'Done', 'Done']),
    cell(listenCard(waves(), { head: 'Speed up the search' }), 'Your voice', 'ends after 30 s, with the bar of round 8 from 25 s on', '3 · YOU SPEAK', ['Cancel', 'Done', 'Done']),
    cell(qcard({ right: 'you said', mark: null, text: HEARD, l: 'Again', m: 'more', r: 'Send' }), 'What it heard', 'word for word. Nothing has been sent', '4 · CHECK IT', ['hold: Again', 'more', 'hold: Send']),
    cell(qcard({ name: 'haushaltsbuch-import', right: 'you said', mark: null, text: HEARDDE, l: 'Again', m: 'more', r: 'Send' }), 'In German', 'the language you spoke. Nothing is translated or tidied up', '4 · IN GERMAN', ['hold: Again', 'more', 'hold: Send']),
    cell(listCard({ right: 'you said', mark: null, text: 'Five minutes is fine, but a sold-out …', opts: [[17, 2]], items: ['Say more', 'Fix on the phone', 'Throw it away'] }), 'A word is wrong', 'middle: add to it, correct it on the phone, or drop it', '4B · MORE', ['last', 'back', 'first']),
  ])}
${h2('Not now, and the first version')}
${rows3([
    cell(openCard({ modes: ['chosen', 'off'], right: '' }), '"Later"', 'quiet for 30 minutes, then orange again. If the agent went on meanwhile, it never comes back', 'HOLD LEFT', DONEK),
    cell(qcard({ right: '4m', task: A.open.task, text: OPENTEXT, l: 'Later', m: 'back', r: '' }), 'Read it, put it off', 'no answering from the shrimp yet. You answer at the computer, and the question goes by itself', 'THE FIRST VERSION', ['hold: Later', 'back', '']),
    cell(qcard({ right: '2m', task: A.db.task, text: A.db.head, opts: [[22, 2]], extra: small(DBS.slice(0, 2).join(' · ')).replace('<div style="', '<div style="margin-top:8px;') + small('or ' + DBS[2]), l: 'Later', m: 'back', r: '' }), 'A choice, to read', 'the options stand there as words. They become the list once the shrimp can answer', 'THE FIRST VERSION', ['hold: Later', 'back', '']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:240px">A press that was not meant</th><th>What happens</th></tr>
<tr><td><b>middle, twice</b></td><td>the question opens and closes again</td></tr>
<tr><td><b>a short left or right on a card</b></td><td>the previous or the next question; past the last one, the grid</td></tr>
<tr><td><b>a short press where a hold is asked</b></td><td>nothing is answered</td></tr>
<tr><td><b>a tap on "Allow"</b></td><td>nothing: a command is allowed by the whole hold only (proposed, as on the update questions)</td></tr>
<tr><td><b>a hold of Reply</b></td><td>the microphone opens; Cancel. Nothing is kept</td></tr>
<tr><td><b>a press begun before the question stood there</b></td><td>nothing: a card takes answers only after 0.4 s, and only from a press that began then</td></tr>
<tr><td><b>a brush of the glass</b></td><td>a flick turns to the next question. It never answers</td></tr></table>
${rules(
    q('By touch:', 'a tap on "Deny", "Later", "Reply", "Again" or "Send" counts, a tap on a row picks it and a second tap takes it, a flick up or down turns to the next or previous question.'),
    q('Left alone for a minute,', 'an opened question closes back into the grid. The question itself stays, orange, for as long as the agent asks. Words you spoke but did not send stay with it.'),
  )}`,
};

// ================================================================================================
// 6 · WHAT COMES AFTER
// ================================================================================================
const after = {
  file: 'R12After', title: 'What comes after', over: 'ROUND 12 · QUESTIONS · 6 · AFTER THE ANSWER', h1: 'On its way, taken, or not delivered',
  sub: 'An answer is only done when the agent has it. The screen says which of the two it is, and says it plainly when it did not work.',
  body: `${h2('It worked')}
${rows3([
    cell(said({ mark: null, text: 'SQLite', line: 'On its way', right: 'now' }), 'On its way', 'the shrimp has sent it, the agent has not taken it yet. Usually under a second, so you hardly see it', '1 · SENT'),
    cell(said({ text: 'SQLite', line: 'webshop has it', right: 'now' }), 'Taken', 'a check, only once the agent really has it. For one second', '2 · DELIVERED'),
    cell(gCalm([A.login, A.notes, { ...A.db, st: 'working', time: 'now', head: 'Rework the checkout' }, A.mig, A.old], 2), 'The agent goes on', 'the grid is black again and the agent works on what it was doing', '3 · IT GOES ON'),
  ])}
${h2('The next question')}
${rows3([
    cell(said({ text: 'Allow', line: 'webshop has it', right: 'now' }), 'One is done', 'two other agents of the project still ask', '1 · DELIVERED'),
    cell(openCard(), 'The next one comes by itself', 'after that second. It takes no answer for its first 0.4 s, so a thumb still on the button answers nothing', '2 · ONE SECOND LATER', KR),
    cell(gB([A.open, A.db, { ...A.perm, st: 'working', head: 'Update the packages' }, A.login, A.notes]), 'Enough for now', 'middle leads back to the grid', '3 · MIDDLE', KG),
  ])}
${h2('You answered at the computer')}
${rows3([
    cell(gCalm([A.login, A.notes, { ...A.db, st: 'working', time: 'now', head: 'Rework the checkout' }, A.mig, A.old], 2), 'The question is simply gone', 'the agent reports that it works again. No message, nothing to press', 'ON THE GRID'),
    cell(said({ mark: null, text: 'It went on', line: 'Nothing left to answer' }), 'While you were reading', 'two seconds, then the next question or the grid, so the card does not vanish under your eyes', 'WHILE IT IS OPEN', ['', '', '']),
    cell(said({ mark: null, text: 'It went on', line: 'Your words were not sent' }), 'While you were speaking', 'it says so. The first answer counts, always', 'WHILE IT LISTENS', ['', '', '']),
  ])}
${h2('It did not get there')}
${rows3([
    cell(qcard({ mark: 'warn', right: 'now', text: 'Not delivered. The agent did not take your answer.', l: 'Later', m: 'back', r: 'Again', opts: [[22, 4]] }), 'The agent did not take it', 'after 10 s. Still orange, because it still asks. Your answer is kept for "Again"', 'NOBODY TOOK IT', ['hold: Later', 'back', 'hold: Again']),
    cell(said({ mark: 'cross', text: 'The session has ended', line: 'Your reply is on the phone' }), 'It is gone', 'a spoken reply is not lost: it stands in the phone app to copy', 'SESSION CLOSED', ['', '', '']),
    cell(gB([A.db, A.login, A.notes, A.mig, A.old]).replace('2m', '1d'), 'Nobody answered', 'a question has no time limit. It stands there until it is answered or the agent goes on', 'A DAY LATER', KG),
  ])}
${rules(
    q('The check means delivered,', 'never "I pressed the button". Today\'s "got it" comes from the press; for an agent that would be a promise the shrimp cannot keep.'),
    q('An integration that cannot say "taken"', 'shows "Sent" without a check, and the next sign of life from the agent settles it.'),
    q('Nothing is sent twice by itself.', '"Again" is yours to press.'),
  )}`,
};

// ================================================================================================
// 7 · THE PHONE
// ================================================================================================
const PVARS = `--bg:${W};--bg2:#E9E3DA;--fg:#000;--dim:${DIMW};--off:#B4AEA6;--inv:#000;--oninv:${W}`;
const askPane = (name, text, sub) => `<div class="p-pane p-need" style="height:142px;border-bottom:2px solid #000">${pcol(`<div style="display:flex;align-items:center;gap:8px;height:22px">${kicon('agent', 22, K, O)}<div style="font-size:15px;line-height:20px;font-weight:600;flex:1">${name}</div></div><div class="p-n" style="margin-top:8px;font-size:25px;line-height:28px;white-space:normal">${text}</div>${sub ? `<div class="p-d" style="margin-top:4px">${sub}</div>` : ''}`)}<div class="p-disc fill" style="width:48px;height:48px;border-radius:24px">${ic('arrow', 24, O)}</div></div>`;
const phHome = phone({
  kind: 'home', name: 'Home hub', right: 'Connected', head: 'Needs you', strip: false,
  body: `${askPane('webshop', 'Delete the old build folder?', '2 more questions')}${askPane('haushaltsbuch-import', 'Doppelte Buchungen zusammenführen?', '')}${shrimpPane(gB(THREE), 'Desk', 'On your desk', 'Asks: webshop')}${sec('', 'app', W, 'Apps', '1 on · 1 paused')}`,
});
const KEYB = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#000" stroke-width="2.4" stroke-linecap="round"><rect x="2.5" y="5.5" width="19" height="13" rx="3"/><path d="M7 10v.01M11 10v.01M15 10v.01M8 14.5h8"/></svg>`;
const para = (t) => `<div style="font-size:18px;line-height:25px;font-weight:500">${t}</div>`;
const phQ = phone({
  need: true, kind: 'agent', name: 'webshop', right: '4m', head: 'How fresh must<br>the results be?',
  body: `<div style="${PVARS};background:var(--bg);color:var(--fg);padding:20px 28px;flex:1;min-height:0;display:flex;flex-direction:column;gap:12px;overflow:hidden"><div class="p-lab">SPEED UP THE SEARCH · THE AGENT'S WORDS</div>${para('I measured where the time goes. Nine tenths of it is the stock lookup, which runs for every single result.')}${para('I can keep a copy of the stock and refresh it every five minutes. The search is then about ten times faster, but a new product shows up to five minutes late.')}${para('The other way is to ask the stock service for all results at once. That is exact, and about twice as fast as today.')}${para('Is five minutes all right for you, or does it have to be exact? If it has to be exact, I would start with the product page, because that is where people notice it first.')}${para('Nothing has been changed so far.')}</div>`,
  keys: `<div class="p-key" style="min-width:52px">${KEYB}</div><div class="p-key line" style="padding:0 18px">Later</div><div class="p-key fill" style="padding:0 20px">Talk</div>`,
});
const phHeard = phone({
  need: true, kind: 'agent', name: 'webshop', right: 'your reply', head: 'You said',
  body: `<div style="${PVARS};background:var(--bg);color:var(--fg);padding:22px 28px;flex:none;display:flex;flex-direction:column;gap:16px"><div style="font-size:24px;line-height:31px;font-weight:600">Five minutes is fine, but a <span style="border-bottom:3px solid ${O}">sold-out</span> product has to disappear at once.</div><div class="p-d">Tap a word to fix it.</div></div>
<div style="padding:20px 28px 0" class="p-d">It goes to this agent exactly as it stands here.</div>`,
  keys: '<div class="p-key line">Again</div><div class="p-key fill">Send</div>',
});
const optRow = (t, d, on) => `<div class="p-pane" style="${PVARS};background:${on ? '#E9E3DA' : W};height:92px;border-bottom:2px solid #DDD7CF">${pcol(`<div class="p-n" style="font-size:22px;line-height:27px">${t}</div><div class="p-d" style="font-size:15px;line-height:19px">${d}</div>`)}${on ? ic('check', 26, '#000', 3) : ''}</div>`;
const phChoice = phone({
  need: true, kind: 'agent', name: 'webshop', right: '1 of 2 · 2m', head: 'Which database<br>for the orders?',
  body: `${optRow('PostgreSQL', 'A server of its own. Grows with the shop.')}${optRow('SQLite', 'One file, nothing to run. Enough for one shop.', true)}${optRow('Keep the files', 'No change. Reports stay slow.')}<div class="p-pane" style="height:64px"><div class="p-t">Say or type something else</div></div>`,
  keys: '<div class="p-key line">Later</div><div class="p-key fill">SQLite</div>',
});
const phBatch = phone({
  need: true, kind: 'agent', name: 'webshop', right: '2 of 2 · 2m', head: 'What should<br>move first?',
  body: `${optRow('Orders', 'About 4,000 rows. Ten minutes.', true)}${optRow('Customers', 'Small, but the sign-in must stop.')}${optRow('Invoices', 'Only ever read, so nothing can break.', true)}<div class="p-pane" style="height:64px"><div class="p-t">Say or type something else</div></div>`,
  keys: '<div class="p-key line">Later</div><div class="p-key fill">Send 2</div>',
});
const phGone = phone({
  kind: 'home', name: 'Home hub', right: 'Connected', head: 'Needs you', strip: false,
  body: `${askPane('webshop', 'Which database for the orders?', '')}${pane('', 168, pcol('<div class="p-lab">NOT SENT · 2 MIN AGO</div><div class="p-t" style="margin-top:6px">"Five minutes is fine, but a sold-out product has to disappear at once."</div><div class="p-d" style="margin-top:4px">The session has ended. Copy it, or drop it.</div>'), 'border-bottom:2px solid #000')}${shrimpPane(gB(ONE), 'Desk', 'On your desk', 'Asks: webshop')}`,
});
const phoneBoard = {
  file: 'R12Phone', title: 'The same question on the phone', over: 'ROUND 12 · QUESTIONS · 7 · THE PHONE APP', h1: 'The whole text is on the phone',
  sub: 'The shrimp has the short text, the phone has all of it. Drawn in the app\'s own language and in round 11\'s shape (talking in the app arrives with it). Phones are drawn at 62 %.',
  body: `${h2('Reading and answering')}
${prows([
    pcell(phHome, '1 · HOME', 'One pane per project', 'the oldest question, and how many more. Nothing piles up here either'),
    pcell(phQ, '2 · THE QUESTION', 'All of it', 'the agent\'s own words, to scroll through. Tap "Talk" and speak, type, or later'),
    pcell(phHeard, '3 · WHAT IT HEARD', 'Shown before it goes', 'the same step as on the shrimp, and here a word can be fixed'),
  ])}
${h2('The other cases')}
${prows([
    pcell(phChoice, 'A CHOICE', 'With the explanations', 'the shrimp has room for the names only. Tap one, then the key says which one it sends'),
    pcell(phBatch, 'THE SECOND QUESTION', 'Several in one ask', 'one after the other, as on the shrimp. Where more than one may be picked, the key counts them'),
    pcell(phGone, 'NOT SENT', 'Words are not lost', 'a reply that could not be delivered stays here, only on this hub, until you drop it'),
  ])}
${rules(
    q('Whichever answers first counts.', 'The shrimp, the phone and the computer show the same question. Once it is answered, it goes from all of them.'),
    q('The long text leaves the session only to your hub,', 'and from there to your phone, over the encrypted link. If the hub shortens it for the shrimp, the small model your hub already uses reads it too. A notification says no more than it does today.'),
  )}`,
};

// ================================================================================================
// 8 · AT THE REAL SIZE
// ================================================================================================
const MM = 96 / 25.4, REAL = 38.8 * MM; // the panel: 480 px on 38.8 mm
const real = (frame, cap) => `<div style="width:${Math.round(REAL + 22)}px"><div style="width:${REAL}px;height:${REAL}px;margin:10px"><div style="zoom:${(REAL / 240).toFixed(4)}">${frame}</div></div><div class="cap" style="font-size:12px;line-height:16px;margin-top:14px">${cap}</div></div>`;
const reals = (cells) => `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:30px 20px">${cells.join('')}</div>`;
const ruler = `<div style="display:flex;align-items:center;gap:14px"><div style="width:${REAL}px;height:10px;background:#111"></div><div class="q">This bar is 38.8 mm long on a real desk, as wide as the panel. Zoom the picture until a ruler agrees, then look at it from 60 cm.</div></div>`;
const trueBoard = {
  file: 'R12True', title: 'At the real size', over: 'ROUND 12 · QUESTIONS · 8 · LEGIBILITY', h1: 'As small as it really is',
  sub: 'Every other board shows the panel\'s 480 × 480 pixels, enlarged. Here the same frames have the size they have on the desk.',
  body: `${ruler}
${reals([
    real(gB(ONE), 'One of five asks'), real(gB(THREE), 'Three ask'), real(gB(GERMAN), 'German'), real(dev(stack(gBin(THREE), gBin(GERMAN, 119, 'bottom'))), 'Two projects'),
    real(dev(stack(gBin(THREE), P(pasta2, 119, 'bottom'))), 'Beside a timer'), real(dev(stack(gBin(THREE, 78.67), gBin(GERMAN, 78.67, 'x'), gLine(quiet(GARDEN), 78.67, 'calm', 'bottom'))), 'Three projects, two ask'), real(gB(twelve), 'Twelve'), real(gA(THREE), 'A, the way back'),
    real(permCard(), 'A permission'), real(dbCard({ on: 1 }), 'A choice'), real(openCard(), 'A long question'), real(qcard({ name: 'haushaltsbuch-import', right: '1m', task: A.de.task, text: DETEXT, l: 'Later', m: 'back', r: 'Reply' }), 'A long question, German'),
  ])}
${rules(
    q('At 60 cm:', 'the headline of the grid (28) is read in passing. The question in a half or a third and the long text (17) are read when you lean in. The line of 14 needs you closer.'),
    q('To be tried on the panel:', 'whether the two colours read as one widget, and whether the second dark tone under the roster is seen at all on a dim screen.'),
  )}`,
};

// ================================================================================================
const CSS12 = `${R.R10CSS}`;
const HEIGHTS = { R12Grid: 2243, R12Moments: 2720, R12Share: 2452, R12Open: 2150, R12Answer: 3654, R12After: 2394, R12Phone: 1920, R12True: 1096 };
if (process.env.R12_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R12_HEIGHTS));
const all = [gridBoard, moments, share, openBoard, answer, after, phoneBoard, trueBoard];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file] ?? 6000, b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${CSS12}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
