// Writes the boards that follow the user's picks of the grid and overlay round into boards/:
// R5d*.dc.html. The picks: G2 (hero and roster) and O3 (the stage), the latter as the "shrimp
// overlay", a category of its own that always ranks above the widget UI. Drawn here: what the
// roster does with more entities than fit (sorted by attention), the overlay with the shrimp
// lower and a tail only when it speaks, an ask that arrives under the overlay, arrivals (peek,
// split) against the overlay, a double press of the middle button for talking, and the talking
// flow. See round-5-grid-overlay.md ("Decided"). Built from r5c-boards.cjs.
// Usage: node r5d-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { content, P, docsAsk, pasta, cellB, q } = B;
const C = require('./r5c-boards.cjs');
const { AGENTS, eicon, lead, bar, cellOf, asWidget, over, ashrimp, at, say, level, TEXT1, TEXT3, ANSWER, calm, asking, peeked } = C;
const OUT = path.join(__dirname, 'boards');

// ================================================================================================
// G2 · MORE ENTITIES THAN FIT
// ================================================================================================
// Forty agents: the round's twelve, then twenty-eight more, mostly at work or quiet.
const MORE = ['auth', 'gateway', 'worker', 'cron', 'mailer', 'ingest', 'reports', 'admin', 'landing', 'blog', 'tokens', 'schema', 'bench', 'deploy', 'backup', 'metrics', 'cli', 'sdk', 'ios', 'android', 'cache', 'queue', 'notes', 'export', 'import', 'audit', 'theme', 'sync'];
const MORE_ST = { 3: 'done', 6: 'idle', 9: 'idle', 13: 'done', 15: 'idle', 19: 'idle', 22: 'done', 25: 'idle' };
const TEXT = { working: 'Running the tests', done: 'Tests pass', idle: 'Idle' };
const FORTY = [...AGENTS, ...MORE.map((name, i) => { const st = MORE_ST[i] ?? 'working'; return { name, st, text: TEXT[st], kind: 'agent', time: `${3 + i}m` }; })];
// B and C (not chosen, kept as drawn): the roster in order of arrival; whoever needs you least
// gives up its place (quiet, then at work, then done), the newest first.
const RANK = { asks: 4, failed: 3, warn: 3, done: 2, working: 1, on: 1, idle: 0, off: 0 };
const fold = (list, places) => {
  if (list.length <= places) return { keep: list, gone: [] };
  const order = list.map((e, i) => ({ e, i })).sort((a, b) => RANK[a.e.st] - RANK[b.e.st] || b.i - a.i);
  const out = new Set(order.slice(0, list.length - places).map((o) => o.i));
  return { keep: list.filter((_, i) => !out.has(i)), gone: list.filter((_, i) => out.has(i)) };
};
// A (chosen): the roster is sorted by attention: asks, then failed, then done, then at work, then
// quiet; among equals by arrival. What does not fit is the end of that order.
const ATT = { asks: 0, failed: 1, warn: 1, done: 2, working: 3, on: 3, idle: 4, off: 4 };
const sorted = (list) => list.map((e, i) => ({ e, i })).sort((a, b) => ATT[a.e.st] - ATT[b.e.st] || a.i - b.i).map((o) => o.e);
const foldA = (list, places) => { const all = sorted(list); return all.length <= places + 1 ? { keep: all, gone: [] } : { keep: all.slice(0, places), gone: all.slice(places) }; };
const grid6 = (cells) => `<div style="display:grid;grid-template-columns:repeat(6,30px);row-gap:5px;justify-items:center">${cells.join('')}</div>`;
const icons = (list, hero) => list.map((e) => cellOf(eicon(e, 22), e === hero));
const num = (t, on, c = DIM) => cellOf(`<div style="height:22px;display:flex;align-items:center;font:600 14px/18px 'Space Grotesk',sans-serif;letter-spacing:-0.02em;color:${c};white-space:nowrap">${t}</div>`, on);
const head = (hero, size, h) => content(asWidget(hero), size, h).html;

