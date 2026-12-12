// Writes the boards of round 7 into boards/: R7*.dc.html. Three parts, picked on 2026-12-10:
// how touch and the three buttons live together (R7TouchOptions, R7TouchRules, R7TouchTargets:
// B · direct, as flicks), the splash and boot screen (R7Splash: A · the title card, with an orange
// shrimp) and the pairing moment on the device (R7Pair: P2 · two panes). The second pass adds the
// empty state (R7Empty) and the builders' sheet (R7Build). The options that were not picked stay
// on the boards as history. See round-7-touch-splash-pairing.md. Every frame is built from the pieces of the earlier rounds
// (r5b, r5c, r5d, cc, cc2), so the boards sit in the same design; the QR codes are real
// (r7-qr.cjs). Blue is the boards' annotation colour and never on the device.
// Usage: node r7-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, CALM2, DIMW, shrimp, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { S, fitHead, headHtml, lh, kicon, iconB, content, P, F, cellB, q, stateShrimp, apiFull, askLong, pasta, mail, trash } = B;
const C = require('./r5c-boards.cjs');
const { over, at, say, g2, AGENTS } = C;
const CC = require('./cc-boards.cjs');
const { fits, DEVICE, line, tm, pair, hint } = CC;
const CC2 = require('./cc2-boards.cjs');
const D = require('./r5d-boards.cjs');
const QR = require('./r7-qr.cjs');
const OUT = path.join(__dirname, 'boards');
const HUB = DEVICE.hub, OFF = '#5A5652';

// ================================================================================================
// ANNOTATIONS (the boards' own, in blue: not part of any screen)
// ================================================================================================
const BLUE = '#1F6FEB';
const ann = (frame, layers) => frame.replace(/<\/div>$/, `${layers}</div>`);
// A fingertip's contact at true size: 44 units, 7 mm.
const finger = (x, y, d = 44) => at(`left:${x - d / 2}px;top:${y - d / 2}px;width:${d}px;height:${d}px;box-sizing:border-box;border-radius:50%;border:2.5px solid ${BLUE};background:rgba(31,111,235,0.3);box-shadow:0 0 0 1.5px #fff`, '');
const chip = (x, y, text) => at(`left:${x}px;top:${y}px;transform:translate(-50%,-50%);background:${BLUE};color:#fff;font:700 11px/15px Inter,sans-serif;padding:1px 7px;border-radius:8px;white-space:nowrap;box-shadow:0 0 0 1.5px #fff`, text);
// What a tap there hits.
const zone = (x, y, w, h, label, ly) => `${at(`left:${x}px;top:${y}px;width:${w}px;height:${h}px;box-sizing:border-box;border:2px dashed ${BLUE};background:rgba(31,111,235,0.18)`, '')}${label ? chip(x + w / 2, ly ?? y + h / 2, label) : ''}`;
// A flick: a start, a direction.
const flick = (x, y, dir, len = 56) => {
  const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
  const ex = x + dx * len, ey = y + dy * len, hx = -dy, hy = dx;
  const d = `M${x} ${y}L${ex} ${ey}M${ex} ${ey}L${ex - dx * 12 + hx * 8} ${ey - dy * 12 + hy * 8}M${ex} ${ey}L${ex - dx * 12 - hx * 8} ${ey - dy * 12 - hy * 8}`;
  return `<svg viewBox="0 0 240 240" width="240" height="240" style="position:absolute;left:0;top:0" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="#fff" stroke-width="8"/><circle cx="${x}" cy="${y}" r="8" fill="#fff"/><path d="${d}" stroke="${BLUE}" stroke-width="4"/><circle cx="${x}" cy="${y}" r="6" fill="${BLUE}"/></svg>`;
};
// Option A's three columns, one under each button (the buttons sit at 60, 120 and 180).
const col = (x, w, label, y) => `${at(`left:${x}px;top:0;width:${w}px;height:240px;box-sizing:border-box;border:2px dashed ${BLUE};background:rgba(31,111,235,0.09)`, '')}${chip(x + w / 2, y, label)}`;
const cols = (l, m, r, y = 218) => `${col(0, 90, l, y)}${col(90, 60, m, y)}${col(150, 90, r, y)}`;
const LEGEND = `<div class="leg"><span><i class="lg" style="border-radius:50%;border:2.5px solid ${BLUE};background:rgba(31,111,235,0.3)"></i>a fingertip's contact at true size (44 units, 7 mm)</span><span><i class="lg" style="border:2px dashed ${BLUE};background:rgba(31,111,235,0.18)"></i>what a tap there hits</span><span><svg viewBox="0 0 34 16" width="34" height="16" style="vertical-align:-3px;margin-right:6px" fill="none" stroke="${BLUE}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="8" r="4" fill="${BLUE}" stroke="none"/><path d="M5 8h24M22 2l7 6-7 6"/></svg>a flick</span><span><b style="color:${BLUE}">Blue is the board's, never on the screen.</b></span></div>`;

// ================================================================================================
// THE SCREENS OF THE EXISTING LANGUAGE
// ================================================================================================
const FIVE = CC2.FIVE; // an agent working, one done (news), one asking, a timer, the mail
const sFocus = CC2.focus(FIVE, 0, true), sFocusDots = CC2.focus(FIVE, 0, false);
const sSplit = dev(stack(P(CC.api, 119, 'top'), P(CC.fw, 119, 'bottom')));
const sAsk = F(CC.docsAsk), sAskHold = dev(`<div class="full">${CC2.askHtml(CC.docsAsk, 'full', 180, ['r', 0.5])}</div>`, 'need');
const sAskKeep = F({ ...CC.docsAsk, answered: 0 });
const sTiles = CC2.tiles('sleep'), sTilesBright = CC2.tiles('bright');
const sGrid = dev(`<div class="full">${g2.full(AGENTS)}</div>`, 'calm');
const sOver = D.approve(C.calm, 'Send it to the list?');
const sNotice = CC2.noticeFull(CC.fw);
// Where things sit in those frames (units).
// "This shrimp": the page behind the hub tile, with two actions as the buttons of an ask.
const btns2 = (labels) => `<div class="btns" style="gap:10px">${labels.map((l) => `<div class="btn" style="height:40px;border-radius:20px;font-size:17px;border-color:${W}">${fits(l, 17, 600, 65)}</div>`).join('')}</div>`;
const shrimpPage = (rowsP, labels) => dev(`<div class="full">${line(kicon('agent', 22, W, K), 'This shrimp')}<div class="v" style="font-size:36px;line-height:38px;margin-top:4px">${DEVICE.name}</div><div style="height:4px"></div>${rowsP.map(([k, v]) => pair(k, v)).join('')}<div style="height:8px"></div>${btns2(labels)}</div>`);
const KEYROW = ['Key', DEVICE.key], OSROW = [DEVICE.os, DEVICE.version];
const sShrimpPage = shrimpPage([['Hub', HUB], KEYROW, OSROW], ['Back', 'Forget']);
const KEEP = [72, 180], DELETE = [167, 180];
const PAGING = `${flick(52, 64, 'down', 50)}${chip(52, 132, 'previous')}${flick(176, 178, 'up', 50)}${chip(176, 112, 'next')}`;

// ================================================================================================
// 1 · TOUCH: THREE OPTIONS
// ================================================================================================
const OPT = ['A · MIRROR', 'B · DIRECT · CHOSEN', 'C · MINIMAL'];
const rows3 = (cells) => `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">${cells.join('\n')}</div>`;
const h2 = (t) => `<h2 class="h2">${t}</h2>`;
const rules = (...qs) => `<div class="rules">${qs.join('')}</div>`;
const touchRows = [
  ['A single widget, full screen', [
    [ann(sFocus, cols('previous', 'stack', 'next')), 'Three columns', 'one under each button; a tap is that button\'s short press. Which column you are in is not shown'],
    [ann(sFocusDots, `${PAGING}${finger(118, 206)}${chip(118, 206, 'tap: stack')}`), 'Flick the stack', 'a flick up brings the next widget up, a flick down the previous one: the order the dots show. A tap goes back to the stack'],
    [sFocus, 'Nothing to touch', 'the buttons navigate. A touch only wakes a dim screen'],
  ]],
  ['Two widgets, a split', [
    [ann(sSplit, cols('open 1st', 'focus', 'open 2nd')), 'The columns cut across the panes', 'a tap at the left of the lower pane opens the upper one: the screen does not do what the finger points at'],
    [ann(sSplit, `${finger(120, 58)}${chip(120, 96, 'tap: it opens')}${flick(62, 196, 'right', 70)}${chip(176, 216, 'away')}`), 'Tap the pane', 'it opens; tap again and it is full screen. A flick to the side sends a notice away'],
    [ann(sSplit, `${flick(62, 196, 'right', 70)}${chip(176, 216, 'away')}`), 'Only the notice', 'a flick to the side dismisses it. A tap on a pane does nothing'],
  ]],
  ['An ask with two options', [
    [ann(sAskHold, `${finger(...DELETE)}${chip(167, 222, 'hold 0.8 s')}`), 'A tap on "Delete" pages away', 'it is a short right press. Answering stays a hold, as on the buttons: the option fills for 0.8 s'],
    [ann(sAskKeep, finger(...KEEP)), 'A tap answers', 'at once: the finger is on the word, so it can mean nothing else. "Got it" shows for a second, as always'],
    [ann(sAskKeep, finger(...KEEP)), 'The same', 'answering is what this option keeps'],
  ]],
  ['The control centre', [
    [ann(sTiles, cols('ring back', 'press', 'ring on')), 'The ring still does the work', 'a tap in the middle column presses whichever tile is ringed, not the tile under the finger. Opening: hold the middle column'],
    [ann(sTilesBright, `${flick(120, 4, 'down', 38)}${flick(120, 234, 'up', 26)}${finger(183, 81)}`), 'Tap a tile', 'it is pressed and the ring follows the finger. A flick down from the top edge opens the tiles, a flick up closes them'],
    [sTiles, 'Buttons only', 'the hold opens it; left, right and middle work the ring'],
  ]],
  ['The grid: hero and roster', [
    [ann(sGrid, cols('previous', 'open', 'next')), 'The columns again', 'left and right step through the agents, the middle opens the hero'],
    [ann(sGrid, `${finger(96, 70)}${zone(90, 135, 30, 36)}${finger(105, 151)}`), 'Tap the hero, tap an icon', 'the hero opens full screen. A roster icon is a 30 × 36 cell under a 44 fingertip: the nearest icon becomes the hero'],
    [sGrid, 'Buttons only', 'nothing here is an ask'],
  ]],
  ['The shrimp overlay, an approval', [
    [ann(sOver, cols('No', 'nothing', 'Yes')), 'The pills are under their buttons', 'so here the columns and the screen agree: left is No, right is Yes'],
    [ann(sOver, `${zone(0, 0, 120, 46)}${zone(120, 0, 120, 46)}${finger(180, 22)}${flick(120, 150, 'down', 50)}${chip(168, 190, 'it sinks')}`), 'Tap a pill, flick it down', 'each pill answers from half the top band. A flick down sends the shrimp away. Opening it stays the double press'],
    [ann(sOver, `${zone(0, 0, 120, 46)}${zone(120, 0, 120, 46)}${finger(180, 22)}`), 'Tap a pill', 'an approval is an ask, so touch answers it; a tap closes a reply that ends'],
  ]],
];
const touchOptions = {
  file: 'R7TouchOptions', title: 'Touch: three options', over: 'ROUND 7 · TOUCH · THREE OPTIONS · B CHOSEN', h1: 'Touch and the three buttons',
  sub: 'The panel has capacitive touch and the design has never used it. Three ways to add it, on six screens of the language as it is today. A · Mirror: the screen is three columns, one per button. B · Direct: you touch the thing itself and flick the stack. C · Minimal: touch answers an ask and sends a notice away, nothing else. Chosen on 2026-12-10: B, with flicks instead of drags. A and C stay here as history.',
  body: `${LEGEND}
${touchRows.map(([name, cells], i) => `${h2(`${i + 1} · ${name}`)}
${rows3(cells.map(([html, b, r], k) => cellB(html, b, r, OPT[k])))}`).join('\n')}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>A · Mirror</th><th>B · Direct (chosen)</th><th>C · Minimal</th></tr>
<tr><td><b>What you learn</b></td><td>nothing new, if you know the buttons; the columns themselves are invisible</td><td>three things: tap the thing, flick the stack, flick away</td><td>one thing: tap an answer</td></tr>
<tr><td><b>Does the screen do what the finger points at</b></td><td>no: a tap on "Delete" pages away, a tap on a tile presses another tile</td><td class="yes">yes</td><td>yes, where it does anything; most touches do nothing</td></tr>
<tr><td><b>An accident costs</b></td><td>a page turn; a hold of 0.8 s can answer, so a resting thumb can too</td><td>a page turn, or a notice gone. An answer needs a tap on a button</td><td>the same, on fewer screens</td></tr>
<tr><td><b>On the C6</b></td><td>three rectangles and the buttons' clock</td><td>a tap, a flick in four directions, an edge. Nothing follows the finger</td><td>a tap and one flick</td></tr>
<tr><td><b>Left to the buttons</b></td><td>nothing; touch adds nothing either</td><td>power off, the double press, waking from Sleep</td><td>all navigating, the control centre, the grid</td></tr></table>
${rules(
    q('Chosen: B · Direct, as flicks.', 'It is the only one where the screen does what the finger points at, and that is the whole reason to touch a screen. It keeps A\'s virtue underneath: every gesture is one of the presses the OS already knows (a tap is the middle button on the thing you touch, a flick up or down is right or left), so the reducer learns one new thing, a tap on an option. It takes C\'s caution: only a tap on a button acts; a flick only navigates or sends away something that is finished.'),
    q('Why not A:', 'the columns are invisible and they contradict the screen exactly where it matters, on an ask and on the tiles. A hold that answers also makes a resting thumb dangerous.'),
    q('Why not C:', 'a screen that ignores most touches reads as broken, and the control centre was chosen because touch would make it good.'),
    q('B as on a phone, with content that follows the finger, is not on offer:', 'a frame takes about 50 ms on the C6, so a dragged pane would trail the finger. A flick is a decision: recognised after 24 units of travel, then the move the OS already has plays (960 ms). The rules are on R7TouchRules, the sizes on R7TouchTargets.'),
  )}`,
};

