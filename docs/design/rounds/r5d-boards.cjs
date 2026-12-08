// Writes the boards that follow the user's picks of the grid and overlay round into boards/:
// R5d*.dc.html. The picks: G2 (hero and roster) and O3 (the stage), the latter as a "shrimp
// popup" that ranks above an ask. Drawn here: what the roster does with more entities than fit,
// the popup with the shrimp lower and a tail only when it speaks, an ask that arrives during a
// popup, the popup beside the toast, and a double press of the middle button for talking. See
// round-5-grid-overlay.md ("Decided"). Built from r5c-boards.cjs. Usage: node r5d-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { measure, content, P, badge, docsAsk, pasta, toast, cellB, q } = B;
const C = require('./r5c-boards.cjs');
const { QUIET, AGENTS, eicon, lead, bar, cellOf, asWidget, g2, over, ashrimp, at, say, level, dots, TEXT1, TEXT3, ANSWER, calm, asking, peeked } = C;
const OUT = path.join(__dirname, 'boards');

// ================================================================================================
// G2 · MORE ENTITIES THAN FIT
// ================================================================================================
// Forty agents: the round's twelve, then twenty-eight more, mostly at work or quiet.
const MORE = ['auth', 'gateway', 'worker', 'cron', 'mailer', 'ingest', 'reports', 'admin', 'landing', 'blog', 'tokens', 'schema', 'bench', 'deploy', 'backup', 'metrics', 'cli', 'sdk', 'ios', 'android', 'cache', 'queue', 'notes', 'export', 'import', 'audit', 'theme', 'sync'];
const MORE_ST = { 3: 'done', 6: 'idle', 9: 'idle', 13: 'done', 15: 'idle', 19: 'idle', 22: 'done', 25: 'idle' };
const TEXT = { working: 'Running the tests', done: 'Tests pass', idle: 'Idle' };
const FORTY = [...AGENTS, ...MORE.map((name, i) => { const st = MORE_ST[i] ?? 'working'; return { name, st, text: TEXT[st], kind: 'agent', time: `${3 + i}m` }; })];
// Who gives up its place: whoever needs you least (quiet, then at work, then done), the newest
// first. An entity that asks or failed is never folded away.
const RANK = { asks: 4, failed: 3, warn: 3, done: 2, working: 1, on: 1, idle: 0, off: 0 };
const fold = (list, places) => {
  if (list.length <= places) return { keep: list, gone: [] };
  const order = list.map((e, i) => ({ e, i })).sort((a, b) => RANK[a.e.st] - RANK[b.e.st] || b.i - a.i);
  const out = new Set(order.slice(0, list.length - places).map((o) => o.i));
  return { keep: list.filter((_, i) => !out.has(i)), gone: list.filter((_, i) => out.has(i)) };
};
const grid6 = (cells) => `<div style="display:grid;grid-template-columns:repeat(6,30px);row-gap:5px;justify-items:center">${cells.join('')}</div>`;
const icons = (list, hero) => list.map((e) => cellOf(eicon(e, 22), e === hero));
const num = (t, on, c = DIM) => cellOf(`<div style="height:22px;display:flex;align-items:center;font:600 14px/18px 'Space Grotesk',sans-serif;letter-spacing:-0.02em;color:${c};white-space:nowrap">${t}</div>`, on);
const head = (hero, size, h) => content(asWidget(hero), size, h).html;

