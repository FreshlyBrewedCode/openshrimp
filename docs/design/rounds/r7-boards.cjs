// Writes the boards of round 7 into boards/: R7*.dc.html. Three parts, a proposal to pick from:
// how touch and the three buttons live together (R7TouchOptions, R7TouchRules, R7TouchTargets),
// the splash and boot screen (R7Splash) and the pairing moment on the device (R7Pair). See
// round-7-touch-splash-pairing.md. Every frame is built from the pieces of the earlier rounds
// (r5b, r5c, r5d, cc, cc2), so the boards sit in the same design; the QR codes are real
// (r7-qr.cjs). Blue is the boards' annotation colour and never on the device.
// Usage: node r7-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, DIMW, shrimp, dev, stack, board } = require('./r5-boards.cjs');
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
const OPT = ['A · MIRROR', 'B · DIRECT', 'C · MINIMAL'];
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
  file: 'R7TouchOptions', title: 'Touch: three options', over: 'ROUND 7 · TOUCH · THREE OPTIONS', h1: 'Touch and the three buttons',
  sub: 'The panel has capacitive touch and the design has never used it. Three ways to add it, on six screens of the language as it is today. A · Mirror: the screen is three columns, one per button. B · Direct: you touch the thing itself and flick the stack. C · Minimal: touch answers an ask and sends a notice away, nothing else. Recommended: B, with flicks instead of drags.',
  body: `${LEGEND}
${touchRows.map(([name, cells], i) => `${h2(`${i + 1} · ${name}`)}
${rows3(cells.map(([html, b, r], k) => cellB(html, b, r, OPT[k])))}`).join('\n')}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>A · Mirror</th><th>B · Direct</th><th>C · Minimal</th></tr>
<tr><td><b>What you learn</b></td><td>nothing new, if you know the buttons; the columns themselves are invisible</td><td>three things: tap the thing, flick the stack, flick away</td><td>one thing: tap an answer</td></tr>
<tr><td><b>Does the screen do what the finger points at</b></td><td>no: a tap on "Delete" pages away, a tap on a tile presses another tile</td><td class="yes">yes</td><td>yes, where it does anything; most touches do nothing</td></tr>
<tr><td><b>An accident costs</b></td><td>a page turn; a hold of 0.8 s can answer, so a resting thumb can too</td><td>a page turn, or a notice gone. An answer needs a tap on a button</td><td>the same, on fewer screens</td></tr>
<tr><td><b>On the C6</b></td><td>three rectangles and the buttons' clock</td><td>a tap, a flick in four directions, an edge. Nothing follows the finger</td><td>a tap and one flick</td></tr>
<tr><td><b>Left to the buttons</b></td><td>nothing; touch adds nothing either</td><td>power off, the double press, waking from Sleep</td><td>all navigating, the control centre, the grid</td></tr></table>
${rules(
    q('Recommended: B · Direct, as flicks.', 'It is the only one where the screen does what the finger points at, and that is the whole reason to touch a screen. It keeps A\'s virtue underneath: every gesture is one of the presses the OS already knows (a tap is the middle button on the thing you touch, a flick up or down is right or left), so the reducer learns one new thing, a tap on an option. It takes C\'s caution: only a tap on a button acts; a flick only navigates or sends away something that is finished.'),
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
  file: 'R7TouchRules', title: 'Touch: the recommended rules', over: 'ROUND 7 · TOUCH · RECOMMENDED · THE RULES', h1: 'Touch the thing, flick the stack',
  sub: 'Option B as a rule set. Every gesture equals a press the OS already has, so the buttons keep working exactly as they do and nothing on the screen is drawn for touch. Seven rules, each beside a screen it applies to.',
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
    ['To be tried', 'whether an edge of 4 mm is found reliably on this panel. If not, it goes and the hold stays'],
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
${h2('Seeing and dismissing')}
${rows3([
    cellB(sSplit, 'News', 'white: an agent is done. It has not been looked at', '1 · A NOTICE'),
    cellB(dev(stack(P(CC.api, 119, 'top'), P(fwQuiet, 119, 'bottom'))), 'Seen: it goes quiet', 'you opened it and left it again: the calm surface, the check stays, and it keeps its place. Nothing is removed', '2 · OPENED, THEN LEFT'),
    cellB(F(CC.api), 'Dismissed: gone', 'a flick to the side, or a hold on left. The other widget takes the screen', '3 · FLICKED AWAY'),
  ])}
${h2('The control centre: what it shows')}
${rows3([
    cellB(CC2.tiles('hub').replace(`>${DEVICE.name}<`, '>ShrimpOS<'), 'As built', 'the time, and "ShrimpOS" at the right: the same word on every shrimp', 'TODAY'),
    cellB(CC2.tiles('hub'), 'The device\'s name', 'where "ShrimpOS" was. With two shrimps on one hub (a board and the simulator) it says which one this is. "ShrimpOS" has the splash now; the hub\'s name is on the line of the hub tile', 'PROPOSED'),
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
    q('A long left press "dismisses more than notices":', 'read here as: the hold takes things off the screen, while its word said "Seen". The two are now apart. Seeing is quiet and by itself: a notice you opened is seen, and it turns calm when you leave it (as it does after five minutes today). Dismissing is on purpose and only for what is finished: a flick to the side or the hold, which says "Dismiss".'),
  )}`,
};