// ================================================================================================
// 1 · TOUCH: THE RECOMMENDED RULES
// ================================================================================================
const rule = (frame, tag, title, rowsT, note) => `<div class="rr"><div class="cell"><div class="tag">${tag}</div>${frame}</div><div class="rt"><h3>${title}</h3><table class="t rt-t">${rowsT.map(([a, b2]) => `<tr><td><b>${a}</b></td><td>${b2}</td></tr>`).join('')}</table>${note ? `<p class="q">${note}</p>` : ''}</div></div>`;
const grip = at('left:116px;top:108px;width:112px;height:150px;box-sizing:border-box;border-radius:50%;transform:rotate(-24deg);border:2.5px dashed #1F6FEB;background:rgba(31,111,235,0.3);box-shadow:0 0 0 1.5px #fff', '');
const fwQuiet = { ...CC.fw, s: 'calm' };
const touchRules = {
  file: 'R7TouchRules', title: 'Touch: the chosen rules', over: 'ROUND 7 · TOUCH · CHOSEN · THE RULES', h1: 'Touch the thing, flick the stack',
  sub: 'Option B as a rule set, chosen on 2026-12-10 with every rule agreed as proposed. Every gesture equals a press the OS already has, so the buttons keep working exactly as they do and nothing on the screen is drawn for touch. Seven rules, each beside a screen it applies to.',
  body: `${LEGEND}
${rule(ann(sSplit, `${finger(120, 180)}`), '1 · TAP', 'A tap looks closer', [
    ['On a pane', 'it opens; on the open pane: full screen; at full screen: back to the stack'],
    ['On a strip, a peek', 'the same: it opens, the peek is looked at'],
    ['Equals', 'the middle button, on the thing you touch'],
    ['Fires', 'on release, if the finger moved under 12 units and was down under 0.5 s'],
  ])}
${rule(ann(sAskKeep, finger(...KEEP)), '2 · TAP AN OPTION', 'A tap on an option answers', [
    ['On touch-down', 'the option fills, the other dims (the hold\'s picture, at once)'],
    ['On release inside', 'chosen: "got it" for a second. Slide off first and nothing is answered'],
    ['Equals', 'hold left or right for 0.8 s. Touch needs no hold: a short press navigates, a fingertip on the word cannot'],
    ['Live', 'only while its pane is at rest and has been on screen for 0.4 s, so nothing answers under a finger that was aiming elsewhere'],
  ])}
${rule(ann(sFocusDots, PAGING), '3 · FLICK UP OR DOWN', 'A flick up or down moves through the stack', [
    ['Up', 'the next widget, the pane below, the next agent of a grid'],
    ['Down', 'the previous one'],
    ['Equals', 'right and left: the order the dots show, top to bottom'],
    ['Recognised', 'after 24 units of travel within 0.4 s, mostly straight. Then the ordinary move plays and the dots show for 2 s. Nothing follows the finger'],
  ])}
${rule(ann(sNotice, `${flick(66, 214, 'right', 90)}`), '4 · FLICK TO THE SIDE', 'A flick to the side sends it away', [
    ['On', 'a notice, a settled answer, a quiet outcome: things that are finished. Left or right, both the same'],
    ['Never on', 'an unanswered ask, a working or a calm widget: their owner removes them. There a flick to the side does nothing'],
    ['Equals', 'hold left for 0.8 s, which now says "Dismiss" where it said "Seen"'],
    ['Seeing is not dismissing', 'a notice you opened goes quiet when you leave it and keeps its place (below)'],
  ])}
${rule(ann(sTilesBright, `${zone(0, 0, 240, 24)}${flick(120, 4, 'down', 40)}${flick(120, 234, 'up', 26)}${finger(183, 81)}`), '5 · THE TOP EDGE', 'A flick down from the top edge opens the tiles', [
    ['Starts', 'in the top 24 units, where the buttons are. Anywhere lower, a flick down is the previous widget'],
    ['In the tiles', 'a tap presses a tile and the ring goes with it; a flick up closes them'],
    ['Equals', 'hold middle for 0.8 s; left, right and middle on the ring'],
    ['To be tried on the panel', 'whether an edge of 4 mm is found reliably. If not, it goes and the hold stays'],
  ])}
${rule(ann(sOver, `${zone(0, 0, 120, 46)}${zone(120, 0, 120, 46)}${finger(180, 22)}${flick(120, 150, 'down', 50)}`), '6 · THE SHRIMP OVERLAY', 'While the shrimp is up, touch is the overlay\'s', [
    ['A pill', 'answers; its hit area is half the top band, 120 × 46'],
    ['The bubble, while it listens', 'sends (the middle button)'],
    ['A flick down', 'the shrimp sinks (left: dismiss). A tap anywhere closes a reply that ends'],
    ['Opening it', 'only the double press of the middle button: the microphone opens from a button you can feel, never from a brush of the glass'],
  ])}
${rule(ann(sAsk, `${grip}${chip(172, 216, 'a grip: ignored')}`), '7 · NEVER A GESTURE', 'What touch ignores', [
    ['A touch that rests', 'over 0.5 s it is a grip. Touch has no hold at all, so a thumb on the glass means nothing, also when it moves or lifts later'],
    ['Two contacts or more', 'a palm, a cloth: ignored until 0.5 s after the last one lifts. No gesture uses two fingers'],
    ['A dim or dark screen', 'the first touch only wakes it, as the first press does'],
    ['Asleep by the Sleep tile', 'only a button wakes it. That is how you wipe the screen'],
  ])}
${h2('Seeing and dismissing · agreed')}
${rows3([
    cellB(sSplit, 'News', 'white: an agent is done. It has not been looked at', '1 · A NOTICE'),
    cellB(dev(stack(P(CC.api, 119, 'top'), P(fwQuiet, 119, 'bottom'))), 'Seen: it goes quiet', 'you opened it and left it again: the calm surface, the check stays, and it keeps its place. Nothing is removed', '2 · OPENED, THEN LEFT'),
    cellB(F(CC.api), 'Dismissed: gone', 'a flick to the side, or a hold on left. The other widget takes the screen', '3 · FLICKED AWAY'),
  ])}
${h2('The control centre: what it shows · agreed')}
${rows3([
    cellB(CC2.tiles('hub').replace(`>${DEVICE.name}<`, '>ShrimpOS<'), 'As built', 'the time, and "ShrimpOS" at the right: the same word on every shrimp', 'TODAY'),
    cellB(CC2.tiles('hub'), 'The device\'s name', 'where "ShrimpOS" was. With two shrimps on one hub (a board and the simulator) it says which one this is. "ShrimpOS" has the splash now; the hub\'s name is on the line of the hub tile', 'AGREED'),
    cellB(sShrimpPage, 'This shrimp', 'one tap in, behind the hub tile: the name, the hub, the key, the version, and the two actions "Back" and "Forget" (R7Pair)', 'BEHIND THE HUB TILE'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:190px">Gesture</th><th>Does</th><th style="width:220px">The same on the buttons</th></tr>
<tr><td><b>tap a pane, a strip, a peek</b></td><td>opens it, then full screen, then back to the stack</td><td>middle</td></tr>
<tr><td><b>tap an option, a pill</b></td><td>answers</td><td>hold left or right; in the overlay a short press</td></tr>
<tr><td><b>tap a tile</b></td><td>presses it</td><td>left or right to it, then middle</td></tr>
<tr><td><b>flick up / down</b></td><td>the next / the previous</td><td>right / left</td></tr>
<tr><td><b>flick to the side</b></td><td>dismisses what is finished</td><td>hold left</td></tr>
<tr><td><b>flick down from the top edge</b></td><td>opens the tiles (a flick up closes them)</td><td>hold middle</td></tr>
<tr><td><b>flick down on the overlay</b></td><td>the shrimp sinks</td><td>left</td></tr>
<tr><td><b>a hold, two fingers</b></td><td>nothing</td><td>a hold on a button still means what it means</td></tr></table>
${rules(
    q('Nothing is drawn for touch.', 'No handle at the top edge, no chevrons, no scroll bar. A button of an ask is the only thing that looks pressable, and it is. What touch does show is the answer to a touch: the option fills on touch-down, the ring lands on the tile, the dots come up after a flick.'),
    q('Buttons only:', 'power off (the long hold), opening the overlay to talk (the double press), waking a shrimp put to sleep by the Sleep tile.'),
    q('Touch only:', 'nothing you need. A tap on a tile or on a roster icon is a shortcut for presses that exist. So a shrimp with a dead touch panel, or a board without one, works as today.'),
    q('A long left press "dismisses more than notices":', 'read as: the hold takes things off the screen, while its word said "Seen". Agreed: the two are now apart. Seeing is quiet and by itself: a notice you opened is seen, and it turns calm when you leave it (as it does after five minutes today). Dismissing is on purpose and only for what is finished: a flick to the side or the hold, which says "Dismiss".'),
  )}`,
};