// A · the last place is a count. The roster keeps its three rows (two in a half).
const wayA = {
  key: 'A', name: '+N in the last place',
  full: (list, hero = list[lead(list)]) => { const f = fold(list, 17); return `${head(hero, 'half', 87)}<div style="height:16px"></div>${grid6([...icons(f.keep, hero), num(`+${f.gone.length}`, f.gone.includes(hero))])}`; },
  half: (list, hero = list[lead(list)]) => { const f = fold(list, 11); return `${head(hero, 'strip', 26)}<div style="height:9px"></div>${grid6([...icons(f.keep, hero), num(`+${f.gone.length}`, false)])}`; },
};
// B · only what stands out keeps its icon; everyone at work or quiet is one icon with a number.
const group = (st, n) => `<div style="grid-column:span 2;display:flex;flex-direction:column;align-items:flex-start;padding-left:4px;box-sizing:border-box;width:60px"><div style="display:flex;align-items:center;gap:5px;height:22px">${eicon({ kind: 'agent', st }, 22)}<div style="font:600 14px/18px 'Space Grotesk',sans-serif;color:${st === 'idle' ? DIM : W}">${n}</div></div>${bar(false)}</div>`;
const wayB = {
  key: 'B', name: 'Counts by state',
  cells: (list, hero) => { const out = list.filter((e) => RANK[e.st] >= 2), n = (st) => list.filter((e) => e.st === st).length; return grid6([...icons(out, hero), group('working', n('working')), ...(n('idle') ? [group('idle', n('idle'))] : [])]); },
  full: (list, hero = list[lead(list)]) => `${head(hero, 'half', 87)}<div style="height:16px"></div>${wayB.cells(list, hero)}`,
  half: (list, hero = list[lead(list)]) => `${head(hero, 'strip', 26)}<div style="height:9px"></div>${wayB.cells(list, hero)}`,
};
// C · two roster rows and a line of text that counts.
const line = (list, shown) => `<div style="display:flex;justify-content:space-between;margin-top:5px"><div class="tm" style="color:${DIM}">${list.length} agents</div><div class="tm" style="color:${DIM}">${list.length - shown} not shown</div></div>`;
const wayC = {
  key: 'C', name: 'A line that counts',
  full: (list, hero = list[lead(list)]) => { const f = fold(list, 12); return `${head(hero, 'half', 87)}<div style="height:14px"></div>${grid6(icons(f.keep, hero))}${line(list, 12)}`; },
  half: (list, hero = list[lead(list)]) => { const f = fold(list, 6); return `${head(hero, 'strip', 26)}<div style="height:7px"></div>${grid6(icons(f.keep, hero))}${line(list, 6)}`; },
};
const WAYS = [wayA, wayB, wayC];
const gFull = (html) => dev(`<div class="full">${html}</div>`, 'calm');
const gHalf = (html, other) => dev(stack(`<div class="pane" style="background:#000;color:${W};height:119px;padding-top:8px">${html}</div>`, other));
const count = (list, marks) => `<div class="r" style="background:#000;color:${W};height:78px"><div style="display:flex;align-items:center;gap:9px">${eicon({ kind: 'agent', st: 'working' }, 22)}<div class="nm">${list.length} agents</div></div><div style="display:flex;align-items:center;gap:6px">${marks.map(([m, n]) => `<div style="display:flex;align-items:center;gap:1px">${badge(m, 14, 'calm')}<div class="v" style="font-size:15px;letter-spacing:-0.01em">${n}</div></div>`).join('')}</div></div>`;
const WAY_NOTE = {
  A: { 19: 'seventeen icons and "+2": the two quietest agents gave up their place', 25: '"+8"; everyone who asks, failed or is done still has an icon', 40: '"+23": the roster never grows past three rows', half: 'eleven icons and "+14" in the two rows a half has' },
  B: { 19: 'the six that stand out keep an icon; everyone at work is one icon with a number, everyone quiet another', 25: 'the same roster, larger numbers: one row and a half', 40: 'still two rows: this form has no upper limit', half: 'fits a half with room to spare' },
  C: { 19: 'twelve icons, then a line of 14: the count and how many have no icon', 25: 'the headline keeps its 28; "13 not shown"', 40: 'the same picture with another number', half: 'one roster row and the line: six icons of twenty-five' },
};
const N = [19, 25, 40];
const overflow = {
  file: 'R5dGridOverflow', title: 'G2: more entities than fit', w: 920, over: 'ROUND 5 · THE GRID · G2 CHOSEN · OVERFLOW', h1: 'More agents than the roster holds',
  sub: 'G2 is drawn to eighteen entities: three roster rows of six under the hero. Three ways to say that more are running, each at 19, 25 and 40 agents and in a half pane. Type and icons are the Headline base\'s: icons of 22 with the 12 badge, text of 14 and 15.',
  body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${WAYS.map((d) => N.map((n, i) => cellB(gFull(d.full(FORTY.slice(0, n))), `${d.key} · ${n} agents`, WAY_NOTE[d.key][n], i === 0 ? `${d.key} · ${d.name.toUpperCase()}` : `${n} AGENTS`)).join('\n')).join('\n')}
${WAYS.map((d, i) => cellB(gHalf(d.half(FORTY.slice(0, 25)), P(docsAsk, 119, 'bottom')), `${d.key} · 25 in a half`, WAY_NOTE[d.key].half, i === 0 ? 'IN A HALF PANE, BESIDE THE ASK' : `${d.key} · IN A HALF PANE`)).join('\n')}
${cellB(gFull(wayA.full(FORTY.slice(0, 25), FORTY[23])), 'A · stepping past the last icon', 'right goes on through the agents without an icon: the bar sits under "+8" and the hero shows each of them in turn; past the last one the press goes on to the next widget', 'A · THE BUTTONS')}
${cellB(gFull(g2.full(FORTY.slice(0, 18))), 'Eighteen', 'the last count that fits: every agent has its icon and there is no number', 'A · JUST FITS')}
${cellB(dev(stack(P(pasta('calm'), 80, 'top'), count(FORTY, [['ask', 1], ['cross', 1], ['check', 6]]), P({ ...docsAsk }, 78, 'bottom'))), 'Below a half', 'nothing to solve: a third or less is the one-line form already, a count and a badge with a number per state that matters', 'IN A THIRD')}
</div>
<div class="rules">
${q('Who gives up its place:', 'whoever needs you least. Quiet agents first, then those at work, then those that are done; among equals the newest. An agent that asks or failed always has an icon, in all three ways.')}
${q('A · +N in the last place:', 'the eighteenth place (the twelfth in a half) holds "+N" in the 14 of the time, in the dim colour. One breakpoint, no new row, and the roster stays "one icon per agent" for as long as it can. <b>Recommended.</b>')}
${q('B · Counts by state:', 'only what stands out (asks, failed, done) keeps an icon; everyone at work is one icon with a number, everyone quiet another. It never runs out of room, but from nineteen on an agent at work can no longer be pointed at, and the roster changes its shape at the breakpoint.')}
${q('C · A line that counts:', 'two rows and a line of text. The headline keeps its 28 and the words are the clearest, but a third of the icons go as soon as the nineteenth agent arrives.')}
${q('When a folded agent changes:', 'it takes a place (asks, failed, done) and the quietest shown one folds instead; the number stays. The hero changes as always: it is whoever changed last.')}
</div>`,
};

// ================================================================================================
// O3 · THE SHRIMP POPUP
// ================================================================================================
// The popup: O3 with the shrimp `drop` units lower than on R5cOver3Stage. The bubble follows it
// down. A tail only when the shrimp speaks.
const bub = (c, bottom, { tail = true, waiting = false, centre = 120 } = {}) => {
  const w = Math.round(c.w) + 32, h = c.h + 22, left = Math.round(centre - w / 2), d = 'M2 0H22L12 16Z', tx = 108 - left;
  return at(`left:${left}px;bottom:${bottom}px;width:${w}px;height:${h}px`, `${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}" fill="${W}" stroke="#000" stroke-width="6" stroke-linejoin="round"/></svg>` : ''}
<div style="position:absolute;inset:0;background:${W};color:#000;border-radius:${Math.min(20, h / 2)}px;box-shadow:0 0 0 3px #000;display:flex;align-items:center;justify-content:center;font:600 17px/21px 'Space Grotesk',sans-serif;white-space:nowrap">${c.html}</div>
${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}V-4H2Z" fill="${W}"/></svg>` : ''}${waiting ? waitMark(w - 13, h - 11) : ''}`);
};
// "An ask is waiting": the system's question badge, at 20, on the bubble's corner, ringed in black.
const waitMark = (x, y) => `<svg viewBox="0 0 48 48" width="20" height="20" style="position:absolute;left:${x}px;bottom:${y}px;border-radius:50%;box-shadow:0 0 0 3px #000" role="img" aria-label="An ask is waiting"><circle cx="24" cy="24" r="24" fill="${O}"/><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 37v.01" fill="none" stroke="${K}" stroke-width="5.5" stroke-linecap="round"/></svg>`;
const WIDTH = 176;
const stage = (drop) => {
  const shrimp = (mode, rise = 1) => at(`left:70px;bottom:${Math.round(-24 - drop - (96 - drop) * (1 - rise))}px`, ashrimp(mode, 112));
  return {
    drop, shrimp,
    speak: (scene, text, opt) => over(scene, `${shrimp('talk')}${bub(say(text, WIDTH), 84 - drop, opt)}`),
    listen: (scene, opt) => over(scene, `${shrimp('listen')}${bub(level, 84 - drop, { tail: false, ...opt })}`),
    think: (scene) => over(scene, `${shrimp('think')}${bub(dots, 84 - drop, { tail: false })}`),
  };
};
const DROPS = [0, 12, 22, 30], PICK = 22, pop = stage(PICK);
const UP = (d) => 59 - d; // units of the shrimp above the bottom edge
const heights = {
  file: 'R5dStageHeights', title: 'The popup: how far the shrimp comes up', w: 1232, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · THE SHRIMP\'S HEIGHT', h1: 'How far the shrimp comes up',
  sub: 'The user\'s change to O3: the shrimp sits further down, so less of it shows above the bottom edge. The original and three lower places, with one line, with three lines, and listening. The bubble moves down with the shrimp, so a lower shrimp also gives back screen.',
  body: `<div class="wide" style="grid-template-columns:repeat(4,240px);justify-content:space-between;padding:0 20px">
${DROPS.map((d) => cellB(stage(d).speak(calm, TEXT1), d ? `${d} lower` : 'As drawn', `${UP(d)} units of the shrimp above the edge; ${d === 0 ? 'the whole ring shows' : d === 12 ? 'the ring is cut below its middle' : d === 22 ? 'the head and the back: the eye is 14 above the edge' : 'the eye just clears the edge; lower and it is gone'}`, d === 0 ? 'THE ORIGINAL (R5cOver3Stage)' : d === PICK ? `${d} LOWER · RECOMMENDED` : `${d} LOWER`)).join('\n')}
${DROPS.map((d) => cellB(stage(d).speak(calm, TEXT3), 'Three lines', `the bubble's top is ${71 + d} units from the top edge${d === 0 ? ': the byline is all that is left of the scene' : d === PICK ? ': the byline and the top of the hero stay' : ''}`)).join('\n')}
${DROPS.map((d) => cellB(stage(d).listen(calm), 'Listening', d === 0 ? 'no tail: the shrimp is not the one talking' : `the same, ${d} lower`)).join('\n')}
</div>
<div class="rules">
${q('Recommended: 22 lower.', 'A third of the shrimp (37 of 112 units) is above the edge: the head, the eye and the curve of the back. It still reads as the shrimp looking up, the moving box shrinks from 112 × 96 to 112 × 74 units, and a three-line bubble leaves 93 units of the scene instead of 71.')}
${q('The lower limit is the eye.', 'At 30 lower its rim touches the edge. Without the eye the shape is an orange arc and no longer a character.')}
${q('The bubble keeps its distance', 'to the shrimp (the tail ends 19 units above its back), so it moves down by the same amount in every state, with or without the tail.')}
</div>`,
};

const split2 = dev(stack(P(pasta('calm'), 119, 'top'), P(docsAsk, 119, 'bottom')));
const revised = {
  file: 'R5dStage', title: 'The shrimp popup', w: 720, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · REVISED', h1: 'The shrimp popup',
  sub: 'O3 with the user\'s two changes: the shrimp 22 units lower, and a tail on the bubble only when the shrimp is the one speaking. The dim at half, the dim as a cut and the timing are as on R5cOver3Stage.',
  body: `<div class="grid">
${cellB(pop.speak(calm, TEXT1), 'The shrimp speaks', 'a tail, straight down to the shrimp: these are its words. 4 s for one line', 'SPEAKING · A TAIL')}
${cellB(pop.speak(calm, TEXT3), 'Three lines', 'the longest message, 7 s. The byline and the top of the hero stay in view', 'SPEAKING · A TAIL')}
${cellB(pop.listen(calm), 'Listening', 'the level is your voice, not the shrimp\'s: the bubble has no tail and the shrimp looks up with a wide eye', 'LISTENING · NO TAIL')}
${cellB(pop.think(calm), 'Thinking', 'nobody speaks: no tail. The dots stay in the bubble\'s place and the shrimp blows bubbles', 'THINKING · NO TAIL')}
${cellB(pop.speak(calm, ANSWER), 'The answer', 'the shrimp speaks again and the tail comes back: the one change between thinking and answering, besides the words', 'ANSWERING · A TAIL')}
${cellB(over(calm, pop.shrimp('talk', 0.75)), 'Rising and sinking', 'the same 640 ms; the box that moves is 112 × 74 units, 14 % of the screen (19 % before)', 'ARRIVING AND LEAVING')}
${cellB(pop.speak(asking, TEXT1), 'Over an ask that is already there', 'the ask dims and waits: the popup ranks above it. One press sends the popup away, the next one answers', 'OVER AN ASK')}
${cellB(pop.speak(split2, TEXT1), 'Over a split', 'two panes underneath, both dimmed; the shrimp covers the lower one\'s buttons for as long as it is up', 'OVER A SPLIT')}
</div>
<div class="rules">
${q('The tail', 'says whose words are in the bubble. Speaking and answering: a tail to the shrimp. Listening and thinking: none. The bubble does not move between the four, so a voice moment is one bubble whose content changes.')}
${q('Its own element.', 'The popup is a part of the design system beside the widget, the peek and the toast, owned by the OS. It is used for a voice moment and for the assistant\'s <b>say</b>, sparingly.')}
${q('It ranks above an ask.', 'While it shows, presses go to it, and what arrives underneath waits (see R5dStageAsk).')}
</div>`,
};

const askWaits = {
  file: 'R5dStageAsk', title: 'An ask arrives during the popup', w: 920, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · AN ASK DURING IT', h1: 'An ask arrives during the popup',
  sub: 'The popup ranks above an ask, so the ask waits: it does not clear the popup and it does not peek underneath it. Two ways to hint that something is waiting, then what the screen does when the popup leaves.',
  body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${cellB(pop.speak(calm, TEXT3), 'The popup is up', 'three lines: it stays 7 s', '1 · BEFORE')}
${cellB(pop.speak(calm, TEXT3), 'A · no hint', 'the ask has arrived and nothing shows. Calm, but for up to 7 s the device hides that it needs you', '2A · THE ASK ARRIVES: NO HINT')}
${cellB(pop.speak(calm, TEXT3, { waiting: true }), 'B · a badge on the bubble', 'the system\'s question badge, at 20 and in full orange, on the bubble\'s corner: something is waiting behind this', '2B · A BADGE (RECOMMENDED)')}
${cellB(over(calm, pop.shrimp('talk', 0.75)), 'The popup leaves', 'when its time is up, or at once on any press: the bubble cuts and takes the badge along, the shrimp sinks (640 ms)', '3 · LEAVING')}
${cellB(peeked, 'The ask peeks', 'the scene is back at full colour and the ask arrives the way an ask always does: a strip rises from the bottom edge. Its time counts from when it was asked', '4 · THE ASK, AS ALWAYS')}
${cellB(split2, 'It settles', 'after 2 s into the split. From here nothing differs from an ask that arrived on a quiet screen', '5 · SETTLED')}
${cellB(pop.listen(calm, { waiting: true }), 'While you talk', 'the same badge on the listening bubble. Talking is not cut off; the ask is there when you are done', 'IN A VOICE MOMENT')}
${cellB(pop.speak(calm, TEXT1, { waiting: true }), 'On one line', 'the badge sits on the corner at every bubble size', 'THE BADGE')}
${cellB(pop.speak(asking, TEXT1), 'An ask that was already there', 'needs no badge: its dimmed orange pane is in view round the bubble', 'NO BADGE NEEDED')}
</div>
<div class="rules">
${q('Recommended: B.', 'An ask is the one thing the device exists for; hiding one for up to 7 s without a sign is the wrong kind of calm. The badge is the system\'s own (the question on an orange disc), is one opaque disc of 20 units and leaves with the bubble.')}
${q('Nothing plays underneath.', 'The scene under a popup keeps running (a timer counts), but arrivals wait: no peek rises behind the bubble, where its two seconds would be spent unseen. When the popup is gone they arrive in the order they came, the ask first.')}
${q('A press', 'during the popup sends it away and is used up, as before. So the quickest way to the waiting ask is any button: the popup leaves, the ask peeks.')}
${q('Only an ask gets the badge.', 'A notice or a new calm widget waits without a sign.')}
</div>`,
};

