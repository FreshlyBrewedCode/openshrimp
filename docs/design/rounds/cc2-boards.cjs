// Writes the second pass of the control centre into boards/: the chosen design (direction C,
// Tiles, with the user's hold), in the order to read them: Cc2aHold, Cc2bTiles, Cc2cActions,
// Cc2dMoments, Cc2eDots, Cc2fPress, Cc2gIcons. The first pass (cc-boards.cjs: CcKeys, CcList,
// CcTiles, CcFirst, CcDots) stays as the record. See control-centre.md. Usage: node cc2-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, CALM2, dev, stack, board } = require('./r5-boards.cjs');
const { S, fitHead, headHtml, kicon, badge, content, P, AG, CSS, CSS0, q, cellB, stateShrimp } = require('./r5b-boards.cjs');
const { fits, DEVICE, GLYPH, glyph, badged, hint, line, tm, v15, big, det, pair, pips, full, api, docsAsk, fw, pasta, mail, peek, confirmOff, QUIET } = require('./cc-boards.cjs');
const OUT = path.join(__dirname, 'boards');

// ---- the hold mark ---------------------------------------------------------------------------
// Where the three buttons sit along the top edge, in units (assumed: the quarter points; to be
// measured on the case).
const BTN_X = { l: 60, m: 120, r: 180 };
const CHECK14 = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="${W}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M4 13l5 5 11-12"/></svg>`;
const HOLD_GLYPH = { app: kicon('app', 14, W, K), check: CHECK14 };
// A black disc of 30 hanging from the top edge under the held button: a ring that closes round a
// 14-unit glyph of what the hold does. Opaque, so it reads on every surface.
const holdMark = (which, p, g = 'app') => `<div style="position:absolute;left:${BTN_X[which] - 15}px;top:2px;width:30px;height:30px"><svg viewBox="0 0 30 30" width="30" height="30" style="position:absolute;inset:0" fill="none"><circle cx="15" cy="15" r="15" fill="#000"/><circle cx="15" cy="15" r="12" stroke="#5A5652" stroke-width="3"/><circle cx="15" cy="15" r="12" stroke="${W}" stroke-width="3" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.round(p * 100)} 100" transform="rotate(-90 15 15)"/></svg><div style="position:absolute;left:8px;top:8px">${HOLD_GLYPH[g]}</div></div>`;