// ================================================================================================
// 1 · TOUCH: TARGET SIZES
// ================================================================================================
const sThirds = dev(stack(P(pasta('calm'), 78.67, 'top'), P(askLong, 78.67), P(apiFull, 78.67, 'bottom')));
const sAccordion = dev(stack(P(CC.api, 34, 'top'), P(CC.fw, 34), P(pasta('calm'), 96), P(mail('calm2'), 34), P(trash('calm'), 34, 'bottom')));
const tileZones = [0, 1, 2].map((cx) => [0, 1].map((cy) => zone(25.5 + cx * 63, 49.5 + cy * 63, 63, 63)).join('')).join('');
const touchTargets = {
  file: 'R7TouchTargets', title: 'Touch: target sizes', over: 'ROUND 7 · TOUCH · CHOSEN · SIZES', h1: 'What a fingertip can hit',
  sub: 'The panel is 38.8 mm across, so one unit is 0.16 mm and a fingertip covers about 44 units (7 mm). The blue ring is that fingertip at the frame\'s scale. Two classes: a target that acts (answers, presses) needs 44 × 44; a target that only navigates may be lower, at the full width.',
  body: `${LEGEND}
${rows3([
    cellB(ann(sAsk, finger(...DELETE)), 'Buttons of 46', '85 × 46 units, 13.7 × 7.4 mm: a target as drawn', 'ACTS · FITS'),
    cellB(ann(sThirds, `${zone(0, 115, 120, 44)}${zone(120, 115, 120, 44)}${finger(167, 137)}`), 'Buttons of 34, in a third', '5.5 mm high: too low as drawn. The hit area grows to 44 and to the middle between the two; the picture stays', 'ACTS · THE HIT AREA GROWS'),
    cellB(ann(sTiles, `${tileZones}${finger(183, 144)}`), 'Tiles of 54', '8.7 mm with 9 between: each tile answers from its 63 × 63 cell', 'ACTS · FITS'),
    cellB(ann(sAccordion, `${finger(120, 17)}${chip(120, 92, 'opens, never acts')}`), 'Strips of 30 to 34', '4.9 to 5.5 mm high at the full width. A tap opens the strip; a miss opens its neighbour and costs one more tap', 'NAVIGATES · LOW IS FINE'),
    cellB(ann(sGrid, `${zone(90, 135, 30, 36)}${finger(105, 151)}`), 'Roster icons', '22 in a cell of 30 × 36 (4.9 × 5.8 mm): under a fingertip in both directions. The nearest icon wins. To be tried on the panel; if it says no, a tap on the roster steps on, as right does', 'NAVIGATES · TO BE TRIED'),
    cellB(ann(sFocusDots, `${finger(220, 120)}${chip(120, 214, 'never a target')}`), 'Dots, badges, the hold mark', 'dots of 8, a badge of 12, the mark of 30: they say something and take no touch', 'NOT A TARGET'),
    cellB(ann(sOver, `${zone(0, 0, 120, 46)}${zone(120, 0, 120, 46)}${finger(180, 22)}`), 'The overlay\'s pills', '56 × 28 as drawn, 4.5 mm high. Each answers from half the top band', 'ACTS · THE HIT AREA GROWS'),
    cellB(ann(sShrimpPage, `${zone(0, 177, 120, 63)}${zone(120, 177, 120, 63)}${finger(167, 199)}`), 'Buttons of 40', '6.5 mm high: the hit area takes the margin below. Here the two actions of "This shrimp" (R7Pair)', 'ACTS · THE HIT AREA GROWS'),
    cellB(ann(sNotice, `${flick(66, 214, 'right', 90)}`), 'A pane itself', 'from a quarter (58 units) up a pane is the target for its own tap and its own flick', 'NAVIGATES · FITS'),
  ])}
<table class="t" style="width:100%"><tr><th>Element</th><th>Drawn (units)</th><th>On the panel</th><th>Touch</th></tr>
<tr><td><b>choice buttons, full</b></td><td>85 × 46</td><td>13.7 × 7.4 mm</td><td class="yes">a target as drawn</td></tr>
<tr><td><b>choice buttons, opened pane and half</b></td><td>85 × 40</td><td>13.7 × 6.5 mm</td><td>hit area 44 high or more, into the padding</td></tr>
<tr><td><b>choice buttons, a third</b></td><td>86 × 34, 8 apart</td><td>13.9 × 5.5 mm</td><td>hit area: the pane's lower 44, split in the middle</td></tr>
<tr><td><b>a tile</b></td><td>54, 9 apart</td><td>8.7 mm</td><td class="yes">a target; cell 63 × 63</td></tr>
<tr><td><b>the overlay's pills</b></td><td>56 × 28</td><td>9.1 × 4.5 mm</td><td>hit area 120 × 46 each</td></tr>
<tr><td><b>a pane, a quarter or more</b></td><td>240 × 58 and up</td><td>9.4 mm and up</td><td class="yes">navigates</td></tr>
<tr><td><b>a strip, a peek</b></td><td>240 × 30 to 34</td><td>4.9 to 5.5 mm high</td><td>navigates only</td></tr>
<tr><td><b>a roster icon</b></td><td>22, cell 30 × 36</td><td>4.9 × 5.8 mm</td><td>navigates, nearest wins; to be tried</td></tr>
<tr><td><b>a list row, a toggle</b></td><td>rows of about 26</td><td>4.2 mm</td><td>not yet: ticking a row by touch needs rows of 44 (a later round)</td></tr>
<tr><td><b>position dots, badges, pips, the hold mark</b></td><td>8, 12, 8 × 4, 30</td><td>1.3 to 4.9 mm</td><td>never</td></tr></table>
${rules(
    q('The minimum for a target that acts:', '44 × 44 units (7.1 mm), measured on its hit area, with at least 8 between the shapes. The hit area may be larger than the picture; two neighbours meet in the middle of their gap.'),
    q('The minimum for a target that navigates:', '30 units high at the full width. A miss there is a wrong pane, which shows at once and costs one tap.'),
    q('Travel:', 'a tap moves under 12 units (2 mm); a flick over 24 (4 mm). In between it is neither and nothing happens.'),
    q('Nothing new is drawn smaller than today,', 'and nothing grows for touch either: the pictures stay, the hit areas do the work.'),
  )}`,
};