const vs = {
  file: 'R5dToastPopup', title: 'The toast and the popup', w: 720, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · TOAST AND POPUP', h1: 'The toast and the popup',
  sub: 'Two separate things. The popup does not replace or restyle the toast: the toast stays as it is on R5bMoments, and the popup is a new, rarer element that ranks above it.',
  body: `<div class="grid">
${cellB(toast, 'The toast', 'a remark in passing: something the assistant mentions that you may read or miss', 'THE TOAST · AS IT IS')}
${cellB(pop.speak(calm, TEXT1), 'The popup', 'the assistant turns to you: a voice moment, or the rare thing that should not be missed and is not a question', 'THE SHRIMP POPUP · NEW')}
${cellB(peeked, 'An ask arrives: the toast gives way', 'the toast leaves and the ask peeks at once; needing you beats a remark', 'AGAINST AN ASK')}
${cellB(pop.speak(calm, TEXT1, { waiting: true }), 'An ask arrives: the popup stays', 'the ask waits behind it (the badge) and peeks when the popup has left', 'AGAINST AN ASK')}
</div>
<table class="t"><tr><th></th><th>Toast</th><th>Shrimp popup</th></tr>
<tr><td><b>Used when</b></td><td>a remark in passing</td><td>a voice moment; a <b>say</b> that should not be missed</td></tr>
<tr><td><b>The layout</b></td><td>makes room: a pane of 96 rises like a peek</td><td>does not move: a layer over it</td></tr>
<tr><td><b>The rest of the screen</b></td><td>stays lit and live</td><td>dimmed to half (a cut)</td></tr>
<tr><td><b>The shrimp</b></td><td>leans in from the lower left, 84</td><td>rises in the middle, 112, a third above the edge</td></tr>
<tr><td><b>Against an ask</b></td><td>the ask wins: the toast leaves</td><td>the popup wins: the ask waits</td></tr>
<tr><td><b>Buttons</b></td><td>go to the layout</td><td>go to the popup: any press sends it away</td></tr>
<tr><td><b>How often</b></td><td>whenever the assistant has a remark</td><td>rarely: every one hides the screen for 4 to 7 s</td></tr>
<tr><td><b>State of the design</b></td><td>the first idea of the refined round, not designed further</td><td>chosen (O3), revised here</td></tr></table>
<div class="rules">
${q('If both are due,', 'the popup shows and the toast waits for it to leave, like any other arrival.')}
${q('The toast is untouched by this round.', 'What was open about it stays open: how long it stays, whether a button dismisses it, whether it may carry one action.')}
</div>`,
};