// ================================================================================================
// 1 · TOUCH: TARGET SIZES
// ================================================================================================
const sThirds = dev(stack(P(pasta('calm'), 78.67, 'top'), P(askLong, 78.67), P(apiFull, 78.67, 'bottom')));
const sAccordion = dev(stack(P(CC.api, 34, 'top'), P(CC.fw, 34), P(pasta('calm'), 96), P(mail('calm2'), 34), P(trash('calm'), 34, 'bottom')));
const tileZones = [0, 1, 2].map((cx) => [0, 1].map((cy) => zone(25.5 + cx * 63, 49.5 + cy * 63, 63, 63)).join('')).join('');
const touchTargets = {
  file: 'R7TouchTargets', title: 'Touch: target sizes', over: 'ROUND 7 · TOUCH · RECOMMENDED · SIZES', h1: 'What a fingertip can hit',
  sub: 'The panel is 38.8 mm across, so one unit is 0.16 mm and a fingertip covers about 44 units (7 mm). The blue ring is that fingertip at the frame\'s scale. Two classes: a target that acts (answers, presses) needs 44 × 44; a target that only navigates may be lower, at the full width.',
  body: `${LEGEND}
${rows3([
    cellB(ann(sAsk, finger(...DELETE)), 'Buttons of 46', '85 × 46 units, 13.7 × 7.4 mm: a target as drawn', 'ACTS · FITS'),
    cellB(ann(sThirds, `${zone(0, 115, 120, 44)}${zone(120, 115, 120, 44)}${finger(167, 137)}`), 'Buttons of 34, in a third', '5.5 mm high: too low as drawn. The hit area grows to 44 and to the middle between the two; the picture stays', 'ACTS · THE HIT AREA GROWS'),
    cellB(ann(sTiles, `${tileZones}${finger(183, 144)}`), 'Tiles of 54', '8.7 mm with 9 between: each tile answers from its 63 × 63 cell', 'ACTS · FITS'),
    cellB(ann(sAccordion, `${finger(120, 17)}${chip(120, 92, 'opens, never acts')}`), 'Strips of 30 to 34', '4.9 to 5.5 mm high at the full width. A tap opens the strip; a miss opens its neighbour and costs one more tap', 'NAVIGATES · LOW IS FINE'),
    cellB(ann(sGrid, `${zone(90, 135, 30, 36)}${finger(105, 151)}`), 'Roster icons', '22 in a cell of 30 × 36 (4.9 × 5.8 mm): under a fingertip in both directions. The nearest icon wins; if the panel says no, a tap on the roster steps on, as right does', 'NAVIGATES · THE WEAK SPOT'),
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
const SPLASH = [
  ['boot', 'COLD BOOT', 'The first second', ['the mark and the word, nothing else; drawn by the device before anything is connected', 'the word at the top left; the shrimp is on its way up from the bottom edge (640 ms)', 'the shrimp as the big icon, the device\'s name and the version, three empty steps']],
  ['wifi', 'JOINING WI-FI', 'Joining Wi-Fi', ['one dim line and three dots: the first is lit', 'the line under the word; the shrimp is up and the three dots move in its bubble, as when it thinks', 'the line as the detail; the first step is filled']],
  ['hub', 'CONNECTING TO THE HUB', 'The hub, by its name', ['the second dot', 'the same bubble; only the line changes', 'the second step']],
  ['ok', 'CONNECTED', 'Connected', ['all three, the line in white for a beat; then the scene (below)', 'the shrimp sinks; the scene comes up behind it', 'a check on the icon, three steps']],
  ['setup', 'NO WI-FI YET · THE FIRST TIME', 'Not set up', ['your turn, so the surface is orange: what to do and the command', 'the shrimp says it. It is white until the shrimp is paired: not your assistant yet', 'black, as a handed-off step is: the hand-off glyph, the line and the command']],
  ['lost', 'HUB NOT FOUND OR LOST', 'The hub is away', ['the shrimp sleeps and the line says since when. Calm: a laptop that is closed every evening is no alarm', 'the same, asleep at the bottom edge', 'the icon goes pale; no badge, nothing has failed']],
  ['old', 'HUB TOO OLD', 'The hub needs an update', ['a warning badge on the mark, and what to do', 'the shrimp says it', 'the warning badge, as on any widget']],
  ['batt', 'LOW BATTERY AT BOOT', 'Too low to start', ['the battery in the mark\'s place for 3 s, then off; on the cable it boots', 'the shrimp says it, then the power goes', 'the battery icon with the warning']],
];
const rising = ann(A.ok, at(`left:0;right:0;bottom:0;height:112px;background:${GREY};box-sizing:border-box;padding:0 30px 6px;display:flex;flex-direction:column;justify-content:center`, `<div style="opacity:0.45">${content(CC.api, 'half', 87).html}</div>`));
const splash = {
  file: 'R7Splash', title: 'The splash and boot screen', over: 'ROUND 7 · THE SPLASH · THREE TREATMENTS', h1: 'ShrimpOS starts',
  sub: 'What the device shows from power-on until the hub\'s first scene, and when it cannot get there. "ShrimpOS" is the main text and the shrimp is prominent in all three; a connecting state replaces today\'s brief "No hub". A · the title card (centred, like the celebration). B · the stage (the shrimp where the overlay\'s shrimp lives, speaking when it needs you). C · the form of an outcome (only elements the catalog has). Recommended: A.',
  body: `${SPLASH.map(([k, tag, bold, notes], i) => `${rows3([A, Bs, Cs].map((set, j) => cellB(set[k], bold, notes[j], i === 0 ? `${['A · TITLE CARD', 'B · THE STAGE', 'C · OUTCOME FORM'][j]} · ${tag}` : tag)))}`).join('\n')}
${h2('A · from Connected to the scene')}
${rows3([
    cellB(A.ok, 'Connected', 'held until the splash has been up for 1.2 s in all, so it never flashes by', '1'),
    cellB(rising, 'The first pane comes up', 'the scene arrives as a scene always arrives on an empty screen: its first pane grows from the bottom edge, over the splash (960 ms). Nothing new to build', '2 · THE ARRIVAL'),
    cellB(F(CC.api), 'The hub\'s scene', 'the splash is gone. It comes back only when the device restarts or the hub is away for long', '3'),
  ])}
${rules(
    q('Recommended: A · the title card.', 'It is what the user asked for, most directly: the word is the headline and the shrimp is the biggest thing on the screen (88 units, whole). It is centred, which only the celebration is, so the two elevated moments of the device look related and neither looks like a widget. It costs the least: one glyph, one word, one line of text, three dots.'),
    q('The colours follow the language:', 'white on black while it gets on by itself; the orange surface when it is your turn (not set up, ready to pair); a sleeping, dim shrimp when the hub is away; a warning badge when something has to be done elsewhere. The shrimp of the splash is the mark of the OS and is white. The orange shrimp is your assistant, and it first appears when it rises after the pairing and says "Here I am." (R7Pair).'),
    q('B · the stage', 'has the most character and hands over to the scene most beautifully (the shrimp sinks, the scene rises). It costs the overlay\'s machinery before a hub is there, shows less of the shrimp (47 units above the edge), and a bubble at every boot is more talk than "playful, not noisy" wants. Worth keeping for one moment, the one after pairing.'),
    q('C · the outcome form', 'is the cheapest and the most consistent, and it is what today\'s "No hub" screen already is with another headline. It reads as one more widget, not as the device starting.'),
    q('The connecting state:', 'three steps (Wi-Fi, the hub, ready). While the link is down later, the strip over the last scene says "Reconnecting" instead of "No hub"; after two minutes without the hub the screen becomes the sleeping card.'),
    q('What moves:', 'A: the lit dot steps on (one 8-unit dot redrawn); B: the dots in the bubble (46 × 14 units, three times a second) and the shrimp\'s rise; C: nothing.'),
    q('Touch:', 'nothing on the splash takes a tap. The top edge still opens the tiles, as the hold does.'),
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
const wrong = out({ mark: 'cross', name: 'Pair', right: '1 of 3', head: 'Wrong code', opts: [[36, 1], [28, 1]], detail: 'A new code in 10 s', extra: countdown(0.6) });
const paused = out({ mark: 'cross', name: 'Pair', right: '3 of 3', head: 'Pairing paused', opts: [[28, 2]], detail: 'Press or tap to retry' });
const cantVerify = out({ mark: 'warn', name: HUB, right: 'retrying', head: 'Can\'t verify the hub', opts: [[28, 2]], extra: `<div style="height:10px"></div>${hint('m', 'This shrimp')}` });
const forgetAsk = F({ s: 'need', kind: 'device', mark: 'ask', name: DEVICE.os, head: `Forget ${HUB}?`, choice: ['Cancel', 'Forget'] });
const QR_ROWS = [[4, 33], [5, 37], [6, 41], [7, 45]].map(([v, n]) => { const c = QR.capacity(v, 'M'), mm = (u) => (u * 38.8 / 240).toFixed(1); return `<tr><td><b>${v}${v === qr.version ? ' (drawn)' : ''}</b></td><td>${n}</td><td>${n * 3} · ${mm(n * 3)} mm</td><td>${n * 3.5} · ${mm(n * 3.5)} mm</td><td>${n * 4} · ${mm(n * 4)} mm</td><td>${c.bytes} bytes, or ${c.alnum} capitals and digits</td></tr>`; }).join('');
const pairing = {
  file: 'R7Pair', title: 'The pairing moment', over: 'ROUND 7 · PAIRING · ON THE DEVICE', h1: 'A new shrimp pairs',
  sub: 'ADR 0010: a shrimp that is not paired shows a QR code and six digits, both together for now. The phone scans the code, or you type the digits on the hub\'s side; there is no Yes on the shrimp. Three treatments of that screen, then the flow around it in the recommended one: waiting, checking, the celebration and the hand-over the phone round drew, a wrong code, a hub that cannot be verified, and "Forget hub". The codes on this board are real and scan.',
  body: `${h2('The pairing screen, three ways')}
${rows3([
    cellB(p1, 'One white screen', 'the code and under it the digits at 36, on the notice surface as round 4 drew it. The brightest of the three, and the digits are the smallest', 'P1 · ONE WHITE SCREEN'),
    cellB(p2(CODE), 'Two panes', 'the split the language already has: the code in a white pane of 148, the digits at 40 in a black pane with the byline "Pair" and the hub\'s name', 'P2 · TWO PANES · RECOMMENDED'),
    cellB(p3, 'Two columns', 'the code at the left, the digits in two rows of three at the right. The digits read well, but a white column from edge to edge is a lot of light for a code of 20 mm', 'P3 · TWO COLUMNS'),
  ])}
${h2('How large the code can be')}
<table class="t" style="width:100%"><tr><th>Version</th><th>Modules</th><th>3 units a module (6 px, 0.49 mm)</th><th>3.5 units (7 px, 0.57 mm)</th><th>4 units (8 px, 0.65 mm)</th><th>Carries at level M</th></tr>${QR_ROWS}</table>
${rules(
    q('What is drawn:', `the address of ADR 0010, <code>openshrimp:pair?v=1&amp;k=…&amp;s=…</code> with a 32-byte key and a 16-byte secret: ${PAIR_URI.length} characters, version ${qr.version} at level ${qr.level}, ${qr.size} modules. At 3 units a module it is ${qr.size * 3} units, ${(qr.size * 3 * 38.8 / 240).toFixed(1)} mm, beside digits of 36 to 40. A module is a whole number of pixels (6), so the code is sharp.`),
    q('Does a phone read it:', 'as a rule of thumb a phone reads a code from up to ten times its width, 20 cm for this one, and modules of half a millimetre are well above what its camera resolves at that distance. The boards\' codes decode from the rendered images. The panel is still to be tried with two or three phones: an AMOLED flickers and reflects.'),
    q('If 20 mm is too small:', 'a tap on the code shows it alone at 4 units a module (164 units, 26.5 mm; below). If that is not enough either, the address gets shorter: in capitals and digits it fits version 5 (37 modules).'),
  )}
${h2('The flow, in P2')}
${rows3([
    cellB(A.pair, 'Ready to pair', 'Wi-Fi is joined, no hub has opened its five minutes yet. Your turn, so orange; the command is the one way in today', '1 · WAITING FOR THE HUB · TODAY'),
    cellB(A.pairApp, 'With the phone app', 'the same screen once the app exists: it names the place to tap', '1 · WAITING · WITH THE APP'),
    cellB(ann(qrLarge, ''), 'A tap on the code', 'the code alone, 26.5 mm, for a phone that struggles. A tap or any button goes back to both', '2 · THE CODE, LARGER'),
    cellB(checking, 'Checking', 'the digits were typed or the code was scanned; the shrimp and the hub prove it to each other. Under a second', '3 · CHECKING'),
    cellB(paired, 'Paired', 'confetti, a check and the hub\'s name, for 3 s. No shrimp yet: on the phone it is still saying goodbye', '4 · THE CELEBRATION'),
    cellB(hereIAm, '"Here I am."', 'the phone\'s shrimp has sunk; after a beat it rises here, in the overlay of round 5, over the celebration cut to half. Then it sinks and the hub\'s scene arrives', '5 · THE HAND-OVER'),
    cellB(wrong, 'A wrong code', 'the orange cross is the only orange; the bar runs for 10 s, then a new code shows by itself', 'A WRONG CODE · 1'),
    cellB(p2(CODE2, '2 of 3'), 'A new code', 'other digits, another QR secret; the byline counts the tries where the hub\'s name was', 'A WRONG CODE · 2'),
    cellB(paused, 'After three', 'it stops asking. A tap anywhere or any button starts again with three new tries', 'A WRONG CODE · 3'),
    cellB(cantVerify, 'Can\'t verify the hub', 'a paired shrimp whose hub answers with another key. It keeps trying and never forgets the hub by itself. Middle, or a tap, opens "This shrimp"', 'CAN\'T VERIFY THE HUB'),
    cellB(shrimpPage([['Hub', 'can\'t verify'], KEYROW, OSROW], ['Back', 'Forget']), 'This shrimp', 'behind the hub tile of the control centre, now with two actions as the buttons of an ask: tap one, or hold left or right. Not paired, the second one reads "Pair"', 'FORGET HUB · WHERE IT LIVES'),
    cellB(forgetAsk, 'It asks first', 'the OS\'s own question, answered like every question. Then the shrimp is back at "Ready to pair"', 'FORGET HUB · THE CONFIRM'),
  ])}
${rules(
    q('Recommended: P2 · two panes.', 'The digits are the largest of the three (40 units, 4.6 mm capitals: readable from 70 cm), on black, where the device is calm. Only the code is white, and no larger than it has to be. It is a split, which the device already draws, and its byline is the place for the hub\'s name and the count of tries.'),
    q('The hand-over meets the phone:', 'the phone shows "Paired", its shrimp says goodbye for two seconds and sinks (640 ms); a beat of 300 ms with no shrimp anywhere; then the shrimp rises on the device. So the device celebrates for those 3 s without a shrimp and the shrimp arrives with "Here I am.". It is never on both screens, and never twice on one. Pairing from the command line plays the same frames.'),
    q('One difference to the phone round\'s drawing:', 'there the overlay rises over the code. Here the code has given way to "Paired" by then, so it rises over the celebration.'),
    q('A wrong code is no alarm:', 'black, the cross badge, a bar. After three the shrimp stops by itself (ADR 0010: three tries, then a press).'),
    q('"Can\'t verify the hub" has no button that pairs again:', 'the shrimp cannot tell a hub that was reset from someone in between, so the way out is a deliberate one, two steps away: "This shrimp", "Forget", a confirm.'),
    q('Touch here:', 'a tap on the code enlarges it; a tap retries after three wrong codes; "Back" and "Forget" are buttons of 40 with a hit area of 63. Everything also works with the three buttons.'),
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
code{font:500 12px/18px ui-monospace,Menlo,monospace;color:#111}`;
const HEIGHTS = { R7TouchOptions: 3916, R7TouchRules: 4298, R7TouchTargets: 2269, R7Splash: 4354, R7Pair: 3481 };
if (process.env.R7_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R7_HEIGHTS));
const all = [touchOptions, touchRules, touchTargets, splash, pairing];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${R7CSS}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
module.exports = { PAIR_URI, qr };