// ================================================================================================
// 2 · THE SPLASH AND BOOT SCREEN
// ================================================================================================
const WORD = (c = W) => `<div class="v" style="font-size:36px;line-height:38px;color:${c};white-space:nowrap">ShrimpOS</div>`;
// Sizes the device bakes already: 16/500 (the detail), 17/600 (a button's label), 14/500 and 14/600.
const tline = (text, c, weight = 500, size = 16) => `<div style="font:${weight} ${size}px/${size >= 16 ? 22 : 18}px 'Space Grotesk',sans-serif;color:${c};white-space:nowrap">${fits(text, size, weight, 184)}</div>`;
const tdots = (on, c = W, off = OFF) => `<div style="display:flex;gap:8px;margin-top:10px">${[0, 1, 2].map((i) => `<div style="width:8px;height:8px;border-radius:4px;background:${i < on ? c : off}"></div>`).join('')}</div>`;
// A · the title card: the mark, the word, one line, three dots; centred like the celebration.
const MARK = 88;
const card = ({ mark, lines = [], dots = '', s = 'calm' }) => dev(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center">${mark}<div style="height:6px"></div>${WORD(S[s].fg)}${lines.length ? '<div style="height:4px"></div>' : ''}${lines.join('')}${dots}</div>`, s);
const mShrimp = (c = W, eye = K) => shrimp(MARK, c, eye);
const mAsleep = `<div style="width:${MARK}px;height:${MARK}px;position:relative;flex:none"><div style="position:absolute;left:0;top:${-Math.round(MARK * 0.18)}px">${stateShrimp('idle', Math.round(MARK * 1.18), DIM, K)}</div></div>`;
const mBatt = CC2.battG(MARK, W, K, { level: 0.06 });
const A = {
  boot: card({ mark: mShrimp() }),
  wifi: card({ mark: mShrimp(), lines: [tline('Joining Wi-Fi', DIM)], dots: tdots(1) }),
  hub: card({ mark: mShrimp(), lines: [tline(`Connecting to ${HUB}`, DIM)], dots: tdots(2) }),
  ok: card({ mark: mShrimp(), lines: [tline('Connected', W)], dots: tdots(3) }),
  setup: card({ s: 'need', mark: mShrimp(K, O), lines: [tline('Set me up over USB', K, 600, 17), tline('openshrimp device setup', K, 600, 14)] }),
  lost: card({ mark: mAsleep, lines: [tline('No hub since 14:32', DIM)] }),
  old: card({ mark: iconB('agent', MARK, 'calm', 'warn'), lines: [tline('Hub too old', W, 600, 17), tline('Update your hub', DIM, 500, 14)] }),
  batt: card({ mark: mBatt, lines: [tline('Plug me in', W, 600, 17), tline('Too low to start', DIM, 500, 14)] }),
  pair: card({ s: 'need', mark: mShrimp(K, O), lines: [tline('Ready to pair', K, 600, 17), tline('openshrimp device pair', K, 600, 14)] }),
  pairApp: card({ s: 'need', mark: mShrimp(K, O), lines: [tline('Ready to pair', K, 600, 17), tline('In the app: Pair a shrimp', K, 500, 14)] }),
};
// B · the stage: the word at the top left, the shrimp where the overlay's shrimp lives.
const stg = ({ status, statusC = DIM, shrimpHtml, bubble = '' }) => dev(`<div style="position:absolute;left:30px;right:30px;top:30px">${WORD()}${status ? `<div class="det" style="color:${statusC};margin-top:2px;white-space:nowrap">${fits(status, 16, 500, 180)}</div>` : ''}</div>${shrimpHtml}${bubble}`);
const bShrimp = (mode = 'talk', rise = 1, c) => { const h = D.pop.shrimp(mode, rise); return c ? h.split(O).join(c) : h; };
const bAsleep = at('left:70px;bottom:-36px', stateShrimp('idle', 112, O, K));
const bBub = (text) => D.bub(say(text, 176), 72);
const bDots = (i) => D.bub(D.dotsAt(i), 72, { tail: false });
const Bs = {
  boot: stg({ shrimpHtml: bShrimp('talk', 0.78) }),
  wifi: stg({ status: 'Joining Wi-Fi', shrimpHtml: bShrimp(), bubble: bDots(0) }),
  hub: stg({ status: `Connecting to ${HUB}`, shrimpHtml: bShrimp(), bubble: bDots(1) }),
  ok: stg({ status: 'Connected', statusC: W, shrimpHtml: bShrimp('talk', 0.72) }),
  setup: stg({ shrimpHtml: bShrimp('talk', 1, W), bubble: bBub('Plug me into your computer to set me up.') }),
  lost: stg({ status: 'No hub since 14:32', shrimpHtml: bAsleep }),
  old: stg({ shrimpHtml: bShrimp(), bubble: bBub('Your hub is too old for me. Update it.') }),
  batt: stg({ shrimpHtml: bShrimp(), bubble: bBub('Too little battery. Plug me in.') }),
};
// C · the form of an outcome: only what the catalog has (the big icon with a badge, a name, a
// headline, a detail, steps).
const csteps = (on) => `<div style="display:flex;gap:4px;margin-top:9px">${[0, 1, 2].map((i) => `<div style="flex:1;height:8px;border-radius:4px;background:${i < on ? W : GREY}"></div>`).join('')}</div>`;
const form = ({ icon, status, statusC = DIM, sub, steps = '', name = DEVICE.name }) => dev(`<div class="full">${icon}<div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:11px"><div class="nm">${name}</div><div class="tm" style="color:${DIM}">${DEVICE.version}</div></div><div style="height:3px"></div>${WORD()}${status ? `<div class="det" style="color:${statusC};margin-top:3px;white-space:nowrap">${fits(status, 16, 500, 180)}</div>` : ''}${sub ? `<div class="tm" style="color:${DIM}">${fits(sub, 14, 500, 180)}</div>` : ''}${steps}</div>`);
const handoff = `<svg viewBox="0 0 118 56" width="118" height="56" fill="none" stroke-linecap="round" stroke-linejoin="round" style="display:block" role="img" aria-label="to your computer"><rect x="3" y="11" width="34" height="34" rx="9" stroke="${OFF}" stroke-width="5"/><path d="M47 28h18M57 19l9 9-9 9" stroke="${O}" stroke-width="5"/><rect x="80" y="10" width="30" height="24" rx="5" stroke="${O}" stroke-width="5"/><path d="M73 44h44" stroke="${O}" stroke-width="5"/></svg>`;
const Cs = {
  boot: form({ icon: iconB('agent', 56, 'calm'), steps: csteps(0) }),
  wifi: form({ icon: iconB('agent', 56, 'calm'), status: 'Joining Wi-Fi', steps: csteps(1) }),
  hub: form({ icon: iconB('agent', 56, 'calm'), status: `Connecting to ${HUB}`, steps: csteps(2) }),
  ok: form({ icon: iconB('agent', 56, 'calm', 'check'), status: 'Connected', statusC: W, steps: csteps(3) }),
  setup: form({ icon: handoff, name: 'shrimp', status: 'Set me up over USB', statusC: W, sub: 'openshrimp device setup' }),
  lost: form({ icon: iconB('agent', 56, 'calm', null, DIM), status: 'No hub since 14:32' }),
  old: form({ icon: iconB('agent', 56, 'calm', 'warn'), status: 'Hub too old', statusC: W, sub: 'Update your hub' }),
  batt: form({ icon: iconB('battery', 56, 'calm', 'warn'), status: 'Plug me in', statusC: W, sub: 'Too low to start' }),
};
// ---- the chosen card (2026-12-10): A with an orange shrimp, on a fixed grid ---------------------
// The mark's top is at 32 in every state, so nothing jumps when a line arrives: mark 32 to 120,
// the word 126 to 164, the first line 168 to 190, then the dots (200 to 208) or a second line
// (190 to 208). Black with the orange shrimp while the device gets on by itself; the orange
// surface with a black shrimp when it is your turn; the sleeping shrimp, dimmed, when the hub is
// away. The lit dots stay warm white: the shrimp is the only orange.
const TOP = 32;
const cardN = ({ mark, lines = [], dots = '', s = 'calm' }) => dev(`<div style="position:absolute;inset:0;box-sizing:border-box;padding-top:${TOP}px;display:flex;flex-direction:column;align-items:center">${mark}<div style="height:6px"></div>${WORD(S[s].fg)}<div style="height:4px"></div>${lines.join('')}${dots}</div>`, s);
const N = {
  boot: cardN({ mark: mShrimp(O, K) }),
  wifi: cardN({ mark: mShrimp(O, K), lines: [tline('Joining Wi-Fi', DIM)], dots: tdots(1) }),
  hub: cardN({ mark: mShrimp(O, K), lines: [tline(`Connecting to ${HUB}`, DIM)], dots: tdots(2) }),
  ok: cardN({ mark: mShrimp(O, K), lines: [tline('Connected', W)], dots: tdots(3) }),
  setup: cardN({ s: 'need', mark: mShrimp(K, O), lines: [tline('Set me up over USB', K, 600, 17), tline('openshrimp device setup', K, 600, 14)] }),
  pair: cardN({ s: 'need', mark: mShrimp(K, O), lines: [tline('Ready to pair', K, 600, 17), tline('openshrimp device pair', K, 600, 14)] }),
  pairApp: cardN({ s: 'need', mark: mShrimp(K, O), lines: [tline('Ready to pair', K, 600, 17), tline('In the app: Pair a shrimp', K, 500, 14)] }),
  lost: cardN({ mark: mAsleep, lines: [tline('No hub since 14:32', DIM)] }),
  old: cardN({ mark: `<div style="position:relative;width:${MARK}px;height:${MARK}px;flex:none">${mShrimp(O, K)}<div style="position:absolute;right:-19px;bottom:-3px">${B.badge('warn', 39, 'calm')}</div></div>`, lines: [tline('Hub too old', W, 600, 17), tline('Update your hub', DIM, 500, 14)] }),
  batt: cardN({ mark: mBatt, lines: [tline('Plug me in', W, 600, 17), tline('Too low to start', DIM, 500, 14)] }),
};
const CHOSEN = [
  [N.boot, 'The first second', 'black, the orange shrimp and the word; drawn by the device before anything is connected', '1 · COLD BOOT'],
  [N.wifi, 'Joining Wi-Fi', 'one dim line, and the first of three dots in warm white. The shrimp is the only orange', '2 · JOINING WI-FI'],
  [N.hub, 'The hub, by its name', 'the second dot', '3 · CONNECTING TO THE HUB'],
  [N.ok, 'Connected', 'the line in white, all three dots; held until the splash has been up for 1.2 s, then the scene', '4 · CONNECTED'],
  [N.setup, 'Not set up', 'your turn, so the whole screen is orange and the shrimp is black: what to do, and the command', '5 · NOT SET UP · YOUR TURN'],
  [N.pair, 'Ready to pair', 'your turn again: full orange, a black shrimp. With the phone app the second line names the place to tap (R7Pair)', '6 · READY TO PAIR · YOUR TURN'],
  [N.lost, 'The hub is away', 'the shrimp sleeps and has lost its colour: dim grey, as first drawn. The line says since when. No alarm', '7 · HUB AWAY'],
  [N.old, 'The hub needs an update', 'black and the orange shrimp, with a warning badge: something has to be done elsewhere', '8 · HUB TOO OLD'],
  [N.batt, 'Too low to start', 'the battery in the mark\'s place for 3 s, then off; on the cable it boots', '9 · LOW BATTERY AT BOOT'],
];
// The first pass's three treatments, as they were drawn (A with its white shrimp, centred).
const SPLASH = [
  ['boot', 'COLD BOOT', 'The first second', ['the mark and the word, nothing else; drawn by the device before anything is connected', 'the word at the top left; the shrimp is on its way up from the bottom edge (640 ms)', 'the shrimp as the big icon, the device\'s name and the version, three empty steps']],
  ['wifi', 'JOINING WI-FI', 'Joining Wi-Fi', ['one dim line and three dots: the first is lit', 'the line under the word; the shrimp is up and the three dots move in its bubble, as when it thinks', 'the line as the detail; the first step is filled']],
  ['hub', 'CONNECTING TO THE HUB', 'The hub, by its name', ['the second dot', 'the same bubble; only the line changes', 'the second step']],
  ['ok', 'CONNECTED', 'Connected', ['all three, the line in white for a beat; then the scene', 'the shrimp sinks; the scene comes up behind it', 'a check on the icon, three steps']],
  ['setup', 'NO WI-FI YET · THE FIRST TIME', 'Not set up', ['your turn, so the surface is orange: what to do and the command', 'the shrimp says it. It is white until the shrimp is paired', 'black, as a handed-off step is: the hand-off glyph, the line and the command']],
  ['lost', 'HUB NOT FOUND OR LOST', 'The hub is away', ['the shrimp sleeps and the line says since when. Calm: a laptop that is closed every evening is no alarm', 'the same, asleep at the bottom edge', 'the icon goes pale; no badge, nothing has failed']],
  ['old', 'HUB TOO OLD', 'The hub needs an update', ['a warning badge on the mark, and what to do', 'the shrimp says it', 'the warning badge, as on any widget']],
  ['batt', 'LOW BATTERY AT BOOT', 'Too low to start', ['the battery in the mark\'s place for 3 s, then off; on the cable it boots', 'the shrimp says it, then the power goes', 'the battery icon with the warning']],
];
const risingOver = (frame) => ann(frame, at(`left:0;right:0;bottom:0;height:112px;background:${GREY};box-sizing:border-box;padding:0 30px 6px;display:flex;flex-direction:column;justify-content:center`, `<div style="opacity:0.45">${content(CC.api, 'half', 87).html}</div>`));
// While the link is down: today's strip at the bottom edge, with another word.
const reconnecting = dev(stack(P(CC.api, 204, 'top'), P({ s: 'calm', kind: 'device', name: 'Reconnecting', head: HUB }, 34, 'bottom')));
const splash = {
  file: 'R7Splash', title: 'The splash and boot screen', over: 'ROUND 7 · THE SPLASH · A CHOSEN · WITH AN ORANGE SHRIMP', h1: 'ShrimpOS starts',
  sub: 'What the device shows from power-on until the hub\'s first scene, and when it cannot get there. Chosen on 2026-12-10: A · the title card, "but with an orange shrimp". Black and the orange shrimp while the device gets on by itself; the full orange screen with a black shrimp when it is your turn ("I also like the full orange for your turn"); the sleeping shrimp, dimmed, when the hub is away. First every state in the chosen colours, then the way into the scene, then the three treatments of the first pass as history.',
  body: `${h2('The chosen splash: every state')}
${rows3(CHOSEN.map(([html, b, r, tag]) => cellB(html, b, r, tag)))}
${rules(
    q('The colour logic:', 'black with the orange shrimp: the device is getting on by itself (boot, joining Wi-Fi, connecting, connected, hub too old). Full orange with a black shrimp: your turn (not set up, ready to pair). The sleeping shrimp, dimmed: the hub is away. The battery has no shrimp at all.'),
    q('The rule "white is the OS, orange is the assistant" is dropped.', 'The shrimp of the splash is orange from the first second. "Here I am." after the pairing is still the hand-over from the phone (R7Pair), but it is no longer the orange shrimp\'s first appearance.'),
    q('Nothing jumps:', 'the mark\'s top is at 32 in every state, so the shrimp and the word stand still while the lines and the dots under them change. (The first pass centred each state, and the shrimp moved by 22 units when the first line arrived.)'),
    q('Hub away keeps the grey of the first pass:', 'the user\'s word is "dimmed". Drawn as before: the shrimp asleep in the dim grey, its colour gone with the hub. If the orange shrimp at half strength was meant, it is one colour to change.'),
  )}
${h2('Into the scene, and when the hub goes away')}
${rows3([
    cellB(N.ok, 'Connected', 'held until the splash has been up for 1.2 s in all, so it never flashes by', '1 · CONNECTED'),
    cellB(risingOver(N.ok), 'The first pane comes up', 'the scene arrives as a scene always arrives on an empty screen: its first pane grows from the bottom edge, over the splash (960 ms). Nothing new to build', '2 · THE ARRIVAL'),
    cellB(F(CC.api), 'The hub\'s scene', 'the splash is gone. With no widget at all the screen is the empty state (R7Empty), never the splash', '3 · THE SCENE'),
    cellB(reconnecting, 'Reconnecting', 'the link is down: after 3 s today\'s strip rises at the bottom edge over the last scene. Its word is "Reconnecting" where it said "No hub"', '4 · THE LINK DROPS'),
    cellB(N.lost, 'After two minutes', 'still no hub: the stale scene gives way to the sleeping card. It follows the screen\'s dim and off timers like every calm screen', '5 · HUB AWAY'),
    cellB(N.hub, 'The hub is back', 'from the sleeping card the splash connects again (dots two and three); from the strip the strip just sinks', '6 · BACK AGAIN'),
  ])}
${rules(
    q('The connecting state:', 'three steps (Wi-Fi, the hub, ready). One 8-unit dot is redrawn per step; nothing else moves.'),
    q('Touch:', 'nothing on the splash takes a tap. The top edge still opens the tiles, as the hold does.'),
  )}
${h2('History · the first pass: A · the title card (chosen, then recoloured), B · the stage, C · the outcome form')}
${SPLASH.map(([k, tag, bold, notes], i) => `${rows3([A, Bs, Cs].map((set, j) => cellB(set[k], bold, notes[j], i === 0 ? `${['A · CHOSEN', 'B · THE STAGE', 'C · OUTCOME FORM'][j]} · ${tag}` : tag)))}`).join('\n')}
${rules(
    q('Why A · the title card:', 'the word is the headline and the shrimp is the biggest thing on the screen (88 units, whole). It is centred, which only the celebration is, so the two elevated moments of the device look related and neither looks like a widget. It costs the least: one glyph, one word, one line of text, three dots. In this history its shrimp is still white.'),
    q('B · the stage', 'has the most character and hands over to the scene most beautifully (the shrimp sinks, the scene rises). It costs the overlay\'s machinery before a hub is there, shows less of the shrimp (47 units above the edge), and a bubble at every boot is more talk than "playful, not noisy" wants. Kept for one moment, the one after pairing.'),
    q('C · the outcome form', 'is the cheapest and the most consistent, and it is what today\'s "No hub" screen already is with another headline. It reads as one more widget, not as the device starting.'),
  )}`,
};

// ================================================================================================
// 3 · THE PAIRING MOMENT
// ================================================================================================
// The QR code of ADR 0010: openshrimp:pair?v=1&k=<key>&s=<secret>. The key and the secret here
// are made up (a counting pattern), 32 and 16 bytes as the real ones are: 90 characters.
const SAMPLE_KEY = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255)).toString('base64url');
const SAMPLE_SECRET = Buffer.from(Array.from({ length: 16 }, (_, i) => (i * 53 + 7) & 255)).toString('base64url');
const PAIR_URI = `openshrimp:pair?v=1&k=${SAMPLE_KEY}&s=${SAMPLE_SECRET}`;
const qr = QR.encode(PAIR_URI, 'M');
const CODE = '481 516', CODE2 = '730 284';
const pairLine = (right) => line(kicon('device', 22, W, K), 'Pair', tm(right));
// P1 · one white screen: the code, the digits under it.
const p1 = dev(`<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;box-sizing:border-box;padding-top:19px">${QR.svg(qr, 3)}<div class="v" style="font-size:36px;line-height:38px;margin-top:7px;white-space:nowrap">${CODE}</div><div class="tm" style="color:${DIMW}">Pairing with ${HUB}</div></div>`, 'note');
// P2 · two panes: the code in a white pane, the digits in a black one under it.
const p2 = (code, right = HUB) => dev(stack(
  `<div class="pane" style="background:${W};height:148px;align-items:center;padding:0">${QR.svg(qr, 3)}</div>`,
  `<div class="pane" style="background:#000;color:${W};height:90px;padding-bottom:6px">${pairLine(right)}<div class="v" style="font-size:40px;line-height:42px;margin-top:2px;white-space:nowrap">${fits(code, 40, 700, 180, -0.03)}</div></div>`));