// ================================================================================================
// TALKING: A DOUBLE PRESS OF THE MIDDLE BUTTON
// ================================================================================================
// Time runs left to right. Upper lane: the middle button, dark while it is down. Lower lane: what
// the device does. Marks above: when something happens.
const PX = 210, AX = 66, T_MAX = 2.5, x = (t) => AX + t * PX;
const RED = '#B23A0A';
const lane = (title, o) => {
  const downs = o.downs.map(([a, b]) => `<rect x="${x(a)}" y="34" width="${(b - a) * PX}" height="18" rx="4" fill="#161616"/>`).join('');
  const segs = (o.segs ?? []).map(([a, b, fill, ink, lab, dash]) => `<rect x="${x(a) + 0.5}" y="57" width="${(b - a) * PX - 1}" height="18" rx="4" fill="${fill}"${dash ? ' stroke="#161616" stroke-dasharray="3 3"' : ''}/><text x="${x((a + b) / 2)}" y="70" text-anchor="middle" font-size="11" font-weight="600" fill="${ink}">${lab}</text>`).join('');
  const marks = (o.marks ?? []).map(([t, lab, anchor = 'start']) => `<line x1="${x(t)}" y1="20" x2="${x(t)}" y2="80" stroke="${RED}" stroke-width="1.5"/><text x="${x(t) + (anchor === 'start' ? -2 : 2)}" y="14" text-anchor="${anchor}" font-size="11" font-weight="600" fill="${RED}">${lab}</text>`).join('');
  const ticks = [0, 0.3, 1, 2, ...(o.ticks ?? [])].map((t) => `<line x1="${x(t)}" y1="80" x2="${x(t)}" y2="86" stroke="#161616" stroke-width="1"/><text x="${x(t)}" y="98" text-anchor="middle" font-size="11" fill="#161616">${t === 0 ? '0' : `${t} s`}</text>`).join('');
  return `<div><div class="tag">${title}</div><svg viewBox="0 0 608 104" width="608" height="104" style="display:block;margin-top:6px;font-family:Inter,sans-serif">
<text x="0" y="47" font-size="11" fill="#5a5a5a">middle</text><text x="0" y="70" font-size="11" fill="#5a5a5a">device</text>
<line x1="${AX}" y1="80" x2="${x(T_MAX)}" y2="80" stroke="#161616" stroke-width="1"/>
${downs}${segs}${marks}${ticks}${o.extra ?? ''}</svg></div>`;
};
const WAIT = '#DCDCD9', D = 0.12, GAP2 = 0.15; // a press is down for about 0.12 s; the second one follows 0.15 s later
const second = D + GAP2;
const lanes = [
  lane('TODAY · ONE SHORT PRESS', { downs: [[0, D]], segs: [[D, D + 0.96, '#8A8580', '#fff', 'the move, 960 ms']], marks: [[D, 'acts on release', 'start']] }),
  lane('WITH A DOUBLE PRESS · WINDOW 250 ms · ONE SHORT PRESS', { downs: [[0, D]], segs: [[D, D + 0.25, WAIT, '#3a3a3a', 'waits', true], [D + 0.25, D + 0.25 + 0.96, '#8A8580', '#fff', 'the move, 960 ms']], marks: [[D + 0.25, 'acts 250 ms later', 'start']] }),
  lane('WITH A DOUBLE PRESS · WINDOW 350 ms · ONE SHORT PRESS', { downs: [[0, D]], segs: [[D, D + 0.35, WAIT, '#3a3a3a', 'waits', true], [D + 0.35, D + 0.35 + 0.96, '#8A8580', '#fff', 'the move, 960 ms']], marks: [[D + 0.35, 'acts 350 ms later', 'start']] }),
  lane('DOUBLE PRESS · A TOGGLE · RECOMMENDED', { downs: [[0, D], [second, second + D], [2.1, 2.1 + D]], segs: [[D, second, WAIT, '#3a3a3a', '', true], [second, 2.1, RED, '#fff', 'listening'], [2.1, T_MAX, '#2A2826', '#fff', 'thinking']], marks: [[second, 'the second press goes down: listening', 'start'], [2.1, 'one press: done', 'end']] }),
  lane('DOUBLE PRESS AND HOLD', { downs: [[0, D], [second, 2.1]], segs: [[D, second, WAIT, '#3a3a3a', '', true], [second, 2.1, RED, '#fff', 'listening while it is down'], [2.1, T_MAX, '#2A2826', '#fff', 'thinking']], marks: [[second, 'the second press stays down: listening', 'start'], [2.1, 'let go: done', 'end']] }),
  lane('THE HOLD, UNCHANGED · ONE PRESS THAT STAYS DOWN', { downs: [[0, T_MAX]], segs: [[0.3, 1, '#8A8580', '#fff', 'the mark'], [1, 2, '#2A2826', '#fff', 'the tiles'], [2, T_MAX, '#000', '#fff', 'power off …']], marks: [[0.3, 'the mark', 'end'], [1, 'the tiles open', 'end'], [2, '"Keep holding to power off"', 'end']] }),
];
const talk = {
  file: 'R5dTalk', title: 'Talking: a double press of the middle button', w: 720, over: 'ROUND 5 · THE OVERLAY · A LATER VOICE FEATURE · PROPOSAL', h1: 'Talking: a double press of the middle button',
  sub: 'No button has a long press to spare: a hold on left or right answers, a hold on the middle button opens the tiles and then powers off. The user\'s idea is a double press of the middle button. A proposal for a later voice feature, not part of what is built now: what a double press costs a single press, and a toggle against press-and-hold.',
  body: `<div class="grid">
${cellB(pop.listen(calm), 'The second press goes down', 'the popup turns to listening at once: no tail, the level is your voice', 'DOUBLE PRESS')}
${cellB(pop.think(calm), 'Done talking', 'one more press (the toggle) or letting go (the hold): the dots, then the answer', 'AFTER')}
</div>
<h2 class="h2">Against the clock</h2>
<div style="display:flex;flex-direction:column;gap:22px">${lanes.join('')}</div>
<table class="t"><tr><th>The window</th><th>One middle press acts</th><th>A double press is caught when the second press starts</th></tr>
<tr><td><b>none (today)</b></td><td>on release, about 0.12 s after it went down</td><td>never</td></tr>
<tr><td><b>250 ms</b></td><td>250 ms after release, about 0.37 s</td><td>within 250 ms of the first release: a brisk double press</td></tr>
<tr><td><b>350 ms</b></td><td>350 ms after release, about 0.47 s</td><td>within 350 ms: an unhurried one too</td></tr></table>
<div class="rules">
${q('The cost:', 'the device cannot know that a press is single until the window has passed, so every single middle press (focus, back, pressing a tile) starts that much later. The move it starts takes 960 ms, so 250 ms is a quarter more to wait and 350 ms a third. Left and right are not touched.')}
${q('Recommended: a toggle, with a window of 250 ms.', 'Double press to start, one press to finish (or about 1.5 s of silence); left or right cancels. Listening starts when the second press goes down, not when it comes up. The first press of a double press does nothing else.')}
${q('Why not press-and-hold:', 'the middle button is the power button. A press that stays down runs the hold\'s clock, and even if the OS ignores it after a double press, the power chip does not: it cuts the power after its own 4 to 6 s. A held talk button would have to be let go before that, so nothing longer than a short sentence could be said.')}
${q('Where there is no window:', 'while the popup listens, in the tiles and on a dark screen a single press acts on release as today, since a double press means nothing there.')}
${q('The window is measured', 'from the release of the first press to the start of the second. A first press held past 0.3 s is the hold, as today, and never the start of a double press. Both numbers are guesses until tried on the device.')}
</div>`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R5D_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const HEIGHTS = { R5dGridOverflow: 2582, R5dStageHeights: 1460, R5dStage: 2132, R5dStageAsk: 1738, R5dToastPopup: 1621, R5dTalk: 2334 };
if (process.env.R5D_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R5D_HEIGHTS));
const all = [overflow, heights, revised, askWaits, vs, talk];
for (const b of all) {
  const html = board(b.title, b.w, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, B.CSS);
  fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
}
console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