// A · the last place is a count. The roster keeps its three rows (two in a half).
const rosterA = (list, places, hero) => { const f = foldA(list, places); return grid6([...icons(f.keep, hero), ...(f.gone.length ? [num(`+${f.gone.length}`, f.gone.includes(hero))] : [])]); };
const wayA = {
  key: 'A', name: '+N in the last place',
  full: (list, hero = list[lead(list)]) => `${head(hero, 'half', 87)}<div style="height:16px"></div>${rosterA(list, 17, hero)}`,
  half: (list, hero = list[lead(list)]) => `${head(hero, 'strip', 26)}<div style="height:9px"></div>${rosterA(list, 11, hero)}`,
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
const WAY_NOTE = {
  A: { 19: 'the one that asks is first, then the failed one, then those that are done, then those at work; the quiet ones are last, and two of them are the "+2"', 25: '"+8": the end of the order, quiet agents and the newest at work', 40: '"+23": the roster never grows past three rows, and its first row is always the one to read', half: 'eleven icons and "+14" in the two rows a half has, in the same order' },
  B: { 19: 'the six that stand out keep an icon; everyone at work is one icon with a number, everyone quiet another', 25: 'the same roster, larger numbers: one row and a half', 40: 'still two rows: this form has no upper limit', half: 'fits a half with room to spare' },
  C: { 19: 'twelve icons, then a line of 14: the count and how many have no icon', 25: 'the headline keeps its 28; "13 not shown"', 40: 'the same picture with another number', half: 'one roster row and the line: six icons of twenty-five' },
};
const N = [19, 25, 40];
const NOT = { B: ' · NOT CHOSEN', C: ' · NOT CHOSEN', A: ' · CHOSEN · BY ATTENTION' };
const overflow = {
  file: 'R5dGridOverflow', title: 'G2: more entities than fit', w: 920, over: 'ROUND 5 · THE GRID · G2 CHOSEN · OVERFLOW', h1: 'More agents than the roster holds',
  sub: 'G2 is drawn to eighteen entities: three roster rows of six under the hero. The user chose A, "+N" in the last place, and added: the roster is sorted by attention, so stepping through starts with the agents worth looking at. B and C stay on the board as they were drawn (in order of arrival), as history. Icons of 22 with the 12 badge, text of 14 and 15.',
  body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${WAYS.map((d) => N.map((n, i) => cellB(gFull(d.full(FORTY.slice(0, n))), `${d.key} · ${n} agents`, WAY_NOTE[d.key][n], i === 0 ? `${d.key}${NOT[d.key]}` : `${n} AGENTS`)).join('\n')).join('\n')}
${WAYS.map((d, i) => cellB(gHalf(d.half(FORTY.slice(0, 25)), P(docsAsk, 119, 'bottom')), `${d.key} · 25 in a half`, WAY_NOTE[d.key].half, i === 0 ? 'A · IN A HALF PANE' : `${d.key} · IN A HALF PANE`)).join('\n')}
${cellB(gFull(wayA.full(FORTY.slice(0, 25), sorted(FORTY.slice(0, 25))[1])), 'A · the first step right', 'from the agent that asks to the one that failed: the first presses go through everything that wants a look, in the order of how much', 'A · THE BUTTONS')}
${cellB(gFull(wayA.full(FORTY.slice(0, 25), sorted(FORTY.slice(0, 25))[20])), 'A · stepping past the last icon', 'right goes on through the agents without an icon: the bar sits under "+8" and the hero shows each of them in turn; past the last one the press goes on to the next widget', 'A · THE BUTTONS')}
${cellB(gFull(wayA.full(FORTY.slice(0, 18))), 'A · eighteen', 'the last count that fits: every agent has its icon, in the same order, and there is no number', 'A · JUST FITS')}
</div>
<div class="rules">
${q('Chosen: A, sorted by attention.', 'The roster\'s order is: agents that ask, then failed, then done, then at work, then quiet; among equals the older one first. The eighteenth place (the twelfth in a half) holds "+N" in the 14 of the time, in the dim colour, and stands for the end of that order.')}
${q('Where failed goes', 'was not said by the user; it is placed next to the asks here, before done, since a failure wants a look more than a success does.')}
${q('The roster re-sorts when a state changes:', 'an agent that starts to ask moves to the front and the others close up. That is the same idea as the widget order by attention the user wants to try, and it gives up "an icon keeps its place".')}
${q('The pointer', 'starts on whoever changed last, as before; left and right step along the sorted order from there.')}
${q('B and C', 'were "a bit confusing" and are not taken: B (counts by state) changes the roster\'s shape, C (a line that counts) spends a row on words.')}
</div>`,
};

// ================================================================================================
// O3 · THE SHRIMP OVERLAY
// ================================================================================================
// The overlay: O3 with the shrimp `drop` units lower than on R5cOver3Stage. The bubble follows it
// down. A tail only when the shrimp speaks.
const bub = (c, bottom, { tail = true, centre = 120 } = {}) => {
  const w = Math.round(c.w) + 32, h = c.h + 22, left = Math.round(centre - w / 2), d = 'M2 0H22L12 16Z', tx = 108 - left;
  return at(`left:${left}px;bottom:${bottom}px;width:${w}px;height:${h}px`, `${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}" fill="${W}" stroke="#000" stroke-width="6" stroke-linejoin="round"/></svg>` : ''}
<div style="position:absolute;inset:0;background:${W};color:#000;border-radius:${Math.min(20, h / 2)}px;box-shadow:0 0 0 3px #000;display:flex;align-items:center;justify-content:center;font:600 17px/21px 'Space Grotesk',sans-serif;white-space:nowrap">${c.html}</div>
${tail ? `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}V-4H2Z" fill="${W}"/></svg>` : ''}`);
};
// Thinking: three dots in the bubble; one after the other lifts by 2 units and turns black, then
// a beat with none (four steps of 300 ms). Nothing on the shrimp itself.
const PALE = '#A8A39C';
const dotsAt = (i) => ({ w: 46, h: 12, html: `<svg viewBox="0 0 46 12" width="46" height="12" style="display:block;overflow:visible">${[6, 23, 40].map((cx, k) => `<circle cx="${cx}" cy="${k === i ? 4 : 6}" r="5" fill="${k === i ? K : PALE}"/>`).join('')}</svg>` });
const WIDTH = 176;
const stage = (drop) => {
  const shrimp = (mode, rise = 1) => at(`left:70px;bottom:${Math.round(-24 - drop - (96 - drop) * (1 - rise))}px`, ashrimp(mode, 112));
  return {
    drop, shrimp,
    speak: (scene, text, opt) => over(scene, `${shrimp('talk')}${bub(say(text, WIDTH), 84 - drop, opt)}`),
    listen: (scene, opt) => over(scene, `${shrimp('listen')}${bub(level, 84 - drop, { tail: false, ...opt })}`),
    think: (scene, frame = 1) => over(scene, `${shrimp('talk')}${bub(dotsAt(frame), 84 - drop, { tail: false })}`),
  };
};
const DROPS = [0, 12, 22, 30], PICK = 12, pop = stage(PICK);
const UP = (d) => 59 - d; // units of the shrimp above the bottom edge
const heights = {
  file: 'R5dStageHeights', title: 'The overlay: how far the shrimp comes up', w: 1232, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · THE SHRIMP\'S HEIGHT', h1: 'How far the shrimp comes up',
  sub: 'The user\'s change to O3: the shrimp sits further down, so less of it shows above the bottom edge. The original and three lower places, with one line, with three lines, and listening. The bubble moves down with the shrimp, so a lower shrimp also gives back screen.',
  body: `<div class="wide" style="grid-template-columns:repeat(4,240px);justify-content:space-between;padding:0 20px">
${DROPS.map((d) => cellB(stage(d).speak(calm, TEXT1), d ? `${d} lower` : 'As drawn', `${UP(d)} units of the shrimp above the edge; ${d === 0 ? 'the whole ring shows' : d === 12 ? 'the ring is cut below its middle' : d === 22 ? 'the head and the back: the eye is 14 above the edge' : 'the eye just clears the edge; lower and it is gone'}`, d === 0 ? 'THE ORIGINAL (R5cOver3Stage)' : d === PICK ? `${d} LOWER · CHOSEN` : `${d} LOWER`)).join('\n')}
${DROPS.map((d) => cellB(stage(d).speak(calm, TEXT3), 'Three lines', `the bubble's top is ${71 + d} units from the top edge${d === 0 ? ': the byline is all that is left of the scene' : d === 22 ? ': the byline and the top of the hero stay' : ''}`)).join('\n')}
${DROPS.map((d) => cellB(stage(d).listen(calm), 'Listening', d === 0 ? 'no tail: the shrimp is not the one talking' : `the same, ${d} lower`)).join('\n')}
</div>
<div class="rules">
${q('Chosen: 12 lower.', 'The user picked the first step down (22 was recommended): 47 units of the shrimp are above the edge, the ring cut just below its middle. The moving box shrinks from 112 × 96 to 112 × 84 units, and a three-line bubble leaves 83 units of the scene instead of 71.')}
${q('The lower limit is the eye.', 'At 30 lower its rim touches the edge. Without the eye the shape is an orange arc and no longer a character.')}
${q('The bubble keeps its distance', 'to the shrimp (the tail ends 19 units above its back), so it moves down by the same amount in every state, with or without the tail.')}
</div>`,
};

const split2 = dev(stack(P(pasta('calm'), 119, 'top'), P(docsAsk, 119, 'bottom')));
const revised = {
  file: 'R5dStage', title: 'The shrimp overlay', w: 720, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · REVISED', h1: 'The shrimp overlay',
  sub: 'O3 with the user\'s two changes: the shrimp 12 units lower, and a tail on the bubble only when the shrimp is the one speaking. The dim at half, the dim as a cut and the timing are as on R5cOver3Stage.',
  body: `<div class="grid">
${cellB(pop.speak(calm, TEXT1), 'The shrimp speaks', 'a tail, straight down to the shrimp: these are its words. 4 s for one line', 'SPEAKING · A TAIL')}
${cellB(pop.speak(calm, TEXT3), 'Three lines', 'the longest message, 7 s. The byline stays in view', 'SPEAKING · A TAIL')}
${cellB(pop.listen(calm), 'Listening', 'the level is your voice, not the shrimp\'s: the bubble has no tail and the shrimp looks up with a wide eye', 'LISTENING · NO TAIL')}
${cellB(pop.think(calm), 'Thinking', 'nobody speaks: no tail. Nothing on the shrimp either: the dots in the bubble move (frames below)', 'THINKING · NO TAIL')}
${cellB(pop.speak(calm, ANSWER), 'The answer', 'the shrimp speaks again and the tail comes back: the one change between thinking and answering, besides the words', 'ANSWERING · A TAIL')}
${cellB(over(calm, pop.shrimp('talk', 0.75)), 'Rising and sinking', 'the same 640 ms; the box that moves is 112 × 84 units, 16 % of the screen (19 % before)', 'ARRIVING AND LEAVING')}
${cellB(pop.speak(asking, TEXT1), 'Over an ask that is already there', 'the ask dims and waits: the overlay ranks above it. One press sends the overlay away, the next one answers', 'OVER AN ASK')}
${cellB(pop.speak(split2, TEXT1), 'Over a split', 'two panes underneath, both dimmed; the shrimp covers the lower one\'s buttons for as long as it is up', 'OVER A SPLIT')}
</div>
<h2 class="h2">Thinking: the dots, step by step</h2>
<div style="display:flex;gap:16px">${[0, 1, 2, 3].map((i) => `<div style="width:140px"><div style="background:#000;border-radius:16px;height:84px;display:flex;align-items:center;justify-content:center"><div style="background:${W};border-radius:23px;width:112px;height:46px;display:flex;align-items:center;justify-content:center"><div style="transform:scale(1.6)">${dotsAt(i).html}</div></div></div><div class="cap" style="margin-top:8px">${i * 300} ms <span>· ${['the first dot lifts and darkens', 'the second', 'the third', 'a beat with none, then again'][i]}</span></div></div>`).join('')}</div>
<div class="rules">
${q('The dots', 'are the whole thinking animation: four steps of 300 ms, one dot at a time 2 units up and black, the others pale. Only the dots\' box is redrawn (46 × 14 units, about three times a second). The small bubbles that the thinking shrimp blew on the earlier boards are gone, so thinking looks the same wherever the shrimp is.')}
${q('The tail', 'says whose words are in the bubble. Speaking and answering: a tail to the shrimp. Listening and thinking: none. The bubble does not move between the four, so a voice moment is one bubble whose content changes.')}
${q('Its own category.', 'The shrimp overlay is not a widget and not a way for a widget to arrive. It is for talking with the shrimp directly, and in some cases for a very important event: whenever the shrimp addresses you.')}
${q('It always ranks above the widget UI.', 'While it shows, presses go to it. What arrives underneath plays on under the dim (see R5dStageAsk).')}
</div>`,
};

const askWaits = {
  file: 'R5dStageAsk', title: 'An ask arrives under the overlay', w: 920, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · AN ASK DURING IT', h1: 'An ask arrives under the overlay',
  sub: 'The two layers stay separate: the overlay always ranks above the widget UI, and it shows no sign of what happens below it (no badge). Preferred: everything underneath keeps playing as before, arrivals included. If that costs too much on the device, the scene may be held and catch up when the shrimp has left. To be tried on the device.',
  body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${cellB(pop.speak(peeked, TEXT3), 'The ask peeks under the dim', 'the strip rises from the bottom edge in the dimmed orange, behind the shrimp. The overlay does not react', 'PREFERRED · IT KEEPS PLAYING · 1')}
${cellB(pop.speak(split2, TEXT3), 'It settles under the dim', 'after its 2 s the peek moves into the split, as always; the bubble and the shrimp stay where they are', 'PREFERRED · 2')}
${cellB(split2, 'The shrimp leaves', 'the scene returns to full colour and is already where it would have been: the ask in its half, ready to answer', 'PREFERRED · 3')}
${cellB(pop.speak(calm, TEXT3), 'The scene is held', 'the ask has arrived and nothing shows; the scene under the dim stays as it was', 'THE FALLBACK · HELD · 1')}
${cellB(peeked, 'The shrimp leaves, the ask peeks', 'what happened meanwhile comes in now, in the order it came: the strip rises at full colour', 'HELD · 2')}
${cellB(split2, 'It settles', 'after 2 s into the split. The ask\'s time counts from when it was asked', 'HELD · 3')}
</div>
<div class="rules">
${q('No badge, no hint.', 'The user: the overlay and the widget UI are two layers, and the overlay does not carry marks for the layer below. With the preferred way the dimmed orange under the bubble is the hint.')}
${q('A press', 'during the overlay goes to the overlay and is used up. An ask underneath cannot be answered until the shrimp has left.')}
${q('What "keeps playing" costs:', 'a move under the dim redraws the whole scene in the dimmed palette on every frame (about 24 ms on the C6) and the shrimp and the bubble on top of it, for the 960 ms of a move. A held scene costs nothing while the overlay shows. Which one it is gets decided on the device; holding is the fallback.')}
</div>`,
};

const vs = {
  file: 'R5dArrivals', title: 'Arrivals against the overlay', w: 720, over: 'ROUND 5 · THE OVERLAY · O3 CHOSEN · ARRIVALS AND THE OVERLAY', h1: 'Arrivals (peek, split) against the overlay',
  sub: 'Two different things. The way a widget arrives today, an ask included, stays as it is: a peek, then the split. The shrimp overlay is a category of its own above all of that. The exploratory toast of the refined round (R5bMoments) is dropped: the overlay takes its place.',
  body: `<div class="grid">
${cellB(peeked, 'An arrival: the peek', 'a widget that wants attention rises as a strip over the focused one', 'ARRIVALS · AS TODAY')}
${cellB(pop.speak(calm, TEXT1), 'The shrimp speaks', 'the scene dims and does not move; the shrimp rises with its bubble', 'THE SHRIMP OVERLAY')}
${cellB(split2, 'Then the split', 'after 2 s the strip settles into its pane. The widget is part of the layout until it is answered or removed', 'ARRIVALS · AS TODAY')}
${cellB(pop.listen(calm), 'The shrimp listens', 'the main use: talking with the shrimp. The same layer, another content', 'THE SHRIMP OVERLAY')}
</div>
<table class="t"><tr><th></th><th style="width:230px">An arrival (peek, then split)</th><th>The shrimp overlay</th></tr>
<tr><td><b>What it is</b></td><td>a widget entering the layout</td><td>a layer above the layout; a category of its own</td></tr>
<tr><td><b>Used for</b></td><td>every widget: an ask, a notice, a timer</td><td>talking with the shrimp; in some cases a very important event, when the shrimp addresses you directly</td></tr>
<tr><td><b>The layout</b></td><td>changes: panes make room</td><td>does not move; it is dimmed to half</td></tr>
<tr><td><b>Who goes first</b></td><td>by status: needs you, notice, working, calm</td><td>the overlay, always, over anything in the widget UI</td></tr>
<tr><td><b>Buttons</b></td><td>navigate and answer</td><td>go to the overlay while it shows</td></tr>
<tr><td><b>How long</b></td><td>until answered, dismissed or removed</td><td>seconds: a message 4 to 7 s, a conversation as long as it lasts</td></tr>
<tr><td><b>Who draws it</b></td><td>the widget's spec, laid out by the OS</td><td>the OS alone: the shrimp, a bubble, at most three lines</td></tr></table>
<div class="rules">
${q('Nothing changes for arrivals.', '"The existing toast stays" was a misunderstanding in the first record of the review: what stays is the way asks and widgets arrive today.')}
${q('The toast is dropped.', 'The first idea on R5bMoments (the shrimp leaning in from the lower left of a pane that rises like a peek) is replaced by the overlay. There is no third thing between a widget and the overlay.')}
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
  lane('WITH A DOUBLE PRESS · WINDOW 250 ms · ONE SHORT PRESS · CHOSEN', { downs: [[0, D]], segs: [[D, D + 0.25, WAIT, '#3a3a3a', 'waits', true], [D + 0.25, D + 0.25 + 0.96, '#8A8580', '#fff', 'the move, 960 ms']], marks: [[D + 0.25, 'acts 250 ms later', 'start']] }),
  lane('WITH A DOUBLE PRESS · WINDOW 350 ms · ONE SHORT PRESS · NOT CHOSEN', { downs: [[0, D]], segs: [[D, D + 0.35, WAIT, '#3a3a3a', 'waits', true], [D + 0.35, D + 0.35 + 0.96, '#8A8580', '#fff', 'the move, 960 ms']], marks: [[D + 0.35, 'acts 350 ms later', 'start']] }),
  lane('DOUBLE PRESS · A TOGGLE · CHOSEN, TO BE TRIED', { downs: [[0, D], [second, second + D], [2.1, 2.1 + D]], segs: [[D, second, WAIT, '#3a3a3a', '', true], [second, 2.1, RED, '#fff', 'listening'], [2.1, T_MAX, '#2A2826', '#fff', 'thinking']], marks: [[second, 'the second press goes down: listening', 'start'], [2.1, 'one press: sent', 'end']] }),
  lane('DOUBLE PRESS AND HOLD · NOT CHOSEN', { downs: [[0, D], [second, 2.1]], segs: [[D, second, WAIT, '#3a3a3a', '', true], [second, 2.1, RED, '#fff', 'listening while it is down'], [2.1, T_MAX, '#2A2826', '#fff', 'thinking']], marks: [[second, 'the second press stays down: listening', 'start'], [2.1, 'let go: done', 'end']] }),
  lane('THE HOLD, UNCHANGED · ONE PRESS THAT STAYS DOWN', { downs: [[0, T_MAX]], segs: [[0.3, 1, '#8A8580', '#fff', 'the mark'], [1, 2, '#2A2826', '#fff', 'the tiles'], [2, T_MAX, '#000', '#fff', 'power off …']], marks: [[0.3, 'the mark', 'end'], [1, 'the tiles open', 'end'], [2, '"Keep holding to power off"', 'end']] }),
];
const talk = {
  file: 'R5dTalk', title: 'Talking: a double press of the middle button', w: 720, over: 'ROUND 5 · THE OVERLAY · A LATER VOICE FEATURE · PROPOSAL', h1: 'Talking: a double press of the middle button',
  sub: 'No button has a long press to spare: a hold on left or right answers, a hold on the middle button opens the tiles and then powers off. The user\'s idea is a double press of the middle button. For a later voice feature, not part of what is built now. The user chose the toggle with a window of 250 ms, to be tried when voice is built: what that costs a single press, and why not press-and-hold.',
  body: `<div class="grid">
${cellB(pop.listen(calm), 'The second press goes down', 'the overlay turns to listening at once: no tail, the level is your voice', 'DOUBLE PRESS')}
${cellB(pop.think(calm), 'Sent', 'one more middle press sends what you said: the dots move while the assistant works. Left dismisses instead', 'ONE MIDDLE PRESS')}
</div>
<h2 class="h2">Against the clock</h2>
<div style="display:flex;flex-direction:column;gap:22px">${lanes.join('')}</div>
<table class="t"><tr><th>The window</th><th>One middle press acts</th><th>A double press is caught when the second press starts</th></tr>
<tr><td><b>none (today)</b></td><td>on release, about 0.12 s after it went down</td><td>never</td></tr>
<tr><td><b>250 ms</b></td><td>250 ms after release, about 0.37 s</td><td>within 250 ms of the first release: a brisk double press</td></tr>
<tr><td><b>350 ms</b></td><td>350 ms after release, about 0.47 s</td><td>within 350 ms: an unhurried one too</td></tr></table>
<div class="rules">
${q('The cost:', 'the device cannot know that a press is single until the window has passed, so every single middle press (focus, back, pressing a tile) starts that much later. The move it starts takes 960 ms, so 250 ms is a quarter more to wait and 350 ms a third. Left and right are not touched.')}
${q('Chosen: a toggle, with a window of 250 ms,', 'to be tried when voice is built. A double press starts listening; one middle press sends; left dismisses. Listening starts when the second press goes down, not when it comes up. The first press of a double press does nothing else. The whole sequence is on R5dTalkFlow.')}
${q('Left open:', 'what the right button does while the overlay listens, and whether a pause (about 1.5 s of silence) sends by itself. The user named neither.')}
${q('Why not press-and-hold:', 'the middle button is the power button. A press that stays down runs the hold\'s clock, and even if the OS ignores it after a double press, the power chip does not: it cuts the power after its own 4 to 6 s. A held talk button would have to be let go before that, so nothing longer than a short sentence could be said.')}
${q('Where there is no window:', 'while the overlay listens (there one press sends), in the tiles and on a dark screen a single press acts on release as today, since a double press means nothing there.')}
${q('The window is measured', 'from the release of the first press to the start of the second. A first press held past 0.3 s is the hold, as today, and never the start of a double press. Both numbers are guesses until tried on the device.')}
</div>`,
};

// The flow of a conversation. An approval: the shrimp's question in the bubble, and the two
// answers as pills at the top edge, under the left and the right button.
const BTN_X = { l: 60, r: 180 }; // assumed: the quarter points of the top edge (as on Cc2aHold)
const pill = (side, text, solid) => at(`left:${BTN_X[side] - 28}px;top:6px;width:56px;height:28px;box-sizing:border-box;border-radius:14px;border:2px solid ${W};background:${solid ? W : '#000'};color:${solid ? '#000' : W};display:flex;align-items:center;justify-content:center;font:600 17px/21px 'Space Grotesk',sans-serif`, text);
const approve = (scene, text) => over(scene, `${pop.shrimp('talk')}${bub(say(text, WIDTH), 84 - PICK)}${pill('l', 'No', false)}${pill('r', 'Yes', true)}`);
const flow = {
  file: 'R5dTalkFlow', title: 'Talking: the flow', w: 920, over: 'ROUND 5 · THE OVERLAY · A LATER VOICE FEATURE · THE FLOW', h1: 'Talking with the shrimp: the flow',
  sub: 'The sequence the user described, for the next iteration: a double press of the middle button opens the overlay and it listens; one middle press sends; the dots move while the assistant works; the assistant answers with its reply tool, and a reply either ends the conversation or waits for yours. A basic approval is a bubble with Yes and No on the side buttons.',
  body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${cellB(pop.listen(calm), 'Listening', 'the shrimp rises and the bubble shows the level of your voice. No transcript for now. Left dismisses: the shrimp sinks and nothing is sent', '1 · DOUBLE PRESS OF MIDDLE')}
${cellB(pop.think(calm, 1), 'Thinking', 'what you said goes to the assistant; the dots move for as long as it works', '2 · ONE MIDDLE PRESS: SENT')}
${cellB(pop.speak(calm, ANSWER), 'A reply that ends it', 'the shrimp speaks (a tail). The overlay closes by itself after the usual 4 to 7 s, or on any press', '3A · THE REPLY ENDS')}
${cellB(pop.speak(calm, 'For how long?'), 'A reply that waits for yours', 'the shrimp asks back. The words stay for a moment', '3B · THE REPLY AWAITS')}
${cellB(pop.listen(calm), 'Listening again', 'then the bubble turns back to the level, without a press: it is your turn. Middle sends, left dismisses', '3B · THEN')}
${cellB(approve(calm, 'Send it to the list?'), 'A basic approval', 'the shrimp\'s question in the bubble; No and Yes sit under the left and the right button. One short press answers', '4 · AN APPROVAL')}
</div>
<table class="t"><tr><th>While the overlay</th><th>Left</th><th>Middle</th><th>Right</th></tr>
<tr><td><b>listens</b></td><td>dismisses</td><td>sends</td><td>open</td></tr>
<tr><td><b>thinks</b></td><td>dismisses (proposed)</td><td>nothing</td><td>open</td></tr>
<tr><td><b>shows a reply that ends</b></td><td colspan="3">any press sends it away</td></tr>
<tr><td><b>asks for approval</b></td><td>No</td><td>nothing (proposed)</td><td>Yes</td></tr></table>
<div class="rules">
${q('The reply tool:', 'when the user has opened the overlay, the assistant gets a tool to answer in the bubble. The text is limited to what the bubble holds (three lines of 17, about 60 characters). A reply says which of the two it is: it <b>ends</b> the conversation (the overlay closes after a short time) or it <b>awaits</b> the user (listening starts again).')}
${q('Yes is on the right,', 'as the second, affirming option of every ask is (Keep / Delete, Not now / Run it), and No is on the left, where dismissing is. Under the overlay nothing navigates, so a short press answers; in the widget UI an answer stays a long press.')}
${q('The user\'s:', 'the double press, middle sends, left dismisses, the thinking bubble, the reply that ends or awaits, Yes / No on the side buttons. <b>Proposed here:</b> where the two pills sit, left dismissing while it thinks, how long a reply that awaits shows before listening returns (the time a message of its length stays).')}
${q('Open:', 'the right button while it listens or thinks; sending after a pause; whether the assistant may open the overlay by itself (a dedicated tool) is designed and tried in the next iteration.')}
</div>`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R5D_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const HEIGHTS = { R5dGridOverflow: 2638, R5dStageHeights: 1460, R5dStage: 2454, R5dStageAsk: 1296, R5dArrivals: 1696, R5dTalk: 2402, R5dTalkFlow: 1579 };
if (process.env.R5D_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R5D_HEIGHTS));
const all = [overflow, heights, revised, askWaits, vs, talk, flow];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, b.w, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, B.CSS);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}

// The pieces round 7 builds on (r7-boards.cjs).
module.exports = { bub, dotsAt, stage, pop, pill, approve, sorted, wayA, gFull };