// P3 · two columns: the code at the left, the digits in two rows at the right.
const p3 = dev(`<div style="position:absolute;inset:0;display:flex;gap:2px;background:#000"><div style="width:150px;flex:none;background:${W};display:flex;align-items:center;justify-content:center">${QR.svg(qr, 3)}</div><div style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center">${kicon('device', 22, W, K)}<div class="v" style="font-size:36px;line-height:38px;margin-top:8px">481</div><div class="v" style="font-size:36px;line-height:38px">516</div><div class="tm" style="color:${DIM};margin-top:6px">${HUB}</div></div></div>`);
const qrLarge = dev(`<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center">${QR.svg(qr, 4)}</div>`, 'note');
// The device's own outcome screens (the big icon with a badge, a name, a headline).
const out = ({ kind = 'device', mark, name, right, head, opts, detail, extra = '' }) => dev(`<div class="full">${iconB(kind, 56, 'calm', mark)}<div style="display:flex;align-items:baseline;justify-content:space-between;margin-top:11px"><div class="nm">${name}</div>${right ? tm(right) : ''}</div><div style="height:3px"></div>${headHtml(fitHead(head, opts, 180))}${detail ? `<div class="det" style="color:${DIM};margin-top:3px;white-space:nowrap">${fits(detail, 16, 500, 180)}</div>` : ''}${extra}</div>`);
const countdown = (p) => `<div style="height:8px;border-radius:4px;background:${GREY};overflow:hidden;margin-top:9px"><div style="height:8px;width:${Math.round(p * 100)}%;background:${W};border-radius:4px"></div></div>`;
const think = `<div style="display:flex;gap:9px;margin-top:14px">${[0, 1, 2].map((i) => `<div style="width:10px;height:10px;border-radius:5px;background:${i === 1 ? W : OFF}"></div>`).join('')}</div>`;
const checking = dev(`<div class="full">${pairLine(HUB)}<div style="height:10px"></div>${headHtml(fitHead('Checking the code', [[36, 2]], 180))}${think}</div>`);
const CONF = [[44, 38, 10, W, 20], [182, 32, 12, O, -15], [200, 96, 8, W, 40], [28, 112, 9, O, 30], [114, 20, 7, DIM, 10], [204, 158, 7, O, 25], [38, 172, 6, DIM, -20]];
const confetti = CONF.map(([x, y, s, c, r]) => at(`left:${x}px;top:${y}px;width:${s}px;height:${s}px;background:${c};transform:rotate(${r}deg)`, '')).join('');
const paired = dev(`${confetti}<div style="position:absolute;left:0;right:0;top:52px;display:flex;flex-direction:column;align-items:center"><svg viewBox="0 0 48 48" width="64" height="64" style="display:block" role="img" aria-label="Success"><circle cx="24" cy="24" r="24" fill="${W}"/><path d="M14 25l7 7 13-15" fill="none" stroke="#000" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="v" style="font-size:36px;line-height:38px;margin-top:10px">Paired</div><div class="det" style="color:${DIM}">with ${HUB}</div></div>`);
const hereIAm = over(paired, `${D.pop.shrimp('talk')}${D.bub(say('Here I am.', 176), 72)}`);
// A wrong code shows for 2 s, then the new code at once (the first pass waited 10 s with a bar).
const wrongAt = (n) => out({ mark: 'cross', name: 'Pair', right: `${n} of 3`, head: 'Wrong code', opts: [[36, 1], [28, 1]], detail: n < 3 ? 'A new code follows' : 'That was the third' });
const wrong = wrongAt(1);
const paused = out({ mark: 'cross', name: 'Pair', right: '3 of 3', head: 'Pairing paused', opts: [[28, 2]], detail: 'Press or tap to retry' });
const cantVerify = out({ mark: 'warn', name: HUB, right: 'retrying', head: 'Can\'t verify the hub', opts: [[28, 2]], extra: `<div style="height:10px"></div>${hint('m', 'This shrimp')}` });
const forgetAsk = F({ s: 'need', kind: 'device', mark: 'ask', name: DEVICE.os, head: `Forget ${HUB}?`, choice: ['Cancel', 'Forget'] });
const QR_ROWS = [[4, 33], [5, 37], [6, 41], [7, 45]].map(([v, n]) => { const c = QR.capacity(v, 'M'), mm = (u) => (u * 38.8 / 240).toFixed(1); return `<tr><td><b>${v}${v === qr.version ? ' (drawn)' : ''}</b></td><td>${n}</td><td>${n * 3} · ${mm(n * 3)} mm</td><td>${n * 3.5} · ${mm(n * 3.5)} mm</td><td>${n * 4} · ${mm(n * 4)} mm</td><td>${c.bytes} bytes, or ${c.alnum} capitals and digits</td></tr>`; }).join('');
// A time line: rows of segments, their widths in proportion to their seconds. Kinds: k (black,
// the default), o (orange), w (white), g (grey: someone else's screen), x (nothing shows).
const tl = (rowsT) => `<div class="tl">${rowsT.map(([label, segs]) => `<div class="tlr"><div class="tll">${label}</div><div class="tlb">${segs.map(([text, secs, kind = 'k']) => `<div class="tls ${kind}" style="flex:${secs} 1 0">${text}</div>`).join('')}</div></div>`).join('')}</div>`;
const TL_WRONG = tl([
  ['First pass · 10 s', [['check', 0.8, 'g'], ['"Wrong code" and a bar · 10 s', 10], ['the new code', 3.2, 'w']]],
  ['Chosen · 2 s', [['check', 0.8, 'g'], ['wrong · 2 s', 2], ['the new code, at once · "2 of 3" in its byline', 11.2, 'w']]],
]);
const TL_HAND = tl([
  ['The phone', [['goodbye · 2 s', 2, 'g'], ['sinks', 0.64, 'g'], ['', 0.3, 'x'], ['the app goes on', 6.3, 'x']]],
  ['The shrimp', [['"Paired" · confetti, no shrimp · 3 s', 2.94], ['rises', 0.64, 'o'], ['"Here I am." · 4 s', 4, 'o'], ['sinks', 0.64, 'o'], ['scene', 0.96, 'w']]],
]);
const sinking = over(paired, D.pop.shrimp('talk', 0.4));
const pairing = {
  file: 'R7Pair', title: 'The pairing moment', over: 'ROUND 7 · PAIRING · P2 CHOSEN · ON THE DEVICE', h1: 'A new shrimp pairs',
  sub: 'ADR 0010: a shrimp that is not paired shows a QR code and six digits, both together for now. The phone scans the code, or you type the digits on the hub\'s side; there is no Yes on the shrimp. Chosen on 2026-12-10: P2 · two panes. The flow around it in P2 and in the splash\'s new colours: waiting, checking, the celebration and the hand-over, a wrong code (now 2 s, not 10), a hub that cannot be verified, and "Forget". The codes on this board are real and scan.',
  body: `${h2('The pairing screen, three ways · P2 chosen')}
${rows3([
    cellB(p1, 'One white screen', 'the code and under it the digits at 36, on the notice surface as round 4 drew it. The brightest of the three, and the digits are the smallest', 'P1 · ONE WHITE SCREEN'),
    cellB(p2(CODE), 'Two panes', 'the split the language already has: the code in a white pane of 148, the digits at 40 in a black pane with the byline "Pair" and the hub\'s name', 'P2 · TWO PANES · CHOSEN'),
    cellB(p3, 'Two columns', 'the code at the left, the digits in two rows of three at the right. The digits read well, but a white column from edge to edge is a lot of light for a code of 20 mm', 'P3 · TWO COLUMNS'),
  ])}
${h2('How large the code can be')}
<table class="t" style="width:100%"><tr><th>Version</th><th>Modules</th><th>3 units a module (6 px, 0.49 mm)</th><th>3.5 units (7 px, 0.57 mm)</th><th>4 units (8 px, 0.65 mm)</th><th>Carries at level M</th></tr>${QR_ROWS}</table>
${rules(
    q('What is drawn:', `the address of ADR 0010, <code>openshrimp:pair?v=1&amp;k=…&amp;s=…</code> with a 32-byte key and a 16-byte secret: ${PAIR_URI.length} characters, version ${qr.version} at level ${qr.level}, ${qr.size} modules. At 3 units a module it is ${qr.size * 3} units, ${(qr.size * 3 * 38.8 / 240).toFixed(1)} mm, beside digits of 36 to 40. A module is a whole number of pixels (6), so the code is sharp.`),
    q('Does a phone read it:', 'as a rule of thumb a phone reads a code from up to ten times its width, 20 cm for this one, and modules of half a millimetre are well above what its camera resolves at that distance. The boards\' codes decode from the rendered images. The panel is still to be tried with two or three phones: an AMOLED flickers and reflects.'),
    q('If 20 mm is too small:', 'a tap on the code shows it alone at 4 units a module (164 units, 26.5 mm; below). If that is not enough either, the address gets shorter: in capitals and digits it fits version 5 (37 modules).'),
  )}
${h2('The flow, in P2 and the new colours')}
${rows3([
    cellB(N.pair, 'Ready to pair', 'Wi-Fi is joined, no hub has opened its five minutes yet. Your turn: full orange, a black shrimp. The command is the one way in today', '1 · WAITING FOR THE HUB · TODAY'),
    cellB(N.pairApp, 'With the phone app', 'the same screen once the app exists: it names the place to tap', '1 · WAITING · WITH THE APP'),
    cellB(p2(CODE), 'The code and the digits', 'a hub has opened a pairing: orange gives way to the white pane and the black one. Nothing on this screen is orange', '2 · THE CODE'),
    cellB(ann(qrLarge, ''), 'A tap on the code', 'the code alone, 26.5 mm, for a phone that struggles. A tap or any button goes back to both', '2 · THE CODE, LARGER'),
    cellB(checking, 'Checking', 'the digits were typed or the code was scanned; the shrimp and the hub prove it to each other. Under a second', '3 · CHECKING'),
    cellB(paired, 'Paired', 'confetti, a check and the hub\'s name, for 3 s. No shrimp: on the phone it is still saying goodbye', '4 · THE CELEBRATION · 3 s'),
    cellB(hereIAm, '"Here I am."', 'the phone\'s shrimp has sunk; after a beat it rises here (640 ms), in the overlay of round 5, over the celebration cut to half. One line, so it stays 4 s', '5 · THE HAND-OVER'),
    cellB(sinking, 'It sinks', '640 ms, as it rose. The celebration is still under the dim', '6 · IT SINKS'),
    cellB(risingOver(paired), 'The hub\'s scene arrives', 'its first pane grows from the bottom edge over the celebration (960 ms). With no widget yet: the empty state (R7Empty)', '7 · THE SCENE'),
  ])}
<div class="cap" style="padding:0 20px">The hand-over in time <span>· the phone's numbers are round 6's: 2 s of goodbye, 640 ms to sink, a beat of 300 ms with no shrimp anywhere</span></div>
${TL_HAND}
${rules(
    q('Chosen: P2 · two panes.', 'The digits are the largest of the three (40 units, 4.6 mm capitals: readable from 70 cm), on black, where the device is calm. Only the code is white, and no larger than it has to be. It is a split, which the device already draws, and its byline is the place for the hub\'s name and the count of tries.'),
    q('The colours through the pairing:', 'full orange with a black shrimp while it is your turn; black and white for the code; black for the celebration, with no shrimp; then the orange shrimp on black. Before the pairing the shrimp is black on orange, after it orange on black: the same shrimp, and the surface says whose turn it is.'),
    q('"Here I am." is the hand-over, not a first appearance:', 'the splash\'s shrimp is orange from the first second now. What the moment still says: the shrimp that sank on the phone is the one that rises here. It is never on both screens, and never twice on one. Pairing from the command line plays the same frames.'),
    q('The hand-over meets the phone:', 'the phone shows "Paired", its shrimp says goodbye for two seconds and sinks (640 ms); a beat of 300 ms; then the shrimp rises on the device. So the device celebrates for those 3 s without a shrimp.'),
    q('One difference to the phone round\'s drawing:', 'there the overlay rises over the code. Here the code has given way to "Paired" by then, so it rises over the celebration.'),
    q('Later, its own round:', 'the onboarding after "Here I am." (the shrimp explains the buttons, the home screen, the control centre and push to talk). Until then it sinks after its line.'),
  )}
${h2('A wrong code: 2 s, then the new code')}
${rows3([
    cellB(p2(CODE), 'The first code', 'the hub\'s name in the byline: nothing has gone wrong yet', '1 · THE FIRST TRY'),
    cellB(wrong, 'Wrong code', 'for 2 s: long enough to read two words. The orange cross is the only orange. No bar, no countdown', '2 · WRONG · 2 s'),
    cellB(p2(CODE2, '2 of 3'), 'The new code, at once', 'other digits, another QR secret. "2 of 3" stands where the hub\'s name was and stays for as long as the code does: the failure is still in view', '3 · THE SECOND TRY'),
    cellB(wrongAt(3), 'The third wrong code', 'the same 2 s', '4 · WRONG AGAIN · 2 s'),
    cellB(paused, 'After three', 'it stops asking. A tap anywhere or any button starts again with three new tries', '5 · PAUSED'),
  ])}
${TL_WRONG}
${rules(
    q('"Why do we wait 10s in between, it seems quite long."', 'It was. "Wrong code" now shows for about 2 s, the time it takes to read it, then the new code stands there at once. What the 10 s were for (seeing that something failed) the byline does: "2 of 3" stays on the code\'s screen.'),
    q('A wrong code is no alarm:', 'black, the cross badge, two words. After three the shrimp stops by itself (ADR 0010: three tries, then a press). The ADR still says 10 s; a builder amends it.'),
  )}
${h2('A hub that cannot be verified, and "Forget" · agreed as drawn')}
${rows3([
    cellB(cantVerify, 'Can\'t verify the hub', 'a paired shrimp whose hub answers with another key. It keeps trying and never forgets the hub by itself. Middle, or a tap, opens "This shrimp"', 'CAN\'T VERIFY THE HUB'),
    cellB(shrimpPage([['Hub', 'can\'t verify'], KEYROW, OSROW], ['Back', 'Forget']), 'This shrimp', 'behind the hub tile of the control centre, with two actions as the buttons of an ask: tap one, or hold left or right. Not paired, the second one reads "Pair"', 'FORGET · WHERE IT LIVES'),
    cellB(forgetAsk, 'It asks first', 'the OS\'s own question, answered like every question. Then the shrimp is back at "Ready to pair"', 'FORGET · THE CONFIRM'),
  ])}
${rules(
    q('"Can\'t verify the hub" has no button that pairs again:', 'the shrimp cannot tell a hub that was reset from someone in between, so the way out is a deliberate one, two steps away: "This shrimp", "Forget", a confirm.'),
    q('Touch here:', 'a tap on the code enlarges it; a tap retries after three wrong codes; "Back" and "Forget" are buttons of 40 with a hit area of 63. Everything also works with the three buttons.'),
  )}`,
};