// The battery of the first pass, with its level as a bar inside the body (it read as a notch when
// it was cut out from the right). While charging the body is whole and wears a bolt.
const battG = (size, c, k, { level = 1, charging = false } = {}) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="battery"><rect x="1.4" y="5.6" width="18.6" height="12.8" rx="3.8" fill="${c}"/><rect x="20.8" y="9.6" width="2.2" height="4.8" rx="1.1" fill="${c}"/>${charging
  ? `<path d="M12.2 7.2L7.2 12.7h3.1l-1 4.1 5.1-5.5h-3.1z" fill="${k}"/>`
  : `<rect x="3.6" y="7.8" width="14.2" height="8.4" rx="1.9" fill="${k}"/><rect x="5" y="9.2" width="${Math.max(1.6, 11.4 * level).toFixed(1)}" height="5.6" rx="0.9" fill="${c}"/>`}</svg>`;

// ---- the tiles -------------------------------------------------------------------------------
const TILES = ['sleep', 'battery', 'bright', 'speed', 'hub', 'power'];
const BRIGHT = ['25%', '50%', '75%', '100%'], SPEED = ['Calm', 'Normal', 'Snappy'];
// st: { pct, charging, bright (1-4), speed (1-3), bars (0-4), link: 'ok' | 'nohub' | 'unpaired' }
const ST = { pct: DEVICE.pct, charging: false, bright: 3, speed: 2, bars: 3, link: 'ok' };
const batt = (size, st, k) => battG(size, W, k, { level: st.pct / 100, charging: st.charging });
const linkIcon = (size, st, s) => (st.link === 'ok' ? glyph('bars', size, W, S[s].bg, { n: st.bars }) : badged(glyph('bars', size, W, S[s].bg, { n: st.bars }), size, s, 'cross'));
const tileIn = (id, st) => ({
  sleep: glyph('moon', 30, W, GREY),
  battery: `${batt(28, st, GREY)}<div style="font-size:14px;line-height:14px;font-weight:700">${st.pct}</div>`,
  bright: `${glyph('sun', 26, W, GREY)}${pips(4, st.bright)}`,
  speed: `${glyph('speed', 24, W, GREY)}${pips(3, st.speed)}`,
  hub: linkIcon(28, st, 'work'),
  power: glyph('power', 30, W, GREY),
}[id]);
// The line under the grid: the ringed tile's name, and how it stands.
const LINE = {
  sleep: () => ['Sleep', tm('screen off')],
  battery: (st) => ['Battery', st.charging ? tm('charging') : v15(`${st.pct}%`)],
  bright: (st) => ['Brightness', v15(BRIGHT[st.bright - 1])],
  speed: (st) => ['Speed', v15(SPEED[st.speed - 1])],
  hub: (st) => ({ ok: ['Hub', tm(DEVICE.hub)], nohub: ['No hub', tm(st.bars ? 'looking for it' : 'joining Wi-Fi')], unpaired: ['Not paired', tm(`key ${DEVICE.key.slice(0, 4)}`)] }[st.link]),
  power: () => ['Power off', tm('asks first')],
};
const gridT = (focus, st) => `<div style="position:absolute;left:30px;top:54px;display:grid;grid-template-columns:repeat(3,54px);gap:9px">${TILES.map((id) => `<div style="width:54px;height:54px;border-radius:16px;background:${GREY};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;${id === focus ? `outline:3px solid ${W};outline-offset:3px;` : ''}">${tileIn(id, st)}</div>`).join('')}</div>`;
const tilesIn = (focus, over = {}) => {
  const st = { ...ST, ...over };
  const [name, right] = LINE[focus](st);
  return `<div style="position:absolute;left:30px;right:30px;top:26px;display:flex;justify-content:space-between;align-items:center;height:20px">${v15(DEVICE.time)}${tm(DEVICE.name)}</div>${gridT(focus, st)}<div style="position:absolute;left:30px;right:30px;top:178px;display:flex;justify-content:space-between;align-items:center;height:22px"><div class="v" style="font-size:17px;letter-spacing:-0.01em;white-space:nowrap">${fits(name, 17, 700, 110)}</div>${right}</div>`;
};
const tiles = (focus, over, extra = '') => dev(`${tilesIn(focus, over)}${extra}`);

// ---- the OS's full screens -------------------------------------------------------------------
const scene = full(api);
const bar = (p) => `<div style="height:8px;border-radius:4px;background:${GREY};overflow:hidden"><div style="height:8px;width:${Math.round(p * 100)}%;background:${W};border-radius:4px"></div></div>`;
const keepHolding = (p) => dev(`<div class="full">${glyph('power', 52, W, K)}<div style="height:8px"></div>${headHtml(fitHead('Keep holding to power off', [[36, 2], [28, 2], [22, 2]], 180))}<div style="height:12px"></div>${bar(p)}<div style="height:8px"></div>${det('Let go to stay on')}</div>`);
const off = dev(`<div class="full" style="align-items:flex-start">${stateShrimp('idle', 84, W, K)}<div class="v" style="font-size:44px;line-height:46px;margin-top:4px">Off</div>${det('Hold middle to turn on', DIM, 'margin-top:4px')}</div>`);
const dark = dev('');
const back = `<div style="height:12px"></div>${hint('m', 'Back')}`;
const battery = ({ pct, charging, left }) => dev(`<div class="full">${line(battG(22, W, K, { level: pct / 100, charging }), 'Battery', charging ? tm('charging') : '')}<div style="height:4px"></div>${big(String(pct), '%')}${left ? `<div style="height:6px"></div>${det(left)}` : ''}${back}</div>`);
const shrimpPage = (rows, last) => dev(`<div class="full">${line(kicon('agent', 22, W, K), 'This shrimp')}<div class="v" style="font-size:44px;line-height:46px;margin-top:6px">${DEVICE.name}</div><div style="height:6px"></div>${rows.map(([k, v]) => pair(k, v)).join('')}${last ? `<div style="height:4px"></div>${det(last)}` : ''}<div style="height:8px"></div>${hint('m', 'Back')}</div>`);

// ---- a hold on left or right -----------------------------------------------------------------
// The option the hold picks empties and fills from the side of the held button; the other one
// dims. `side`: 'l' (the first option) or 'r' (the second).
const holdButtons = (w, h, fs, side, p) => {
  const { fg, bg, off: dim } = S[w.s], bw = (180 - 10) / 2, pick = side === 'l' ? 0 : 1, edge = side === 'l' ? 'left' : 'right';
  const lab = (c) => `<div style="position:absolute;${edge}:0;top:0;width:${bw - 4}px;height:100%;display:flex;align-items:center;justify-content:center;color:${c}">${w.choice[pick]}</div>`;
  const one = (i) => (i === pick
    ? `<div class="btn" style="height:${h}px;border-radius:${h / 2}px;font-size:${fs}px;border-color:${fg};position:relative;overflow:hidden">${lab(fg)}<div style="position:absolute;${edge}:0;top:0;bottom:0;width:${Math.round(p * 100)}%;background:${fg};overflow:hidden">${lab(bg)}</div></div>`
    : `<div class="btn" style="height:${h}px;border-radius:${h / 2}px;font-size:${fs}px;border-color:${dim};color:${dim}">${w.choice[i]}</div>`);
  return `<div class="btns" style="gap:10px">${one(0)}${one(1)}</div>`;
};
const askHtml = (w, size, usable, hold) => {
  const html = content(w, size, usable).html;
  return hold ? html.replace(/<div class="btns"[\s\S]*$/, holdButtons(w, size === 'full' ? 46 : 40, 17, hold[0], hold[1])) : html;
};
const askFull = (w, hold) => dev(`<div class="full">${askHtml(w, 'full', 180, hold)}</div>${hold ? holdMark(hold[0], hold[1], 'check') : ''}`, w.s);
// A notice whose time gives its place to the word of the hold.
const notice = { ...fw };
const noticeFull = (w, p) => dev(`<div class="full">${p === undefined ? content(w, 'full', 180).html : content({ ...w, time: ['Seen'] }, 'full', 180).html.replace(/class="tm" style="color:[^"]*"/, `class="nm"`)}</div>${p === undefined ? '' : holdMark('l', p, 'check')}`, w.s);

// ---- the dots --------------------------------------------------------------------------------
const FIVE = [api, fw, docsAsk, pasta, mail];
const dotColor = (w, s) => (w.s === 'need' ? (s === 'need' ? K : O) : w.s === 'note' ? S[s].fg : QUIET[s]);
// rest: only the widgets that ask keep their dot (never this one: you are looking at it).
const dots = (list, cur, rest) => {
  const s = list[cur].s;
  return `<div style="position:absolute;right:13px;top:50%;transform:translateY(-50%);display:flex;flex-direction:column;gap:6px">${list.map((w, i) => `<div style="width:8px;height:${i === cur ? 20 : 8}px;border-radius:4px;background:${i === cur ? S[s].fg : dotColor(w, s)};${rest && (i === cur || w.s !== 'need') ? 'visibility:hidden;' : ''}"></div>`).join('')}</div>`;
};
const focus = (list, cur, rest) => dev(`${full(list[cur])}${rest === null ? '' : dots(list, cur, rest)}`, list[cur].s);

// ---- the time axis of the hold ---------------------------------------------------------------
const PX = 92, AX = 20;
const axis = (T) => {
  const seg = [[0, 0.3, '#C9C9C6', '#3a3a3a', '1'], [0.3, 1, '#8A8580', '#fff', '2'], [1, 2, '#2A2826', '#fff', '3 · tiles'], [2, T - 1, '#000', '#fff', '4 · keep holding'], [T - 1, T - 0.3, '#B23A0A', '#fff', '5 · Off']];
  const x = (t) => AX + t * PX;
  const tick = (t, lab, up) => `<line x1="${x(t)}" y1="30" x2="${x(t)}" y2="70" stroke="#161616" stroke-width="1"/><text x="${x(t)}" y="84" text-anchor="middle" font-size="11" fill="#161616">${t % 1 ? t.toFixed(1) : t} s</text>${up ? `<text x="${x(t)}" y="24" text-anchor="middle" font-size="11" font-weight="600" fill="#B23A0A">${lab}</text>` : ''}`;
  return `<div><div class="tag">CHIP TIME T = ${T} s</div><svg viewBox="0 0 608 92" width="608" height="92" style="display:block;font-family:Inter,sans-serif">
${seg.map(([a, b, f, c, lab]) => `<rect x="${x(a) + 1}" y="36" width="${(b - a) * PX - 2}" height="28" rx="5" fill="${f}"/><text x="${x((a + b) / 2)}" y="54.5" text-anchor="middle" font-size="11.5" font-weight="600" fill="${c}">${lab.length * 6.5 + 10 > (b - a) * PX ? lab[0] : lab}</text>`).join('')}
<rect x="${x(T - 0.3) + 1}" y="36" width="${0.3 * PX - 2}" height="28" rx="5" fill="none" stroke="#161616" stroke-dasharray="3 3"/>
${tick(0)}${tick(0.3)}${tick(1)}${tick(2)}${tick(T - 1, 'T − 1', true)}${tick(T - 0.3, '', false)}${tick(T, 'T', true)}
<text x="${x(T - 0.3) - 3}" y="12" text-anchor="middle" font-size="11" font-weight="600" fill="#B23A0A">T − 0.3: power off</text><line x1="${x(T - 0.3)}" y1="15" x2="${x(T - 0.3)}" y2="30" stroke="#B23A0A" stroke-width="1"/>
</svg></div>`;
};

// ================================================================================================
// The boards
// ================================================================================================
const boards = [];
const add = (file, title, over, h1, subline, body) => boards.push({ file, title, over, h1, sub: subline, body });
const grid = (cells) => `<div class="grid">${cells.join('\n')}</div>`;
const rules = (...qs) => `<div class="rules">${qs.join('')}</div>`;
const h2 = (t) => `<h2 class="h2">${t}</h2>`;
const OVER = 'CONTROL CENTRE · THE CHOSEN DESIGN · ';

// ---- a · the hold ----------------------------------------------------------------------------
add('Cc2aHold', 'Control centre: the hold', `${OVER}1 OF 7`, 'The hold',
  'One clock for the middle button. Held for 1 s it opens the tiles; held on, it powers the device off, and the firmware does that itself just before the power chip would. T is the chip\'s own hold time, read on the board.',
  `${grid([
    cellB(dev(scene, 'work'), 'Pressed', 'nothing shows for the first 0.3 s. Let go now: a short press, as always', '1 · 0 TO 0.3 s'),
    cellB(dev(`${scene}${holdMark('m', 0.55)}`, 'work'), 'The hold shows', 'the app icon drops in under the middle button and a ring closes round it. Let go now: nothing happens, it leaves', '2 · 0.3 TO 1 s'),
    cellB(tiles('sleep', {}, holdMark('m', 1)), 'The tiles open', 'while the button is still down: the change is the signal to let go. The mark stays, whole, for as long as the button is down', '3 · 1 s'),
    cellB(keepHolding(0.12), 'Held on', 'the whole screen says what holding on does, and how to stop. Let go: back to the tiles', '4 · 2 s'),
    cellB(keepHolding(0.8), 'The bar runs out', 'from 2 s to one second before the chip\'s time: 1 s on a 4 s chip, 3 s on a 6 s chip', '4 · 2 s TO T − 1'),
    cellB(off, 'Off', 'decided: letting go no longer stops it. The shrimp sleeps and says how to turn it on', '5 · T − 1'),
    cellB(dark, 'The power goes', 'the firmware switches it off 0.3 s before the chip would; if it ever hangs, the chip still cuts at T', 'T − 0.3'),
    cellB(tiles('sleep'), 'Let go at 1 s', 'the usual way through: the tiles, the ring on "Sleep"', 'LET GO AFTER FRAME 3'),
    cellB(dev(`<div class="full">${content(docsAsk, 'full', 180).html}</div>${holdMark('m', 0.3)}`, 'need'), 'On orange', 'the mark is an opaque black disc, so it reads on every surface', 'THE MARK ELSEWHERE'),
    cellB(dev(`<div class="full">${content(notice, 'full', 180).html}</div>${holdMark('m', 0.8)}`, 'note'), 'On white', 'the same; it sits in the top margin, over nothing', 'THE MARK ELSEWHERE'),
  ])}
${h2('Against the clock')}
<div style="display:flex;flex-direction:column;gap:18px">${axis(4)}${axis(6)}</div>
<table class="t"><tr><th>Let go</th><th>What happens</th></tr>
<tr><td><b>1 · before 0.3 s</b></td><td>a short press (it fires on release)</td></tr>
<tr><td><b>2 · 0.3 to 1 s</b></td><td>nothing; the mark leaves</td></tr>
<tr><td><b>3 · 1 to 2 s</b></td><td>the tiles stay open (from the tiles: they are closed)</td></tr>
<tr><td><b>4 · 2 s to T − 1</b></td><td>back to the tiles; nothing is switched off</td></tr>
<tr><td><b>5 · after T − 1</b></td><td>too late: "Off" shows and the power goes at T − 0.3</td></tr></table>
${rules(
    q('The mark:', 'a black disc of 30 units, 2 from the top edge, centred under the held button: a ring of 3 and the app icon at 14. It appears at 0.3 s and the ring is whole at 1 s.'),
    q('T:', 'the firmware reads the chip\'s hold time at boot. With 4 s "Keep holding" lasts one second, with 6 s three. Recommended: set the chip to 6 s. Below 4 s there is no room for the warning: the firmware lengthens it.'),
    q('From a dark screen', 'the press wakes it and the hold counts on: the same frames.'),
    q('Touch would add:', 'a swipe down from the top edge to open the tiles. Powering off stays on the button.'),
  )}`);

// ---- b · the tiles ---------------------------------------------------------------------------
add('Cc2bTiles', 'Control centre: the tiles', `${OVER}2 OF 7`, 'Six tiles',
  'A ring marks one tile and the line under the grid names it and says how it stands. Left and right move the ring, in reading order and round the ends; the middle button presses the tile. The ring always starts on "Sleep".',
  `${grid([
    cellB(tiles('sleep'), 'Sleep', 'the first tile: the hold, let go, one press, and the screen is off', '1 · WHERE IT OPENS'),
    cellB(tiles('battery'), 'Battery', 'the tile carries its number; the middle button opens the detail', '2 · RIGHT'),
    cellB(tiles('bright'), 'Brightness', 'four steps as pips; the middle button steps on', '3 · RIGHT'),
    cellB(tiles('speed'), 'Speed', 'three steps: calm, normal, snappy', '4 · RIGHT'),
    cellB(tiles('hub'), 'Hub', 'the bars are the Wi-Fi signal; the line names the hub; the middle button opens "This shrimp"', '5 · RIGHT'),
    cellB(tiles('power'), 'Power off', 'the middle button asks first. Right once more is "Sleep" again', '6 · RIGHT'),
  ])}
${rules(
    q('Sizes:', 'tiles of 54 with 9 between (round 5\'s grid of six), from 30 / 54; the ring is 3 units, 3 away from its tile. Above: the clock (15) and the device\'s name (14). Below: the tile\'s name (17) and its state (14 or 15). The top middle stays free for the hold mark.'),
    q('Buttons:', 'left and right move the ring; middle presses the tile; holding the middle button closes the tiles. Holding left or right does nothing here.'),
    q('It closes by itself', 'after 20 s without a press, and when the screen sleeps.'),
    q('One level down or on the phone, not here:', '"screen sleeps after", forget this hub, the exact dim times, Wi-Fi, renaming, updates.'),
    q('Touch would add:', 'a tap on a tile presses it (54 units are 9 mm). The ring and the line of words stay for the buttons.'),
  )}`);

// ---- c · pressing the tiles ------------------------------------------------------------------
const confirmHold = dev(`<div class="full">${askHtml(confirmOff, 'full', 180, ['r', 0.6])}</div>${holdMark('r', 0.6, 'check')}`, 'need');
add('Cc2cActions', 'Control centre: pressing the tiles', `${OVER}3 OF 7`, 'Pressing a tile',
  'An action runs, a value steps on to its next setting, a status opens its detail. Every press is the middle button.',
  `${h2('Sleep')}
${grid([
    cellB(dark, 'The screen is off', 'at once, and the tiles are closed. Wi-Fi and the hub stay on', 'MIDDLE ON "SLEEP"'),
    cellB(focus(FIVE, 0, false), 'Any button wakes it', 'that press only wakes. It wakes on what was there before, never on the tiles; a widget that needs you wakes it too', 'AWAKE AGAIN'),
  ])}
${h2('Battery')}
${grid([
    cellB(battery({ pct: 83, left: 'About 5 h left' }), 'On battery', 'the percent, and a rough time left once the device has watched the level fall for a while', 'MIDDLE ON "BATTERY"'),
    cellB(battery({ pct: 83 }), 'Time not known', 'nothing is shown rather than a guess', 'NO ESTIMATE YET'),
    cellB(battery({ pct: 46, charging: true }), 'Charging', 'a bolt in the battery and the word; no time', 'ON THE CABLE'),
    cellB(tiles('battery', { pct: 46, charging: true }), 'The tile while charging', 'the bolt on the tile too; the number stays', 'BACK ON THE TILES'),
  ])}
${h2('Brightness and speed')}
${grid([
    cellB(tiles('bright', { bright: 4 }), 'One step up', 'from 75 to 100; the screen itself is the preview', 'MIDDLE ON "BRIGHTNESS"'),
    cellB(tiles('bright', { bright: 1 }), 'Round again', 'after the last step it starts at the first: 25, 50, 75, 100', 'MIDDLE AGAIN'),
    cellB(tiles('speed', { speed: 3 }), 'Snappy', 'the next thing that moves already runs at the new speed', 'MIDDLE ON "SPEED"'),
    cellB(tiles('speed', { speed: 1 }), 'Round again', 'calm, normal, snappy', 'MIDDLE AGAIN'),
  ])}
${h2('Power off, through the tile')}
${grid([
    cellB(dev(full(confirmOff), 'need'), 'It asks first', 'the OS\'s own question, answered like every question: hold right for "Turn off", hold left or press middle for "Cancel"', 'MIDDLE ON "POWER OFF"'),
    cellB(confirmHold, 'Holding right', 'the option empties and fills from the right, a ring closes under the right button; at 0.8 s it is chosen', 'HOLD RIGHT'),
    cellB(off, 'Off', 'for 2 s, then the firmware switches the power off', 'CHOSEN'),
    cellB(dark, 'The power is off', 'the middle button turns it on', '2 s LATER'),
  ])}
${rules(
    q('The details', '(battery, "This shrimp") are one full screen each; the middle button goes back to the tiles, left and right do nothing.'),
    q('Stored on the device:', 'the brightness step and the speed step, saved when they change. Nothing else: the ring starts on "Sleep" every time.'),
  )}`);

// ---- d · moments -----------------------------------------------------------------------------
const KEY = ['Key', DEVICE.key], OSV = [DEVICE.os, DEVICE.version];
add('Cc2dMoments', 'Control centre: moments', `${OVER}4 OF 7`, 'A question, leaving, no hub',
  'What happens around the tiles: a question arrives while they are open, how you leave, and what they show while the hub is away or the device is not paired.',
  `${grid([
    cellB(tiles('speed', {}, peek), 'A question arrives', 'the ordinary peek over the bottom edge, and it stays. The ring does not move and no button of the tiles answers it', '1 · A QUESTION WHILE IT IS OPEN'),
    cellB(tiles('speed', {}, `${peek}${holdMark('m', 0.7)}`), 'Leaving', 'hold the middle button again: the same mark, and at 1 s the tiles close. Or wait 20 s', '2 · HOLD AGAIN'),
    cellB(dev(`<div class="full">${content(docsAsk, 'full', 180).html}</div>${dots(FIVE, 2, false)}`, 'need'), 'It lands on the question', 'full screen, with the dots for 2 s. Without a question it lands where you were', '3 · OUT'),
    cellB(shrimpPage([['Hub', DEVICE.hub], ['Wi-Fi', 'good'], KEY, OSV]), 'This shrimp', 'behind the hub tile: the device\'s name, its hub, the signal in a word, the key fingerprint, the version', '4 · MIDDLE ON "HUB"'),
    cellB(tiles('hub', { link: 'nohub', bars: 0 }), 'No Wi-Fi', 'no bars and a cross on the tile; the line says what it is doing', '5 · NO HUB'),
    cellB(tiles('hub', { link: 'nohub' }), 'Wi-Fi, but no hub', 'bars and a cross. Every other tile works as before', '5 · NO HUB'),
    cellB(shrimpPage([['Hub', 'not reachable'], ['Wi-Fi', 'good'], KEY, OSV]), 'The detail without a hub', 'the same screen; the hub\'s line says it', '6 · MIDDLE'),
    cellB(tiles('hub', { link: 'unpaired' }), 'Not paired', 'bars and a cross; the line shows the start of the key', '7 · NOT PAIRED'),
    cellB(shrimpPage([['Hub', 'not paired'], KEY, OSV], 'Compare on the hub'), 'The key in full', 'the fingerprint the hub shows when it asks to pair this device', '8 · MIDDLE'),
    `<div class="cell" style="justify-content:center">${rules(
      q('Without a hub', 'everything in the control centre works: the hold, sleep, the battery, brightness, speed, power off. The clock keeps counting from the last time the hub set it; a device that never met a hub shows no clock.'),
      q('The "No hub" strip', 'does not rise over the tiles: the hub tile says the same. The hold opens the tiles over the pairing screens too.'),
    )}</div>`,
  ])}`);

// ---- e · the dots ----------------------------------------------------------------------------
const TWO = [api, { ...AG.ask(0), time: ['1m'] }, docsAsk, pasta, mail];
add('Cc2eDots', 'Position dots, as chosen', `${OVER}5 OF 7`, 'The dots',
  'In full screen one widget hides the others. Dots on the right edge say how many there are and which one this is. All of them show for 2 s after a move or a wake; at rest only the ones that ask stay, in orange. Five widgets here: an agent working, one done, one asking, a timer, the mail.',
  `${h2('For 2 s after a move or a wake: all of them')}
${grid([
    cellB(focus(FIVE, 0, false), 'Working', 'the first of five: the long mark. White is the agent with news, orange the one that asks', 'JUST MOVED'),
    cellB(focus(FIVE, 3, false), 'Calm', 'the fourth of five', 'JUST MOVED'),
    cellB(focus(FIVE, 2, false), 'Needs you', 'on orange the marks are black, the quiet ones the darker orange', 'JUST MOVED'),
    cellB(focus(FIVE, 1, false), 'News', 'on white the marks are black, the quiet ones light grey', 'JUST MOVED'),
  ])}
${h2('At rest: only the asks')}
${grid([
    cellB(focus(FIVE, 0, true), 'Working, a question waits', 'one orange dot, in its own place in the column: third of five, so below', 'AT REST'),
    cellB(focus(FIVE, 3, true), 'Calm, a question waits', 'the same dot, now above the middle: it is one up', 'AT REST'),
    cellB(focus(FIVE, 1, true), 'News, a question waits', 'orange reads on white as well', 'AT REST'),
    cellB(focus(FIVE, 2, true), 'On the question itself', 'nothing: you are looking at the one that asks', 'AT REST'),
    cellB(focus(TWO, 2, true), 'Two questions', 'on one of them, the other keeps its dot: black on orange', 'AT REST'),
    cellB(focus([api, fw, pasta, mail], 0, true), 'Nobody asks', 'no dots at all: the screen is the widget', 'AT REST'),
  ])}
${h2('Where there are none')}
${grid([
    cellB(dev(stack(P(api, 119, 'top'), P(fw, 119, 'bottom'))), 'A split, a stack, an accordion', 'everything is on screen', 'NO DOTS'),
    cellB(tiles('sleep'), 'The control centre', 'a question shows as the peek instead', 'NO DOTS'),
  ])}
${rules(
    q('Sizes:', 'dots of 8 units, the long one 8 × 20, 6 apart, centred on the right edge 13 units in: inside the 30-unit margin, never over content. One widget: no dots. More than six: six dots, the last stands for the rest.'),
    q('Order:', 'top to bottom is the order left (up) and right (down) step through.'),
    q('Colours:', 'this one is the long mark in the text colour; an ask is orange (black on orange); news is the text colour; the rest is a quiet grey of the surface. All opaque.'),
    q('Coming and going:', 'the dots appear at once and leave by shrinking to nothing in 0.2 s; no fading. An orange dot appears the moment its widget asks, and goes when it is answered.'),
    q('Later, maybe a setting:', 'always, 2 s, or never.'),
  )}`);

// ---- f · a hold on left or right -------------------------------------------------------------
const stackAsk = (hold) => dev(`${stack(P(api, 34, 'top'), `<div class="pane" style="background:${O};color:${K};height:168px">${askHtml(docsAsk, 'opened', 168 - 20, hold)}</div>`, P(mail, 34, 'bottom'))}${hold ? holdMark(hold[0], hold[1], 'check') : ''}`);
add('Cc2fPress', 'A long press on left or right', `${OVER}6 OF 7`, 'Holding left or right',
  'A long press acts on the widget you are looking at: it answers a question or marks a notice as seen. Short presses always navigate. So that a hold is never mistaken for a press, it shows from 0.3 s and acts at 0.8 s, while the button is still down.',
  `${h2('On a question')}
${grid([
    cellB(askFull(docsAsk), 'At rest', 'two options; the second is the filled one', 'A QUESTION, FULL SCREEN'),
    cellB(askFull(docsAsk, ['l', 0.5]), 'Holding left: the first option', 'it fills from the left, the other one dims, and a ring closes under the left button', 'HOLD LEFT · 0.3 TO 0.8 s'),
    cellB(askFull(docsAsk, ['r', 0.5]), 'Holding right: the second option', 'it empties, then fills from the right: the same picture, mirrored', 'HOLD RIGHT · 0.3 TO 0.8 s'),
    cellB(dev(`<div class="full">${content({ ...docsAsk, answered: 1 }, 'full', 180).html}</div>`, 'need'), 'Chosen', 'at 0.8 s: the check, for one second, as today. Let go earlier and the button drains: nothing is answered', '0.8 s'),
    cellB(stackAsk(), 'A question in an open pane', 'the open pane is the one you are looking at', 'IN A STACK'),
    cellB(stackAsk(['l', 0.45]), 'Holding left there', 'the same fill in buttons of 40. The mark hangs from the top edge in every layout, so here it covers the start of the first strip for half a second', 'IN A STACK · HOLD LEFT'),
  ])}
${h2('On a notice')}
${grid([
    cellB(noticeFull(notice), 'At rest', 'news: an agent is done', 'A NOTICE, FULL SCREEN'),
    cellB(noticeFull(notice, 0.6), 'Holding left: seen', 'the ring with a check closes under the left button, and the time gives its place to the word', 'HOLD LEFT · 0.3 TO 0.8 s'),
    cellB(focus([api, pasta, mail], 0, false), 'Seen', 'at 0.8 s the notice leaves and the next widget shows, with the dots for 2 s', '0.8 s'),
    cellB(noticeFull(notice), 'Holding right', 'means nothing on a notice: nothing shows, and letting go is a short press', 'HOLD RIGHT'),
  ])}
<table class="t"><tr><th>Looking at</th><th>Hold left</th><th>Hold right</th><th>Hold middle</th></tr>
<tr><td><b>an unanswered question</b></td><td>the first option</td><td>the second option</td><td rowspan="4">the OS: the tiles at 1 s,<br>then power off</td></tr>
<tr><td><b>a notice</b></td><td>seen</td><td class="no">nothing</td></tr>
<tr><td><b>anything else</b></td><td class="no">nothing</td><td class="no">nothing</td></tr>
<tr><td><b>the tiles</b></td><td class="no">nothing</td><td class="no">nothing</td></tr></table>
${rules(
    q('The clock:', 'under 0.3 s nothing shows and the release is a short press. From 0.3 s the hold shows; letting go now does nothing at all. At 0.8 s it acts, with the button still down.'),
    q('Where a hold means nothing,', 'nothing shows and the release is a short press however long it took.'),
    q('"The widget you are looking at"', 'is the focused one, or the open pane of a stack. In an even split nothing is open: the hold then goes to the only unanswered question on screen, if there is exactly one.'),
    q('The mark', 'is the middle button\'s mark with a check: 30 units, under the held button. On a question the button on screen is the main sign; on a notice the mark and the word are.'),
    q('Touch would add:', 'a tap on an option; a swipe to the side for "seen".'),
  )}`);

// ---- g · the icons ---------------------------------------------------------------------------
const ICONS = [
  ['moon', 'sleep', 'new', (s, k) => glyph('moon', s, W, k)],
  ['battery', 'battery', 'the first pass\'s, redrawn: the level is a bar inside', (s, k) => battG(s, W, k, { level: 0.83 })],
  ['sun', 'brightness', 'new', (s, k) => glyph('sun', s, W, k)],
  ['speed', 'speed', 'new', (s, k) => glyph('speed', s, W, k)],
  ['bars', 'hub and signal', 'new', (s, k) => glyph('bars', s, W, k, { n: 3 })],
  ['power', 'power off', 'new', (s, k) => glyph('power', s, W, k)],
];
const sw = (inner, wd, hg, bg = '#000') => `<div style="width:${wd}px;height:${hg}px;border-radius:14px;background:${bg};display:flex;align-items:center;justify-content:center;gap:12px">${inner}</div>`;
add('Cc2gIcons', 'Control centre: the icons', `${OVER}7 OF 7`, 'Six icons without words',
  'The tile icons are drawn like round 5\'s kind icons: solid shapes on a 24 grid, round ends, details cut out in the surface colour. Large to judge the shape, then at the size of the tile.',
  `<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:26px 14px">${ICONS.map(([n, use, src, g]) => `<div style="display:flex;flex-direction:column;align-items:center;gap:8px">${sw(g(64, K), 104, 104)}<div style="display:flex;gap:8px;align-items:center">${sw(`<div style="width:54px;height:54px;border-radius:16px;background:${GREY};display:flex;align-items:center;justify-content:center">${g(n === 'speed' ? 24 : n === 'sun' ? 26 : n === 'battery' || n === 'bars' ? 28 : 30, GREY)}</div>`, 70, 70)}${sw(g(22, K), 38, 38)}</div><div class="cap" style="text-align:center">${n} <span>· ${use}<br>${src}</span></div></div>`).join('')}</div>
${h2('The whole row at true size')}
<div style="display:flex;justify-content:center">${dev(`${gridT(null, ST)}`)}</div>
${h2('States')}
<div style="display:flex;flex-direction:column;gap:14px">
<div style="display:flex;gap:10px;align-items:center">${sw([1, 0.6, 0.3, 0.08].map((l) => battG(28, W, K, { level: l })).join('') + battG(28, W, K, { charging: true }), 220, 52)}<div class="cap">battery <span>· full, 60, 30, 8 percent: a bar inside the body; whole with a bolt while charging</span></div></div>
<div style="display:flex;gap:10px;align-items:center">${sw([4, 3, 2, 1, 0].map((n) => glyph('bars', 28, W, K, { n })).join(''), 220, 52)}<div class="cap">bars <span>· the Wi-Fi signal, four to none; missing bars in an opaque grey</span></div></div>
<div style="display:flex;gap:10px;align-items:center">${sw(`${linkIcon(28, { link: 'nohub', bars: 3 }, 'calm')}<div style="width:8px"></div>${linkIcon(28, { link: 'nohub', bars: 0 }, 'calm')}`, 220, 52)}<div class="cap">bars with a cross <span>· no hub: round 5's cross badge, unchanged</span></div></div>
<div style="display:flex;gap:10px;align-items:center">${sw(`<div style="position:relative;width:30px;height:30px">${holdMark('m', 0.7).replace(/left:\d+px;top:2px/, 'left:0;top:0')}</div><div style="position:relative;width:30px;height:30px">${holdMark('m', 0.7, 'check').replace(/left:\d+px;top:2px/, 'left:0;top:0')}</div>`, 220, 52, GREY)}<div class="cap">the hold mark <span>· kind "app" and the check at 14 in a ring of 3: both exist, only the ring is new</span></div></div>
</div>
${rules(
    q('Verdict at true size:', 'moon, sun, battery, bars and power read at once. The double chevron reads as "faster", which is enough with its three pips; it is the weakest and the first to swap if the panel disagrees.'),
    q('New glyphs for the firmware:', 'moon, sun, speed, bars (five states), power, and the battery with its level and bolt. Reused: the shrimp, kind "app", the check and the cross badge.'),
    q('Sizes on the tile:', 'moon and power 30, battery and bars 28, sun 26, speed 24: balanced by eye, since the shapes fill their box differently. Pips are 8 × 4; the battery\'s number is 14.'),
  )}`);

// ---- write -----------------------------------------------------------------------------------
// Board heights are measured from the rendered pages; a board that grows needs its height here
// and in boards/canvas.json. CC2_HEIGHTS (JSON) overrides them while measuring.
const HEIGHTS = { Cc2aHold: 3112, Cc2bTiles: 1692, Cc2cActions: 3378, Cc2dMoments: 2210, Cc2eDots: 3068, Cc2fPress: 2913, Cc2gIcons: 1684 };
if (process.env.CC2_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.CC2_HEIGHTS));
if (require.main === module) {
  for (const b of boards) {
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), board(b.title, 720, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(CSS0, CSS));
  }
  console.log(boards.length, 'boards written:', boards.map((b) => b.file).join(' '));
}

// The pieces round 7 builds on (r7-boards.cjs).
module.exports = { BTN_X, holdMark, battG, ST, tiles, tilesIn, gridT, holdButtons, askHtml, askFull, noticeFull, dots, focus, FIVE };