// ================================================================================================
// 4 · THE EMPTY STATE
// ================================================================================================
// "Currently if there are no widgets it looks like the screen is turned off." Three marks for a
// hub that is there with nothing to show. Each drifts by a position step, follows the screen's
// dim and off timers, and is covered by the first pane that arrives.
const OD = '#80351F'; // orange at 50 %: the colour the overlay's dim gives the accent
const scaleHex = (h, f) => `#${[1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * f).toString(16).padStart(2, '0')).join('')}`;
// The panel at its dim level (48 of 255, a fifth of the light): drawn at half of each value,
// which is about how that looks beside the full one.
const panelDim = (html, f = 0.5) => html.replace(/#[0-9A-Fa-f]{6}\b/g, (h) => scaleHex(h, f));
const EM = 36; // E1's shrimp: the heavy cut of the glyph, as below 40 everywhere
// The paths of the marks' centres. E2's block is large, so its board shows the room the block
// slides round instead (E2R, drawn 4 units outside the room of 180 × 160 so the line clears the
// digits): the same thing, seen from its edges.
const E1P = [72, 72, 168, 168], E2P = [84, 76, 156, 164], E2R = [26, 36, 214, 204], E3P = [48, 48, 192, 192];
const e1 = (cx = 104, cy = 72) => dev(at(`left:${cx - EM / 2}px;top:${cy - EM / 2}px`, shrimp(EM, OD, K, true)));
const E2W = 108, E2H = 72;
const e2 = (cx = 84, cy = 112, time = DEVICE.time) => dev(at(`left:${cx - E2W / 2}px;top:${cy - E2H / 2}px`, `${shrimp(22, OD, K, true)}<div class="v" style="font-size:44px;line-height:46px;margin-top:4px;color:${DIM};white-space:nowrap">${fits(time, 44, 700, E2W, -0.03)}</div>`));
const e3 = (cx = 148, cy = 48, c = DIM) => dev(at(`left:${cx - 4}px;top:${cy - 4}px;width:8px;height:8px;border-radius:4px;background:${c}`, ''));
// A path: where the mark's centre goes, clockwise, and how fast.
const drift = ([x0, y0, x1, y1], labels, ly = 206) => `<svg viewBox="0 0 240 240" width="240" height="240" style="position:absolute;left:0;top:0" fill="none" stroke="${BLUE}" stroke-linecap="round" stroke-linejoin="round"><rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" stroke-width="2" stroke-dasharray="5 5"/><path d="M${(x0 + x1) / 2 - 5} ${y0 - 6}l8 6-8 6M${x1 - 6} ${(y0 + y1) / 2 - 5}l6 8 6-8M${(x0 + x1) / 2 + 5} ${y1 - 6}l-8 6 8 6M${x0 - 6} ${(y0 + y1) / 2 + 5}l6-8 6 8" stroke-width="2.5"/></svg>${labels.map((t, i) => chip(120, ly + i * 19 - (labels.length - 1) * 19, t)).join('')}`;
const emptyRise = ann(e1(), at(`left:0;right:0;bottom:0;height:112px;background:${GREY};box-sizing:border-box;padding:0 30px 6px;display:flex;flex-direction:column;justify-content:center`, `<div style="opacity:0.45">${content(CC.api, 'half', 87).html}</div>`));
const LIT = { e1: 400, e2: '1,850', e3: 'about 50' }; // square units lit, measured from the rendered frames (see below)
const empty = {
  file: 'R7Empty', title: 'The empty state', over: 'ROUND 7 · THE EMPTY STATE · THREE OPTIONS', h1: 'Nothing to show, and still on',
  sub: 'New in the second pass. The user: "Currently if there are no widgets it looks like the screen is turned off." So a hub that is there with nothing to show gets a mark: small, calm, and inside "black when nothing needs you". Three options: E1 · the shrimp alone, E2 · the time with a small shrimp, E3 · a dot that breathes. Each at full brightness and dimmed, with its drift against burn-in, what the off-timer does, how the first widget arrives, and how it is told from the splash. Recommended: E1.',
  body: `<div class="leg"><span><i class="lg" style="border:2px dashed ${BLUE}"></i>where the mark's centre goes (for E2: the room its block moves in), with the direction</span><span><b style="color:${BLUE}">Blue is the board's, never on the screen.</b></span></div>
${h2('1 · At full brightness')}
${rows3([
    cellB(e1(), 'A small shrimp, turned down', `the glyph at ${EM} units (5.8 mm) in the orange at half strength: the shrimp of the splash, a third of its size and half as bright. Nothing to read`, 'E1 · THE SHRIMP · RECOMMENDED'),
    cellB(e2(), 'The time, signed by the shrimp', 'the time at 44 in the dim grey, a shrimp of 22 over it. A desk clock while nothing happens; the minute is redrawn when it turns', 'E2 · THE TIME AND A SHRIMP'),
    cellB(e3(), 'One dot', 'a dot of 8 units (1.3 mm) in the dim grey, the size of a position dot. It breathes: the panel\'s brightness goes down to 40 % and back, 8 s a breath', 'E3 · A DOT THAT BREATHES'),
  ])}
${h2('2 · Dimmed: after 2 minutes, the panel at its dim level')}
${rows3([
    cellB(panelDim(e1()), 'Still a shrimp', 'the whole panel goes to its dim level, as with any scene. The mark has no dim form of its own', 'E1 · DIMMED'),
    cellB(panelDim(e2()), 'Still readable', 'digits of 44 hold up when dimmed; the small shrimp nearly goes', 'E2 · DIMMED'),
    cellB(panelDim(e3(148, 48, scaleHex(DIM, 0.7))), 'Nearly nothing', 'the breath goes on between the dim level and less; at the bottom of a breath the dot is hard to find', 'E3 · DIMMED'),
  ])}
${h2('3 · How it drifts')}
${rows3([
    cellB(ann(e1(), drift(E1P, ['2 units every 15 s', 'a lap in 48 min'])), 'Round a square', 'the shrimp\'s centre goes round a square of 96 units in the middle of the screen, clockwise: one step of 2 units (0.3 mm) every 15 s. Too slow to see move; no pixel is lit for more than 4.5 min of a lap', 'E1 · THE PATH'),
    cellB(ann(e2(E2P[0], E2P[1]), drift(E2R, ['4 units every minute', 'a lap in 80 min'], 172)), 'With the minute', 'the block is 108 × 72, so it slides round the inside of a room of 180 × 160 (its centre goes round 72 × 88). It steps 4 units when the minute turns: position and digits are one redraw a minute', 'E2 · THE ROOM IT MOVES IN'),
    cellB(ann(e3(), drift(E3P, ['2 units a breath', 'a lap in 38 min'], 130)), 'A wide square', 'the dot is tiny, so it may go further out: a square of 144. One step at the bottom of each breath, where it is least seen', 'E3 · THE PATH'),
  ])}
${rules(
    q('No animation:', 'a drift is a position step. Per step the device clears the mark\'s old box and draws it 2 or 4 units on: for E1 a box of 40 units, under 3 % of a full redraw, four times a minute. Where the mark stands comes from the clock (the step number is the seconds since boot divided by the period), so nothing has to be remembered, and after a sleep it is somewhere else.'),
    q('Why a square in the middle:', 'the mark stays clear of the rounded corners, of the top edge where the hold\'s mark shows, of the right edge where the position dots show, and of the bottom edge where a pane or the "Reconnecting" strip comes up.'),
  )}
${h2('4 · When the off-timer fires (in E1; the same for all three)')}
${rows3([
    cellB(dev(''), 'Off', 'after 3 min without a press or news the panel sleeps, as with every scene: nothing is lit, nothing burns, the battery is spared. The mark does not hold the screen on, and it is no reason to wake it', 'AFTER 3 MIN · OFF'),
    cellB(e1(168, 126), 'A button or a touch', 'the first one only wakes, as always. The mark is back at full brightness, further along its path', 'A PRESS OR A TOUCH · AWAKE'),
    cellB(F(CC.docsAsk), 'Or something needs you', 'a widget that asks or has news wakes the screen as it does today. A calm widget that arrives in the dark waits for you', 'AN ASK ARRIVES · AWAKE'),
  ])}
${rules(
    q('Recommended: the empty state follows the same dim and off timers as every scene', '(the user\'s setting: dim after 2 min, off after 3). It answers "is it on?" for the three minutes after you last touched it or something last happened, and again the moment you press or touch. Holding the screen on for a mark would spend the battery and the panel on saying nothing. So after 3 minutes an empty shrimp is black for real, exactly as one with five widgets is.'),
    q('If the off-timer is set to "never"', '(a shrimp on the cable), the mark stays, dimmed, and this is what the drift is for: it is the only screen that can stand for hours.'),
  )}
${h2('5 · The first widget arrives (in E1; the same for all three)')}
${rows3([
    cellB(e1(), 'Nothing to show', 'the hub is there and has no widget for this shrimp', '1 · EMPTY'),
    cellB(emptyRise, 'The first pane grows', 'from the bottom edge, as the first pane on an empty screen always does (960 ms). The mark does nothing: it stands where it is until the pane covers it', '2 · THE ARRIVAL'),
    cellB(F(CC.api), 'The scene', 'the mark is gone; it never shows beside a widget. When the last widget leaves, its pane shrinks into the bottom edge and the mark stands behind it again', '3 · THE SCENE'),
  ])}
${h2('6 · Never confused: the three screens with a shrimp and no widget')}
${rows3([
    cellB(N.ok, 'The splash, connected', 'a title card: the shrimp at 88 in full orange, the word "ShrimpOS", a line, three dots, all standing still. It lasts a second', 'THE SPLASH · CONNECTED'),
    cellB(N.lost, 'The hub is away', 'a title card too: the shrimp at 88 asleep and grey, the word, "No hub since 14:32"', 'HUB AWAY'),
    cellB(e1(152, 168), 'The empty state', 'no word, no line: one small shrimp, awake, in the orange at half strength, somewhere off the centre', 'EMPTY · E1'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>The splash, connected</th><th>Hub away</th><th>The empty state (E1)</th></tr>
<tr><td><b>Means</b></td><td>the hub answered; the scene is on its way</td><td>no hub for two minutes or more</td><td>the hub is there and has nothing to show</td></tr>
<tr><td><b>The shrimp</b></td><td>88, orange, awake</td><td>88, dim grey, asleep (its eye a line, a "z")</td><td>${EM}, orange at half strength, awake</td></tr>
<tr><td><b>"ShrimpOS"</b></td><td class="yes">yes, at 36</td><td class="yes">yes, at 36</td><td>no: no text at all</td></tr>
<tr><td><b>A line</b></td><td>"Connected", three dots</td><td>"No hub since 14:32"</td><td>none</td></tr>
<tr><td><b>Where</b></td><td>centred, fixed</td><td>centred, fixed</td><td>off the centre, drifting</td></tr>
<tr><td><b>How long</b></td><td>until the splash has been up 1.2 s</td><td>until the hub is back</td><td>until a widget arrives</td></tr></table>
${rules(
    q('One rule keeps them apart:', 'a title card (the big shrimp over the word "ShrimpOS") is the device speaking about itself: starting, waiting, lost. The empty state has no word: it is the scene, and the scene is empty. E2 and E3 differ from the cards even more, having no big shrimp at all.'),
    q('The link drops while the screen is empty:', 'the "Reconnecting" strip rises at the bottom edge as over any scene, the mark stays above it; after two minutes the sleeping card takes the screen.'),
  )}
${h2('The three, side by side')}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>E1 · The shrimp alone</th><th>E2 · The time and a shrimp</th><th>E3 · A dot that breathes</th></tr>
<tr><td><b>Lit, of 57,600 square units</b></td><td>about ${LIT.e1}, at half strength</td><td>about ${LIT.e2}</td><td>${LIT.e3}</td></tr>
<tr><td><b>Says "I am on"</b></td><td class="yes">yes, and whose screen it is</td><td class="yes">yes, and it is useful</td><td>hardly: it reads as a stuck pixel, or as a position dot that lost its column</td></tr>
<tr><td><b>Calm</b></td><td class="yes">nothing to read, nothing seen moving</td><td>something to read at every glance; more than four times the light</td><td>the one option that moves in the corner of the eye, for nothing</td></tr>
<tr><td><b>Mistaken for</b></td><td>nothing: the cards have the word</td><td>a clock widget: "empty" no longer looks empty</td><td>a waiting notice (a breathing light is the world\'s sign for "something is waiting")</td></tr>
<tr><td><b>Costs on the C6</b></td><td>a box of 40 redrawn every 15 s</td><td>a box of 112 × 76 redrawn every minute</td><td>a brightness command twice a second, a box of 12 every 8 s</td></tr>
<tr><td><b>Needs</b></td><td>the glyph at one more size</td><td>the hub\'s clock (it has it, from <code>welcome</code>); wrong time without a hub</td><td>the brightness to itself: a second thing on screen would breathe too</td></tr></table>
${rules(
    q('Recommended: E1 · the shrimp alone.', 'It is the least that still says whose screen this is. A shrimp that small and that dark is plainly not a title card, plainly not a widget, and plainly on. It asks for nothing: no reading, no motion you can see, a few hundred units of half-bright orange on a black panel.'),
    q('Why the orange at half strength, and not grey:', 'the splash has just said that the orange shrimp on black is the device getting on by itself, and the grey shrimp is the one whose hub is away. So the mark keeps the colour and loses the strength. At half strength it is far from the orange that asks: that one is a whole surface.'),
    q('E2 · the time', 'is the one to take if the shrimp should also be a desk clock. Its price: the screen is on for three minutes at a time, so the clock is mostly dark anyway; the time is one hold away in the control centre; and a clock is a widget the assistant can put there when asked, which an empty state would pre-empt.'),
    q('E3 · the dot', 'burns the least and says the least. Kept here as the lower bound.'),
    q('Decided while drawing:', 'no words in any option (not "Nothing to show", not the hub\'s name); the mark is not a touch target and no button means anything on it beyond what it always means (the hold opens the tiles, the double press calls the shrimp); it never shows beside a widget.'),
  )}`,
};

// ================================================================================================
// 5 · THE BUILDERS' SHEET
// ================================================================================================
// The final screens at the 240 grid with their measures. A guide is a blue line at a y with its
// number beside the frame. Everything here repeats the other boards; where they differ, they win.
const guide = (y, label = y, colm = 0) => `<div style="position:absolute;left:0;top:${y}px;width:${260 + colm * 32}px;border-top:1px solid ${BLUE}"></div><div style="position:absolute;left:${263 + colm * 32}px;top:${y - 7}px;font:600 10px/14px Inter,sans-serif;color:${BLUE};white-space:nowrap">${label}</div>`;
const half = (frame, guides, tag, title, rowsT) => `<div class="hf"><div class="tag">${tag}</div><div style="position:relative;width:240px;height:240px;margin:22px 0 0 14px">${frame}${guides.map((g) => guide(...[].concat(g))).join('')}</div><h3>${title}</h3><table class="t rt-t">${rowsT.map(([a, b2]) => `<tr><td><b>${a}</b></td><td>${b2}</td></tr>`).join('')}</table></div>`;
const pairs = (...cells) => `<div class="pairs">${cells.join('\n')}</div>`;
const tk = (name) => `<code>${name}</code>`;
const SW = (hex) => `<i style="display:inline-block;width:11px;height:11px;border-radius:3px;background:${hex};box-shadow:0 0 0 1px #9a9a9a;vertical-align:-1px;margin-right:6px"></i>`;
const TL_BOOT = tl([
  ['A fast boot', [['boot', 0.25], ['Joining Wi-Fi', 0.35], ['Connecting', 0.25], ['"Connected"', 0.35], ['the first pane grows · 960 ms', 0.96, 'w']]],
  ['', [['the splash: 1,200 ms at least', 1.2, 'x'], ['', 0.96, 'x']]],
]);
const build = {
  file: 'R7Build', title: 'The builders\' sheet', over: 'ROUND 7 · FOR THE FIRMWARE AND THE SIMULATOR · THE BUILD SHEET', h1: 'What to build, in units',
  sub: 'The chosen screens of round 7 on the 240 grid, with what a builder needs: positions and sizes in units (one unit is two pixels), type as size / line height and weight, colours by their token, times in milliseconds. A blue line is a guide at that y; its number stands beside the frame. Space Grotesk throughout; every headline has a tracking of −0.03 em. This sheet repeats the other boards of the round; where they differ, they win.',
  body: `${h2('1 · The splash: the title card')}
${pairs(
    half(N.hub, [32, 126, 168, 200], 'BY ITSELF · BLACK, AN ORANGE SHRIMP', 'Boot, joining Wi-Fi, connecting, connected', [
      ['Surface', `${tk('black')}. Everything is centred on x = 120`],
      ['The mark', `the shrimp glyph, 88 × 88 at (76, 32): ${tk('orange')}, its eye ${tk('black')}`],
      ['The word', `"ShrimpOS", 36 / 38, weight 700, ${tk('warmWhite')}; top 126`],
      ['The line', `16 / 22, weight 500, ${tk('dim')} ("Connected": ${tk('warmWhite')}); top 168; at most 184 wide`],
      ['The dots', `three of 8, 8 apart (x 100 to 140), top 200. Lit ${tk('warmWhite')}, not lit ${tk('dimOnWhite')}`],
      ['Cold boot', 'the mark and the word alone, at the same places: nothing moves when the line arrives'],
      ['Per step', 'the line\'s box and one dot are redrawn; no animation'],
    ]),
    half(N.pair, [32, 126, 168, 190], 'YOUR TURN · FULL ORANGE, A BLACK SHRIMP', 'Not set up, ready to pair', [
      ['Surface', `${tk('orange')}, the whole screen`],
      ['The mark', `the same glyph at (76, 32): ${tk('black')}, its eye ${tk('orange')}`],
      ['The word', `"ShrimpOS", 36 / 38, weight 700, ${tk('black')}; top 126`],
      ['Line 1', `17 / 22, weight 600, ${tk('black')}; top 168`],
      ['Line 2', `14 / 18, ${tk('black')}; top 190. A command in weight 600, words in 500`],
      ['No dots', 'nothing is in progress: it waits for you'],
    ]),
  )}
<table class="t" style="width:100%"><tr><th>State</th><th>Surface</th><th>Mark (88, top 32)</th><th>Line 1 (top 168)</th><th>Line 2 (top 190) or dots (top 200)</th><th>Until</th></tr>
<tr><td><b>cold boot</b></td><td>${tk('black')}</td><td>shrimp, ${tk('orange')}</td><td></td><td></td><td>Wi-Fi starts</td></tr>
<tr><td><b>joining Wi-Fi</b></td><td>${tk('black')}</td><td>shrimp, ${tk('orange')}</td><td>"Joining Wi-Fi", ${tk('dim')}</td><td>dots, 1 lit</td><td>joined</td></tr>
<tr><td><b>connecting</b></td><td>${tk('black')}</td><td>shrimp, ${tk('orange')}</td><td>"Connecting to <i>hub</i>", ${tk('dim')}</td><td>dots, 2 lit</td><td>signed in</td></tr>
<tr><td><b>connected</b></td><td>${tk('black')}</td><td>shrimp, ${tk('orange')}</td><td>"Connected", ${tk('warmWhite')}</td><td>dots, 3 lit</td><td>the splash has been up 1,200 ms</td></tr>
<tr><td><b>not set up</b></td><td>${tk('orange')}</td><td>shrimp, ${tk('black')}</td><td>"Set me up over USB"</td><td>"openshrimp device setup", 600</td><td>Wi-Fi is set</td></tr>
<tr><td><b>ready to pair</b></td><td>${tk('orange')}</td><td>shrimp, ${tk('black')}</td><td>"Ready to pair"</td><td>"openshrimp device pair", 600; with the app "In the app: Pair a shrimp", 500</td><td>a hub opens a pairing</td></tr>
<tr><td><b>hub away</b></td><td>${tk('black')}</td><td>the sleeping shrimp, ${tk('dim')}</td><td>"No hub since <i>HH:MM</i>", 16 / 500, ${tk('dim')}</td><td></td><td>the hub is back</td></tr>
<tr><td><b>hub too old</b></td><td>${tk('black')}</td><td>shrimp, ${tk('orange')}; the warning badge (39) at its lower right, inside the mark's height</td><td>"Hub too old", 17 / 600, ${tk('warmWhite')}</td><td>"Update your hub", 14 / 500, ${tk('dim')}</td><td>the hub is updated</td></tr>
<tr><td><b>low battery at boot</b></td><td>${tk('black')}</td><td>the battery glyph, ${tk('warmWhite')}</td><td>"Plug me in", 17 / 600, ${tk('warmWhite')}</td><td>"Too low to start", 14 / 500, ${tk('dim')}</td><td>3,000 ms, then power off</td></tr></table>
${TL_BOOT}
${rules(
    q('Into the scene:', '"Connected" is held until the splash has been up for 1,200 ms in all (a fast boot never flashes; the time line is an example). Then the first pane grows from the bottom edge over the card, 960 ms (<code>motion.durations.move</code>), as on any empty screen. No widget at all: the card is cleared and the empty state is drawn, a cut.'),
    q('The link drops:', 'the last scene stays; after 3,000 ms today\'s strip rises at the bottom edge (34 high, the device icon at 22), its name "Reconnecting" where it said "No hub". After 120 s without the hub the sleeping card takes the screen. All of these follow the screen\'s dim and off timers.'),
    q('The sleeping shrimp', 'is the "idle" state shrimp of the grid (its eye a line, a "z" up to the right), drawn so that its body is 88: its box is 104 at (76, 16).'),
  )}
${h2('2 · Pairing')}
${pairs(
    half(p2(CODE), [[12.5, '12.5'], [135.5, '135.5'], [150, '150', 1], [183, '183']], 'P2 · THE CODE AND THE DIGITS', 'The pairing screen', [
      ['Upper pane', `240 × 148, ${tk('warmWhite')}. The QR code: version 6, level M, 41 modules of 3 units (6 px): 123 × 123 at (58.5, 12.5), ${tk('black')}`],
      ['The gap', `2 units of ${tk('black')}, y 148 to 150`],
      ['Lower pane', `240 × 90, ${tk('black')}; content from x = 30`],
      ['The byline', `top 159, 22 high: the device icon at 22; "Pair" 15 / 19, weight 600, at x = 61. Right, ending at 210: the hub\'s name, or "2 of 3" after a wrong code; 14 / 18, weight 500, ${tk('dim')}`],
      ['The digits', `"481 516" (three, a space, three): 40 / 42, weight 700, ${tk('warmWhite')}; top 183`],
      ['Larger', `a tap on the code or middle: the code alone at 4 units a module, 164 × 164 at (38, 38) on ${tk('warmWhite')}; a tap or any button goes back`],
    ]),
    half(wrong, [44, 111, 133, 174], 'A WRONG CODE · 2,000 ms', 'Wrong code', [
      ['The form', `the full-screen outcome, on ${tk('black')}, from x = 30`],
      ['The icon', `the device icon, 56 at (30, 44), ${tk('dim')} (a cross makes its icon pale); the cross badge of 25 at its lower right, ${tk('orange')}`],
      ['The name row', `top 111: "Pair" 15 / 19, weight 600; right "1 of 3" (the try that failed), 14 / 18, weight 500, ${tk('dim')}`],
      ['The headline', `"Wrong code", 36 / 38, weight 700; top 133`],
      ['The detail', `"A new code follows" ("That was the third"), 16 / 22, weight 500, ${tk('dim')}; top 174`],
      ['How long', '2,000 ms, then the new code with "2 of 3": a cut. After the third: 2,000 ms, then "Pairing paused" (28 / 29, two lines; "Press or tap to retry") until a press or a tap'],
    ]),
    half(paired, [52, 126, 164], 'THE CELEBRATION · 3,000 ms', '"Paired"', [
      ['Surface', `${tk('black')}; all centred on x = 120. No shrimp`],
      ['The check', `a disc of 64 at (88, 52), ${tk('warmWhite')}, its check ${tk('black')}`],
      ['The word', `"Paired", 36 / 38, weight 700; top 126`],
      ['The line', `"with <i>hub</i>", 16 / 22, weight 500, ${tk('dim')}; top 164`],
      ['Confetti', `seven squares, still, each turned a little. Size at (x, y): ${CONF.map(([x, y, sz, c]) => `${sz} at (${x}, ${y}) ${c === W ? 'white' : c === O ? 'orange' : 'dim'}`).join('; ')}`],
    ]),
    half(hereIAm, [[125, '125'], [168, '168']], 'THE HAND-OVER', '"Here I am."', [
      ['When', '3,000 ms after "Paired" appeared: the phone has had its 2,000 ms of goodbye, 640 ms to sink and a beat of 300 ms'],
      ['The overlay', 'the shrimp overlay of round 5, unchanged: the celebration takes its dimmed palette (every colour at 50 %)'],
      ['The shrimp', `the assistant\'s shrimp, ${tk('orange')}: its box of 112 at x = 70 rises in 640 ms until its top is at 164`],
      ['The bubble', `"Here I am.", 17 / 21, weight 600, ${tk('black')} on ${tk('warmWhite')}; 43 high, y 125 to 168, centred, with its tail`],
      ['Then', 'the line stays 4,000 ms (one line); the shrimp sinks in 640 ms; the hub\'s first pane grows over the celebration in 960 ms (no widget: the empty state)'],
    ]),
  )}
${TL_HAND}
${rules(
    q('Also in this flow, on R7Pair:', '"Checking the code" (under a second, three dots), "Can\'t verify the hub" (the warning badge, the hub\'s name, "retrying"; no button that pairs again), "This shrimp" with "Back" and "Forget", and the confirm "Forget <i>hub</i>?".'),
  )}
${h2('3 · The empty state (E1, as recommended; the pick is the user\'s)')}
${pairs(
    half(ann(e1(), drift(E1P, [])), [[72, '72'], [168, '168']], 'E1 · THE MARK AND ITS PATH', 'No widgets', [
      ['Surface', `${tk('black')}; nothing else is drawn`],
      ['The mark', `the shrimp glyph at ${EM} (its heavy cut, as below 40 everywhere) in ${SW(OD)}<code>${OD}</code>: ${tk('orange')} at 50 %, as the overlay\'s dim computes it. Its eye ${tk('black')}`],
      ['The path', 'the mark\'s centre goes round the square (72, 72) to (168, 168), clockwise from its top left corner: 384 units, 192 steps'],
      ['A step', '2 units every 15,000 ms. The step number is the seconds since boot / 15, modulo 192: nothing is stored. A lap takes 48 min'],
      ['Per step', 'clear the old box, draw the new one: 40 × 40 units'],
    ]),
    half(panelDim(e1(168, 104)), [], 'E1 · DIMMED, FURTHER ALONG', 'The timers, and a widget', [
      ['Dimmed', 'after <code>dim_after</code> (2 min): the panel\'s dim level, as for every scene. The mark has no dim form of its own'],
      ['Off', 'after <code>off_after</code> (3 min): the panel sleeps. The mark is not activity: it never holds the screen on and never wakes it'],
      ['Awake', 'a press or a touch (the first one does nothing else), or a widget that asks or has news, as today'],
      ['A widget arrives', 'the first pane grows from the bottom edge over the mark, 960 ms; the mark stands still until it is covered'],
      ['Only when empty', 'the mark is drawn only while the scene has no pane, and again when the last one has shrunk away'],
    ]),
  )}
${h2('4 · Touch')}
<table class="t" style="width:100%"><tr><th style="width:200px">Gesture</th><th>Does</th><th style="width:230px">The same on the buttons</th></tr>
<tr><td><b>tap a pane, a strip, a peek</b></td><td>opens it; on the open pane: full screen; at full screen: back to the stack</td><td>middle, on the thing you touch</td></tr>
<tr><td><b>tap an option, a pill</b></td><td>answers at once: fills on touch-down, chosen on release inside</td><td>hold left or right 0.8 s; in the overlay a short press</td></tr>
<tr><td><b>tap a tile</b></td><td>presses it; the ring goes with the finger</td><td>left or right to it, then middle</td></tr>
<tr><td><b>flick up / down</b></td><td>the next / the previous widget, pane, or agent of a grid; the dots show for 2 s</td><td>right / left</td></tr>
<tr><td><b>flick to the side</b></td><td>dismisses what is finished (a notice, a settled answer, a quiet outcome); nothing else</td><td>hold left 0.8 s, whose word is now "Dismiss"</td></tr>
<tr><td><b>flick down from the top edge</b></td><td>opens the tiles; a flick up in the tiles closes them</td><td>hold middle 0.8 s</td></tr>
<tr><td><b>flick down on the overlay</b></td><td>the shrimp sinks; a tap anywhere closes a reply that ends</td><td>left</td></tr>
<tr><td><b>tap the QR code</b></td><td>the code alone, larger; a tap goes back</td><td>middle</td></tr>
<tr><td><b>a hold, two fingers</b></td><td>nothing</td><td>a hold on a button means what it means</td></tr>
<tr><td><b>buttons only</b></td><td colspan="2">power off (the long hold), opening the overlay (the double press of the middle button), waking a shrimp put to sleep by the Sleep tile</td></tr></table>
<div class="two"><table class="t"><tr><th>Threshold</th><th>Value</th></tr>
<tr><td><b>a tap</b></td><td>travel under 12 units, down under 500 ms; fires on release</td></tr>
<tr><td><b>a flick</b></td><td>travel of 24 units or more within 400 ms, mostly straight; then the ordinary move plays (960 ms)</td></tr>
<tr><td><b>between 12 and 24</b></td><td>neither: nothing happens</td></tr>
<tr><td><b>the top edge</b></td><td>a flick down that starts at y under 24 (to be tried)</td></tr>
<tr><td><b>a grip</b></td><td>a contact down over 500 ms: ignored, also when it moves or lifts</td></tr>
<tr><td><b>two contacts or more</b></td><td>ignored until 500 ms after the last one lifts</td></tr>
<tr><td><b>an option is live</b></td><td>only while its pane is at rest and has been on screen 400 ms</td></tr>
<tr><td><b>a dim or dark screen</b></td><td>the first touch only wakes; asleep by the Sleep tile, only a button wakes</td></tr>
<tr><td><b>an opened notice</b></td><td>goes quiet (the calm surface, its mark stays) when left; it keeps its place</td></tr></table>
<table class="t"><tr><th>Target</th><th>Drawn</th><th>Hit area</th></tr>
<tr><td><b>choice buttons, full</b></td><td>85 × 46</td><td>as drawn</td></tr>
<tr><td><b>choice buttons, half</b></td><td>85 × 40</td><td>44 high or more, into the padding</td></tr>
<tr><td><b>choice buttons, a third</b></td><td>86 × 34</td><td>the pane's lower 44, split in the middle</td></tr>
<tr><td><b>"Back", "Forget"</b></td><td>85 × 40</td><td>120 × 63 each, to the bottom edge</td></tr>
<tr><td><b>a tile</b></td><td>54, 9 apart</td><td>its cell, 63 × 63</td></tr>
<tr><td><b>the overlay's pills</b></td><td>56 × 28</td><td>120 × 46 each: half the top band</td></tr>
<tr><td><b>a pane, a strip, a peek</b></td><td>240 × 30 and up</td><td>as drawn; navigates only</td></tr>
<tr><td><b>a roster icon</b></td><td>22, cell 30 × 36</td><td>the nearest icon wins (to be tried; else a tap steps on)</td></tr>
<tr><td><b>the QR code</b></td><td>123 × 123</td><td>the white pane, 240 × 148</td></tr>
<tr><td><b>dots, badges, the hold mark, the empty state's mark</b></td><td></td><td>never a target</td></tr></table></div>
${rules(
    q('The two classes:', 'a target that acts (answers, presses) has a hit area of at least 44 × 44 units (7.1 mm), with 8 or more between the shapes; neighbours meet in the middle of their gap. A target that only navigates may be 30 high at the full width. Nothing is drawn for touch and nothing is redrawn larger.'),
  )}
${h2('5 · Colours and times')}
<div class="two"><table class="t"><tr><th>Colour</th><th>Token</th><th>Here</th></tr>
<tr><td>${SW('#000000')}<code>#000000</code></td><td>${tk('black')}</td><td>the splash by itself, the lower pairing pane, the outcomes, the empty state</td></tr>
<tr><td>${SW('#FF6A3D')}<code>#FF6A3D</code></td><td>${tk('orange')}</td><td>the splash's shrimp; the surface when it is your turn; the cross badge; the overlay's shrimp</td></tr>
<tr><td>${SW('#F4EFE8')}<code>#F4EFE8</code></td><td>${tk('warmWhite')}</td><td>text on black, lit dots, the QR pane, the bubble, the check disc</td></tr>
<tr><td>${SW('#8A8580')}<code>#8A8580</code></td><td>${tk('dim')}</td><td>the lines of the splash, the sleeping shrimp, the right of a byline</td></tr>
<tr><td>${SW('#5A5652')}<code>#5A5652</code></td><td>${tk('dimOnWhite')}</td><td>the dots that are not lit (the "off" colour on black)</td></tr>
<tr><td>${SW(OD)}<code>${OD}</code></td><td>no token yet</td><td>the empty state's shrimp: ${tk('orange')} at 50 %, as the overlay's dim computes it</td></tr></table>
<table class="t"><tr><th>Time</th><th>ms</th></tr>
<tr><td><b>the splash, at least</b></td><td>1,200</td></tr>
<tr><td><b>a first pane grows</b> (<code>move</code>)</td><td>960</td></tr>
<tr><td><b>link down, until the strip</b></td><td>3,000</td></tr>
<tr><td><b>no hub, until the sleeping card</b></td><td>120,000</td></tr>
<tr><td><b>low battery at boot, until off</b></td><td>3,000</td></tr>
<tr><td><b>"Wrong code"</b></td><td>2,000</td></tr>
<tr><td><b>the celebration, before the shrimp</b></td><td>3,000</td></tr>
<tr><td><b>the shrimp rises, sinks</b></td><td>640</td></tr>
<tr><td><b>"Here I am." stays</b> (one line)</td><td>4,000</td></tr>
<tr><td><b>the empty state's step</b></td><td>15,000</td></tr>
<tr><td><b>dimmed after, off after</b> (settings)</td><td>120,000, 180,000</td></tr></table></div>
${rules(
    q('Still to try on the panel:', 'the top-edge flick\'s band of 24 units (4 mm); the roster icons by touch; the QR code with two or three phones; how fast the touch controller reports a contact (the pressed picture should show within two frames).'),
    q('Not on this sheet:', 'the onboarding after "Here I am." (its own round, later); ADR 0010 still says 10 s for a wrong code and is amended by the builder.'),
  )}`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R7_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const R7CSS = `
.leg{display:flex;gap:8px 22px;align-items:center;flex-wrap:wrap;font:400 13px/18px Inter,sans-serif;color:#3a3a3a}
.lg{display:inline-block;width:14px;height:14px;box-sizing:border-box;vertical-align:-2px;margin-right:6px}
.rr{display:flex;gap:44px;align-items:flex-start;padding:0 20px}
.rt{flex:1;display:flex;flex-direction:column;gap:10px;padding-top:38px}
.rt h3{font:600 22px/27px 'Space Grotesk',sans-serif;color:#111;margin:0}
table.rt-t{width:100%}
table.rt-t td:first-child{width:150px;vertical-align:top}
table.t td{vertical-align:top}
code{font:500 12px/18px ui-monospace,Menlo,monospace;color:#111}
.pairs{display:grid;grid-template-columns:1fr 1fr;gap:36px 32px;padding:0 20px;align-items:start}
.hf h3{font:600 18px/24px 'Space Grotesk',sans-serif;color:#111;margin:26px 0 6px}
.hf table.rt-t td:first-child{width:84px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:28px;align-items:start}
.two table.t{width:100%}
.tl{display:flex;flex-direction:column;gap:8px;padding:0 20px}
.tlr{display:flex;align-items:center;gap:14px}
.tll{width:112px;flex:none;font:600 12px/16px Inter,sans-serif;color:#111}
.tlb{flex:1;display:flex;gap:2px;min-width:0}
.tls{height:36px;min-width:0;box-sizing:border-box;border-radius:5px;display:flex;align-items:center;justify-content:center;text-align:center;white-space:nowrap;overflow:hidden;font:600 11px/13px Inter,sans-serif;background:#111;color:#F4EFE8}
.tls.o{background:#FF6A3D;color:#000}
.tls.w{background:#F4EFE8;color:#111;box-shadow:inset 0 0 0 1px #bdbdbd}
.tls.g{background:#c9c9c6;color:#111}
.tls.x{background:transparent;color:#5a5a5a;box-shadow:inset 0 0 0 1px #c4c4c2}`;
const HEIGHTS = { R7TouchOptions: 3916, R7TouchRules: 4298, R7TouchTargets: 2287, R7Splash: 6274, R7Pair: 5047, R7Empty: 4969, R7Build: 6453 };
if (process.env.R7_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R7_HEIGHTS));
const all = [touchOptions, touchRules, touchTargets, splash, pairing, empty, build];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${R7CSS}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
// The pieces round 8 builds on (r8-boards.cjs): the blue annotations and the page furniture.
module.exports = { PAIR_URI, qr, frames: { e1: e1(), e2: e2(), e3: e3() }, BLUE, ann, finger, chip, zone, flick, rows3, h2, rules, R7CSS };
