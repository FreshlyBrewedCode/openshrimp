// Writes the boards of round 10 into boards/: R10*.dc.html. The update moments of ADR 0015 (epic
// #174, task 6): the question (R10Question), the progress (R10Progress), restarting, the first
// minute, "Updated" and "Went back" (R10After), a hub that is older than its shrimp (R10Hub),
// trusting the hub's firmware key (R10Trust), the version and "Check for updates" in the control
// centre (R10Control), the phone app's side (R10Phone) and the builders' sheet (R10Build). See
// round-10-update-moments.md. Every device frame is built from the pieces of the earlier rounds
// (r5, r5b, r5c, r5d, cc, cc2, r7's QR code) on the splash's fixed grid (round 7), so the boards
// sit in the same design: no new colour, no new type size. The phone frames repeat round 6's
// language (PR #112, not on main: its few rules are restated here). Blue is the boards'
// annotation colour and never on the device. Usage: node r10-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, DIMW, shrimp, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { S, measure, cutTo, fitHead, headHtml, kicon, badge, iconB, P, F, q, stateShrimp, KIND } = B;
const C = require('./r5c-boards.cjs'); // also gives the kind "device" its round-5c glyph
const { over, at, dimmed } = C;
const CC = require('./cc-boards.cjs');
const { fits, DEVICE, line, tm, hint, keys: keyDots } = CC;
const CC2 = require('./cc2-boards.cjs');
const D = require('./r5d-boards.cjs');
const R7 = require('./r7-boards.cjs');
const QR = require('./r7-qr.cjs');
const OUT = path.join(__dirname, 'boards');

const FONT = "'Space Grotesk',sans-serif";
const HUB = DEVICE.hub, NAME = DEVICE.name, OS = DEVICE.os;
const FROM = '0.2.0', TO = '0.3.0', NEXT = '0.3.1', HASH = '5c25cc2', PRODUCT = 'OpenShrimp';
const OFF = '#5A5652', OD = '#80351F', BLUE = '#1F6FEB';

// ================================================================================================
// THE BOARDS' OWN PIECES (annotations, rows, the strip that says what the three buttons do)
// ================================================================================================
const ann = (frame, layers) => frame.replace(/<\/div>$/, `${layers}</div>`);
const chip = (x, y, text) => at(`left:${x}px;top:${y}px;transform:translate(-50%,-50%);background:${BLUE};color:#fff;font:700 11px/15px Inter,sans-serif;padding:1px 7px;border-radius:8px;white-space:nowrap;box-shadow:0 0 0 1.5px #fff`, text);
const finger = (x, y, d = 44) => at(`left:${x - d / 2}px;top:${y - d / 2}px;width:${d}px;height:${d}px;box-sizing:border-box;border-radius:50%;border:2.5px solid ${BLUE};background:rgba(31,111,235,0.3);box-shadow:0 0 0 1.5px #fff`, '');
const h2 = (t) => `<h2 class="h2">${t}</h2>`;
const rules = (...qs) => `<div class="rules">${qs.join('')}</div>`;
// Above a frame: what the left, the middle and the right button do there ('' = nothing).
const keysRow = (k) => `<div class="keys">${k.map((t) => `<div${t ? '' : ' class="n"'}><i></i>${t || 'nothing'}</div>`).join('')}</div>`;
const NOKEYS = '<!--keys-->';
const cell = (html, bold, rest, tag, k) => `<div class="cell"><div class="tag">${tag ?? ''}</div>${k ? keysRow(k) : NOKEYS}${html}<div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const rows3 = (cells) => { const any = cells.some((c) => c.includes('class="keys"')); return `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">${cells.map((c) => c.split(NOKEYS).join(any ? '<div class="keys" style="visibility:hidden"><div><i></i>x</div></div>' : '')).join('\n')}</div>`; };
const REC = ' · RECOMMENDED';
// A time line: rows of segments, their widths in proportion. Kinds: k (black), o (orange),
// w (white), g (grey: elsewhere), x (nothing shows).
const tl = (rowsT) => `<div class="tl">${rowsT.map(([label, segs]) => `<div class="tlr"><div class="tll">${label}</div><div class="tlb">${segs.map(([text, secs, kind = 'k']) => `<div class="tls ${kind}" style="flex:${secs} 1 0">${text}</div>`).join('')}</div></div>`).join('')}</div>`;

// ================================================================================================
// THE TITLE CARD (round 7's splash, on its fixed grid) AND WHAT THIS ROUND ADDS TO IT
// ================================================================================================
// The mark (88) at top 32, the word (36 / 38) at 126, a first line at 168 (22 high), then a
// second line at 190 (18 high) or three dots at 200. New: the word changes with the moment, and
// two pills may sit at the top edge under the left and the right button.
const TOP = 32, MARK = 88, LINE_W = 184;
const tline = (text, c, weight = 500, size = 16) => `<div style="font:${weight} ${size}px/${size >= 16 ? 22 : 18}px ${FONT};color:${c};white-space:nowrap">${fits(text, size, weight, LINE_W)}</div>`;
const l1 = (text, c = W) => tline(text, c, 600, 17);
const l2 = (text, c = DIM) => tline(text, c, 500, 14);
const tdots = (on, c = W, off = OFF) => `<div style="display:flex;gap:8px;margin-top:10px">${[0, 1, 2].map((i) => `<div style="width:8px;height:8px;border-radius:4px;background:${i < on ? c : off}"></div>`).join('')}</div>`;
// "0.2.0 → 0.3.0": the arrow is a shape (the fonts bake no arrow), 17 / 600.
const arrow = (c, w = 18) => `<svg viewBox="0 0 20 12" width="${w}" height="${w * 0.6}" style="display:block;flex:none" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6h15M12 1.5l5 4.5-5 4.5"/></svg>`;
const fromTo = (a = FROM, b = TO, c = W) => { fits(`${a} ${b}`, 17, 600, LINE_W - 30); return `<div style="display:flex;align-items:center;gap:7px;height:22px;font:600 17px/22px ${FONT};color:${c};white-space:nowrap">${a}${arrow(c)}${b}</div>`; };
const card = ({ s = 'calm', mark, word, lines = [], pills = '', wordC }) => dev(`<div style="position:absolute;inset:0;box-sizing:border-box;padding-top:${TOP}px;display:flex;flex-direction:column;align-items:center">${mark}<div style="height:6px"></div><div class="v" style="font-size:36px;line-height:38px;color:${wordC ?? S[s].fg};white-space:nowrap">${fits(word, 36, 700, LINE_W, -0.03)}</div><div style="height:4px"></div>${lines.join('')}</div>${pills}`, s);
// The marks.
const mShrimp = (c = O, eye = K) => shrimp(MARK, c, eye);
const withBadge = (inner, mark, s = 'calm') => `<div style="position:relative;width:${MARK}px;height:${MARK}px;flex:none">${inner}<div style="position:absolute;right:-19px;bottom:-3px">${badge(mark, 39, s)}</div></div>`;
const mWarn = (s = 'calm') => withBadge(s === 'need' ? mShrimp(K, O) : mShrimp(O, K), 'warn', s);
const mBatt = (level) => CC2.battG(MARK, W, K, { level });
// The shrimp as a gauge: its seven body segments and the tail fan are eight parts, lit from the
// head to the tail; the rest stays in the orange at half (the empty state's colour, round 7).
const ARCS = [[22, 58, 174], [20, 34, 236], [19, 34, 274], [17, 34, 312], [15, 32, 350], [13, 30, 26], [11, 26, 60]];
const gShrimp = (lit, size = MARK, on = O, off = OD, eye = K) => {
  const c = (i) => (i < lit ? on : off);
  return `<svg viewBox="0 0 100 100" width="${size}" height="${size}" fill="none" style="flex:none;display:block" role="img" aria-label="The shrimp, ${lit} of 8 parts lit">
${ARCS.map(([sw, len, rot], i) => `<circle cx="50" cy="50" r="26" pathLength="360" stroke="${c(i)}" stroke-width="${sw}" stroke-dasharray="${len} ${360 - len}" transform="rotate(${rot} 50 50)"/>`).join('')}
<path d="M50 71L33 64L37 76L32 88L50 81Z" fill="${c(7)}"/>
<path d="M15 50C4 56 2 70 8 82M18 52C10 62 10 74 16 84" stroke="${c(0)}" stroke-width="2.5" stroke-linecap="round"/>
<circle cx="23" cy="37" r="3.2" fill="${eye}"/></svg>`;
};
const litOf = (pct) => Math.floor(pct * 8 / 100);

// ---- the pills: a word under the left and the right button -------------------------------------
// As the overlay's No and Yes (round 5): 28 high, 6 from the top, centred under the buttons at
// 60 and 180; as wide as the word needs (56 at least). Modes: line (outlined), fill, hold (it
// fills from the held button's side), chosen (filled, with a check), off (the one not chosen).
const BTN = { l: 60, r: 180 };
const CHECKG = (c) => `<svg viewBox="0 0 20 16" width="17" height="14" style="display:block;flex:none" fill="none"><path d="M3 8.5l5 5L17 3" stroke="${c}" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const pill = (side, text, s = 'calm', mode = 'line', p = 0.55) => {
  const { fg, bg, off } = S[s], m = Math.ceil(measure(text, 17, 600)), edge = side === 'l' ? 'left' : 'right';
  // 86 is the widest a pill may be before the screen's corner (radius 46) cuts its own.
  const w0 = Math.max(56, m + 24) > 86 ? m + 18 : Math.max(56, m + 24);
  if (w0 > 86) throw new Error(`pill "${text}" is ${w0} wide`);
  // Chosen, it grows by the check (21) towards the middle: its outer edge stays.
  const w = w0 + (mode === 'chosen' ? 21 : 0), left = BTN[side] - w0 / 2 - (mode === 'chosen' && side === 'r' ? 21 : 0);
  const base = `left:${left}px;top:6px;width:${w}px;height:28px;box-sizing:border-box;border-radius:14px;border:2px solid;display:flex;align-items:center;justify-content:center;gap:4px;font:600 17px/21px ${FONT};white-space:nowrap;overflow:hidden;`;
  if (mode === 'fill') return at(`${base}border-color:${fg};background:${fg};color:${bg}`, text);
  if (mode === 'chosen') return at(`${base}border-color:${fg};background:${fg};color:${bg}`, `${CHECKG(bg)}${text}`);
  if (mode === 'off') return at(`${base}border-color:${off};background:${bg};color:${off}`, text);
  if (mode === 'hold') return at(`${base}border-color:${fg};background:${bg};color:${fg}`, `${text}<div style="position:absolute;${edge}:0;top:0;bottom:0;width:${Math.round(p * 100)}%;background:${fg};overflow:hidden"><div style="position:absolute;${edge}:0;top:0;width:${w - 4}px;height:24px;display:flex;align-items:center;justify-content:center;color:${bg}">${text}</div></div>`);
  return at(`${base}border-color:${fg};background:${bg};color:${fg}`, text);
};
const pills = (l, r, s = 'calm', state) => {
  const m = { hold: ['off', 'hold'], yes: ['off', 'chosen'], no: ['chosen', 'off'], holdL: ['hold', 'off'] }[state] ?? ['line', 'fill'];
  return `${l ? pill('l', l, s, m[0]) : ''}${r ? pill('r', r, s, m[1]) : ''}`;
};

// ---- the two buttons of an ask (round 5), for the screens that stay asks ------------------------
const choice = (s, labels, { h = 46, fill = 1, answered, grow = [1, 1], check = false, dim } = {}) => {
  const { fg, bg, off } = S[s], onCalm = s === 'calm' || s === 'calm2';
  const fillBg = onCalm ? O : fg, fillFg = onCalm ? K : bg;
  // Each button's room: its share of 170 (180 less the gap), less 20 for the border and the air;
  // a button that will wear the check keeps room for it, so the row does not jump when it is answered.
  const sum = grow[0] + grow[1], room = (i) => 170 * grow[i] / sum - (check && i === 1 ? 30 : 20);
  const fs = labels.some((l, i) => measure(l, 17, 600) > room(i)) ? 15 : 17;
  labels.forEach((l, i) => fits(l, fs, 600, room(i)));
  const one = (label, i) => {
    let st = `border-color:${fg}`, inner = label;
    if (i === dim) st = `border-color:${off};color:${off}`;
    else if (answered === undefined) { if (i === fill) st = `border-color:${fillBg};background:${fillBg};color:${fillFg}`; }
    else if (answered === i) { st = `border-color:${fillBg};background:${fillBg};color:${fillFg}`; inner = `${CHECKG(fillFg)}${label}`; }
    else st = `border-color:${off};color:${off}`;
    return `<div class="btn" style="flex:${grow[i]} 1 0;height:${h}px;border-radius:${h / 2}px;font-size:${fs}px;gap:5px;${st}">${inner}</div>`;
  };
  return `<div class="btns" style="gap:10px">${labels.map(one).join('')}</div>`;
};
// The OS's own question, as "Forget studio?" and "Power off?" are drawn (round 7, the control centre).
const osAsk = ({ head, opts = [[36, 2], [28, 3], [22, 3]], labels, mark = 'ask', detail = '', h = 46, s = 'need', right = '', answered, fill = 1, grow, check }) => {
  const f = fitHead(head, opts, 180);
  if (f.cut) throw new Error(`"${head}" is cut`);
  return dev(`<div class="full">${line(iconB('device', 22, s, mark), OS, right)}<div style="height:8px"></div>${headHtml(f)}${detail}<div style="height:${h === 46 ? 14 : 10}px"></div>${choice(s, labels, { h, answered, fill, grow, check })}</div>`, s);
};
const det = (text, c, size = 16) => `<div style="font:500 ${size}px/${size >= 16 ? 22 : 18}px ${FONT};color:${c};white-space:nowrap;margin-top:2px">${fits(text, size, 500, 180)}</div>`;

// ---- scenes underneath ---------------------------------------------------------------------------
const sPasta = C.calm, sApi = F(CC.api);
const strip = (w, top = CC.api) => dev(stack(P(top, 204, 'top'), P(w, 34, 'bottom')));
const rising = (frame, w = CC.api) => ann(frame, at(`left:0;right:0;bottom:0;height:112px;background:${GREY};box-sizing:border-box;padding:0 30px 6px;display:flex;flex-direction:column;justify-content:center`, `<div style="opacity:0.45">${B.content(w, 'half', 87).html}</div>`));

// ================================================================================================
// 1 · THE QUESTION
// ================================================================================================
const scopeLine = { one: 'hub + this shrimp', many: 'hub + 3 shrimps', two: 'hub + 2 shrimps', hub: 'the hub only', shrimps: '2 shrimps', low: 'starts once plugged in' };
const qCard = (scope = scopeLine.two, state, to = TO) => card({ s: 'need', mark: mShrimp(K, O), word: 'Update?', lines: [l1(`${PRODUCT} ${to}`, K), l2(scope, K)], pills: pills('Later', 'Update', 'need', state) });
// A · the OS's ask. The scope needs a line the ask form does not have: buttons of 40 make room.
const qAsk = osAsk({ head: `Update to ${TO}?`, opts: [[36, 2]], labels: ['Later', 'Update'], detail: det('Hub + 2 shrimps', K), h: 40 });
// C · the overlay: the assistant's shrimp asks in its bubble, over the dimmed scene.
const bubQ = { w: Math.ceil(measure(`Update to ${TO}?`, 17, 600)), h: 40, html: `<div style="text-align:left">Update to ${TO}?<div style="font:600 15px/19px ${FONT};color:${DIMW}">hub + 2 shrimps</div></div>` };
const qOver = over(sPasta, `${D.pop.shrimp('talk')}${D.bub(bubQ, 72)}${pills('Later', 'Update')}`);
// Low on battery: the answer is taken, the start waits for the cable.
const plugCard = card({ mark: mBatt(0.34), word: 'Plug me in', lines: [l1(`to update to ${TO}`), l2('34 % · it starts above 50 %')] });
const K_Q = ['hold: Later', '', 'hold: Update'];
const question = {
  file: 'R10Question', title: 'The update question', over: 'ROUND 10 · THE UPDATE MOMENTS · 1 · THE QUESTION', h1: 'The shrimp asks to update',
  sub: `ADR 0015: once a day the hub looks for a new release; when a shrimp is idle it fills its screen with "Update to ${TO}? · hub + 2 shrimps · Later / Update". One Yes, on any of your shrimps or in the phone app, covers the hub and every shrimp. It is a forced full-screen moment, not a widget. Three ways to draw it from the language as it is, then the recommended one in every variant: what it covers, a shrimp that is low on battery, the day after "Later", how it is answered, and when it shows. Above a frame: what the left, the middle and the right button do there.`,
  body: `${h2('Three ways to ask · B recommended')}
${rows3([
    cell(qAsk, 'An ask like any other', `the OS's own question on orange, as "Forget ${HUB}?" and "Power off?" are: a byline, the question at 36, two buttons. Nothing new to build. Until you read the byline it is an agent's ask`, 'A · THE OS\'S ASK', K_Q),
    cell(qCard(), 'The title card asks', `the splash's "your turn" card: full orange, the black shrimp, one word, two lines. Later and Update sit at the top edge, under the left and the right button`, `B · THE TITLE CARD${REC}`, K_Q),
    cell(qOver, 'The shrimp says it', `round 5's overlay: the shrimp rises over the dimmed scene and asks in its bubble. The most alive of the three. The scene stays in view, and a short press answers, as in every approval`, 'C · THE SHRIMP ASKS', ['Later', '', 'Update']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>A · The OS's ask</th><th>B · The title card (recommended)</th><th>C · The shrimp asks</th></tr>
<tr><td><b>In the language it is</b></td><td>the ask of "Power off?" and "Forget ${HUB}?"</td><td>the splash of round 7: "Ready to pair", "Set me up over USB"</td><td>the overlay's approval</td></tr>
<tr><td><b>Who is speaking</b></td><td>"ShrimpOS", in a byline of 15</td><td class="yes">the device itself: the shrimp is the mark, 88 units</td><td>the assistant, whose voice this is not</td></tr>
<tr><td><b>Told apart from an agent's ask</b></td><td>by the icon and the name in the byline</td><td class="yes">at a glance: no widget looks like a title card</td><td>at a glance, but it looks like a talk you did not start</td></tr>
<tr><td><b>Later and Update</b></td><td>two buttons of 40 at the bottom</td><td class="yes">two pills under the buttons that answer them</td><td>two pills under the buttons</td></tr>
<tr><td><b>What follows</b></td><td>a cut to another kind of screen</td><td class="yes">the same card: the shrimp stands still, the surface turns black, the word becomes "0 %"</td><td>the shrimp sinks, then another kind of screen</td></tr>
<tr><td><b>To build</b></td><td class="yes">nothing: an ask of the OS with one more line</td><td>pills on the title card (the overlay's, on a surface)</td><td>the hub drives the overlay without a talk; a second line in the bubble</td></tr></table>
${rules(
    q('Recommended: B · the title card.', `An update is the device speaking about itself, and round 7 gave that a form: the title card. Its colours already say whose turn it is: full orange with a black shrimp when it is yours, black with the orange shrimp while the device gets on by itself. So the whole update is one card on one grid: you answer on orange, the surface turns black, the word under the shrimp counts up, the shrimp restarts into the splash you know. Nothing jumps and no new kind of screen is learned.`),
    q('Is the shrimp on the update screens? Yes, as the mark.', `The black shrimp asks, the orange shrimp works (R10Progress: it is the progress). It is the splash's shrimp, standing still. The overlay's shrimp, which rises and speaks, stays the assistant's: it never says anything about firmware.`),
    q('The rule this suggests:', `when the device comes to you by itself (an update, trusting a hub's firmware, R10Trust), the shrimp stands on orange and asks, with pills. When you went to the device (the control centre's "Power off?", "Forget ${HUB}?", going back to an older firmware on R10Hub), it is an ask in place, as today.`),
    q('The words:', `"Update?" is the one word at 36: a question that reads across the desk. "${PRODUCT} ${TO}" is what (the one version number of hub, firmware and app), "hub + 2 shrimps" is what the Yes covers. In A the ADR's sentence stands whole: "Update to ${TO}?".`),
    q('Why not A:', `it is correct and costs nothing, and it is the fallback if B is not wanted. But an orange ask is what agents send all day; a question that restarts the device should not look like one more of them.`),
    q('Why not C:', `the bubble is the assistant talking, and the scene behind it says "this is a conversation". An approval in the overlay is answered by a short press, because you just spoke; here nobody spoke, and a press that was meant for something else would start an update.`),
  )}
${h2('B in every variant: what the Yes covers')}
${rows3([
    cell(qCard(scopeLine.one), 'One shrimp', 'the hub and the shrimp you are looking at', 'HUB + ONE SHRIMP', K_Q),
    cell(qCard(scopeLine.many), 'Several', 'the count includes this one. The hub goes first, then the shrimps one after another (R10Progress)', 'HUB + SEVERAL', K_Q),
    cell(qCard(scopeLine.hub), 'Only the hub changed', `this shrimp's firmware is the same in ${TO}, so it is skipped. The question still comes here: it is where you are`, 'THE HUB ONLY', K_Q),
    cell(qCard(scopeLine.shrimps), 'Only shrimps', 'the hub already runs it, or cannot replace itself (a checkout, Nix): then it is asked for the shrimps alone. With one: "this shrimp"', 'SHRIMPS ONLY', K_Q),
    cell(qCard(scopeLine.low), 'Low on battery, alone', 'on battery under 50 % it cannot start. It still asks, and the second line says what will happen', 'BELOW THE POWER RULE', K_Q),
    cell(qCard(), 'The next day', 'after "Later": the same card, word for word, once a day. It never grows louder, and it never counts the days', 'ASKED AGAIN', K_Q),
  ])}
${rules(
    q('One line says what the Yes covers,', 'in five forms: "hub + this shrimp", "hub + 3 shrimps", "the hub only", "2 shrimps" (or "this shrimp"), and "starts once plugged in". Never two of them: if this shrimp is low and others can go, the line stays the count and the card after the Yes says the rest (below).'),
    q('If a newer release arrives while one waits,', `the card asks for the newest ("${PRODUCT} ${NEXT}"). It is still one question a day.`),
  )}
${h2('Answering: hold, or tap')}
${rows3([
    cell(qCard(scopeLine.two, 'hold'), 'A hold fills the pill', 'from 0.3 s the pill under the held button fills from its side and the other one dims; at 0.8 s it is chosen. The pill is the hold\'s mark: nothing else is drawn', 'HOLD RIGHT · 0.5 s', ['', '', 'held']),
    cell(qCard(scopeLine.two, 'yes'), 'Got it', 'the chosen pill is filled and wears a check, the other one is dim, for a second. Then the surface turns black and the card counts (R10Progress)', 'UPDATE · 1 s', ['', '', '']),
    cell(ann(qCard(scopeLine.two, 'no'), `${finger(60, 45, 20)}`), 'Later, here by a tap', 'a tap on a pill answers at once, from its half of the top band (120 × 46). After the second the scene is back; the card returns tomorrow', 'LATER · 1 s', ['', '', '']),
  ])}
${rules(
    q('A hold, not a short press,', 'because the card arrives by itself. A press that was on its way to turn a page must not start an update, and 0.8 s under the thumb is how every ask on the device is answered. A short press of left or right does nothing here. A tap answers at once, as on every option: a fingertip on the word can mean nothing else. The pills are live once the card has stood for 0.4 s.'),
    q('"Later" is always safe:', 'nothing changes, and the question is back the next day. Until then the update waits one level down in the control centre (R10Control), so you can start it when it suits you.'),
  )}
${h2('Below the power rule: the Yes is taken, the start waits')}
${rows3([
    cell(qCard(scopeLine.low), 'It asks, and says so', 'the shrimp is alone and on battery at 34 %. The answer is the owner\'s part; the cable is a second, later part', '1 · THE QUESTION', K_Q),
    cell(plugCard, 'After "Update"', 'the battery in the mark\'s place, as when it is too low to start: what to do, and why. 5 s, then the scene; it shows again whenever the screen wakes while it waits', '2 · PLUG ME IN', ['', '', '']),
    cell(card({ mark: gShrimp(0), word: '0 %', lines: [fromTo(), l2('Keep me plugged in')] }), 'On the cable, idle', 'it starts by itself: the Yes was given. Nothing is asked twice', '3 · IT STARTS', ['', '', '']),
  ])}
${rules(
    q('What it says when it cannot update now:', `"starts once plugged in" under the question, then "Plug me in · to update to ${TO}". It never refuses the Yes: with several shrimps the hub and the others go at once, and this one follows when it is next on the cable or above 50 %. It works meanwhile (the hub speaks the version before, ADR 0015).`),
  )}
${h2('When it shows, and what gets past it')}
${tl([
    ['Monday', [['the hub finds ' + TO, 5, 'g'], ['dark: the card wakes it', 9, 'o'], ['"Later"', 3], ['the scene, all day', 8, 'x']]],
    ['Tuesday', [['the scene', 6, 'x'], ['idle a minute: the card', 6, 'o'], ['"Update"', 3], ['counts · 2 min', 5], ['restarts', 3], ['the scene', 3, 'x']]],
  ])}
<table class="t" style="width:100%"><tr><th style="width:240px">While the card shows</th><th>What happens</th></tr>
<tr><td><b>hold left · hold right · tap a pill</b></td><td>Later · Update</td></tr>
<tr><td><b>a short press of left, middle or right; a flick</b></td><td>nothing: there is nothing to page to. The widgets are behind the answer</td></tr>
<tr><td><b>hold middle, or a flick down from the top edge</b></td><td>the control centre, as always; closing it shows the card again</td></tr>
<tr><td><b>a double press of middle</b></td><td>the shrimp listens: the card steps back and returns when the talk is over and the shrimp idle</td></tr>
<tr><td><b>an ask arrives, or news</b></td><td>the card steps back: what an agent needs comes first. It returns when the shrimp is idle again</td></tr>
<tr><td><b>nobody answers</b></td><td>the screen dims and sleeps on its timers, as on any screen. The card is there at the next wake, until it is answered</td></tr></table>
${rules(
    q('Idle', 'means: no ask is open, no talk is running, and nothing was pressed for a minute. The card may light a dark screen (the user\'s decision): it wakes the screen as an ask does, and the screen then dims and sleeps on its timers.'),
    q('A guest shrimp approves separately', '(ADR 0015): it is asked for itself, by the same card. Not drawn.'),
  )}`,
};

// ================================================================================================
// 2 · PROGRESS
// ================================================================================================
const pCard = (pct, o = {}) => card({ mark: gShrimp(litOf(pct)), word: o.word ?? `${pct} %`, lines: [fromTo(o.from, o.to), l2(o.line ?? 'Keep me plugged in', o.lineC)] });
// P1 · a bar where the splash has its dots.
const barAt = (p) => `<div style="width:120px;height:8px;border-radius:4px;background:${GREY};overflow:hidden;margin-top:10px"><div style="width:${Math.round(p * 100)}%;height:8px;border-radius:4px;background:${W}"></div></div>`;
const p1 = card({ mark: mShrimp(), word: '42 %', lines: [fromTo(), barAt(0.42)] });
// P3 · the value of a widget at 72 and the edge gauge of the catalog.
const edgeGauge = (p) => `<svg viewBox="0 0 240 240" width="240" height="240" style="position:absolute;left:0;top:0" fill="none"><rect x="3" y="3" width="234" height="234" rx="43" stroke="${GREY}" stroke-width="6"/><rect x="3" y="3" width="234" height="234" rx="43" stroke="${W}" stroke-width="6" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.round(p * 100)} 100"/></svg>`;
const p3 = dev(`<div class="full">${line(kicon('device', 22, W, K), OS)}<div class="v" style="font-size:72px;line-height:76px;margin-top:8px;white-space:nowrap">42<span style="font-size:36px;letter-spacing:0;margin-left:5px">%</span></div><div style="margin-top:6px">${fromTo(FROM, TO, DIM)}</div></div>${edgeGauge(0.42)}`);
const K_NONE = ['', '', ''];
const hubFirst = card({ mark: mShrimp(), word: 'Hub first', lines: [l1('then this shrimp'), l2(`${HUB} is updating`)] });
const hubStrip = strip({ s: 'calm', kind: 'device', name: `${HUB} is updating`, head: '' });
const progress = {
  file: 'R10Progress', title: 'Progress', over: 'ROUND 10 · THE UPDATE MOMENTS · 2 · PROGRESS', h1: 'The shrimp updates',
  sub: `After the Yes the surface turns black: the device gets on by itself. A full image is 5.4 MB and takes 92 to 120 s over the encrypted link (measured, ADR 0015), so this screen stands for about two minutes. It has to say how far, from which version to which, and what not to do. Three ways to show how far, then the recommended one from 0 % to the check, a press, a dropped link, and how one Yes runs through a hub and three shrimps.`,
  body: `${h2('Three ways to show how far · P2 recommended')}
${rows3([
    cell(p1, 'A number and a bar', 'the card with a bar where the splash has its dots. Plain and known. The bar takes the second line, so "keep me plugged in" has no place', 'P1 · THE BAR', K_NONE),
    cell(pCard(42), 'The shrimp fills', 'the shrimp is the gauge: its seven segments and the tail are eight parts, lit from the head; the rest waits in the orange at half. The number says it exactly', `P2 · THE SHRIMP FILLS${REC}`, K_NONE),
    cell(p3, 'A value and the edge', 'the form of a widget: the number at 72 and the catalog\'s edge gauge round the screen. The largest number of the three, and it reads as a timer someone set', 'P3 · THE EDGE GAUGE', K_NONE),
  ])}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>P1 · The bar</th><th>P2 · The shrimp fills (recommended)</th><th>P3 · The edge gauge</th></tr>
<tr><td><b>Across the desk</b></td><td>a bar of 120 × 8</td><td class="yes">the mark itself, 88 units: how much of the shrimp is lit</td><td class="yes">the number at 72, the whole border</td></tr>
<tr><td><b>Percentage, from → to, "plugged in"</b></td><td>two of the three</td><td class="yes">all three</td><td>two of the three</td></tr>
<tr><td><b>Belongs to</b></td><td>the title card</td><td class="yes">the title card: the question before it and "Restarting" after it stand on the same grid</td><td>the widgets: a cut on both sides</td></tr>
<tr><td><b>Redrawn</b></td><td>the word and the bar, once a percent</td><td class="yes">the word once a percent; the mark eight times in two minutes</td><td>the value and the border, once a percent</td></tr>
<tr><td><b>New</b></td><td>a bar on the card</td><td>the glyph drawn in two colours</td><td>nothing</td></tr></table>
${rules(
    q('Recommended: P2 · the shrimp fills.', `It keeps the one card, it is the only one with room for all three things the screen has to say, and it is the playful one without a single moving part: a segment lights about every fifteen seconds. Both colours exist: the orange, and the orange at half that the empty state's shrimp wears (round 7). The eye stays black throughout, so it is a shrimp from the first second.`),
    q('The number stays', 'because a gauge of eight steps is too coarse alone: for fifteen seconds nothing would change, and a still screen during an update reads as stuck. The word changes every second or so.'),
  )}
${h2('P2 from start to check')}
${rows3([
    cell(pCard(0), 'It starts', 'the manifest was checked before this screen appeared; nothing is lit yet. A shrimp, turned down', '0 %', K_NONE),
    cell(pCard(42), 'Three of eight', 'a part lights every 12.5 %: the head first, then along the back to the tail', '42 %', K_NONE),
    cell(pCard(87), 'Nearly there', 'six of eight; the last two are the thin end of the tail and the fan', '87 %', K_NONE),
    cell(pCard(100, { word: 'Checking' }), 'Every byte is checked', 'the shrimp is whole. The word says what it is doing: the image against its signed manifest, before it may start. A second or two', 'VERIFYING', K_NONE),
    cell(pCard(42, { line: 'Buttons pause for now', lineC: W }), 'A press', 'buttons and touch do nothing while it writes. So that it does not read as frozen, the second line answers once, in white, for 2 s, then says "Keep me plugged in" again', 'A PRESS, A TAP · 2 s', K_NONE),
    cell(pCard(42, { line: `Waiting for ${HUB}`, lineC: W }), 'The link drops', 'the number stands still and the line says why. When the hub is back the transfer goes on where it was. After ten minutes without it the transfer is given up: "Stopped · The hub went away"', 'THE LINK DROPS', K_NONE),
  ])}
${rules(
    q('What must not be done,', 'said as what to do: "Keep me plugged in", in the dim colour, in the device\'s own voice ("Plug me in", "Set me up over USB"). It is a request and no alarm: a power cut mid-way changes nothing, the update starts again (ADR 0015). On battery (above 50 %) the line is "Leave me on".'),
    q('Buttons do nothing here, and it reads so:', 'no pills, no buttons, nothing that looks pressable; a press gets the one line above. Not even the control centre opens and the shrimp does not listen: for two minutes it does one thing. Stopping an update is the hub\'s (the CLI, the phone app), never a button here.'),
    q('The screen stays on', 'for the whole update, dimmed after its two minutes as always. A dark screen in the middle of an update is the one that gets unplugged.'),
    q('From → to is two versions and an arrow,', 'at 17 in white, under the number. The arrow is a shape: the baked fonts have none. Going back to an older firmware (R10Hub) is the same card with the numbers the other way round.'),
  )}
${h2('One Yes, a hub and three shrimps')}
${tl([
    [HUB, [['serves', 3, 'g'], ['updates, restarts', 6, 'g'], [`serves, on ${TO}`, 21, 'g']]],
    [`${NAME} · asked here`, [['"Update"', 3, 'o'], ['"Hub first"', 3], ['its scene', 3, 'x'], ['0 % … 100 % · 2 min', 8], ['restarts · 1 min on trial', 6, 'w'], ['its scene', 7, 'x']]],
    ['desk', [['its scene, on ' + FROM, 23, 'x'], ['0 % … 100 % · 2 min', 7]]],
    ['bedside · 34 %', [['its scene, on ' + FROM + ' · updates when it is next on the cable', 30, 'x']]],
  ])}
${rows3([
    cell(hubFirst, 'After the Yes', `the hub goes first, so nothing counts yet. The card says so for 3 s, then the scene is back. With no hub to update it goes straight to "0 %"`, '1 · HUB FIRST · 3 s', K_NONE),
    cell(hubStrip, 'While the hub restarts', `the link is down, as on any restart of the hub. The strip at the bottom edge says "${HUB} is updating" where it would say "Reconnecting"`, '2 · THE HUB IS AWAY'),
    cell(pCard(0), 'Its turn', 'when the hub is back and the shrimp idle, the card counts. Nothing is asked again, here or on any other shrimp', '3 · THE SHRIMP\'S TURN', K_NONE),
  ])}
${rules(
    q('One after another:', `the shrimp that was asked goes first (you are looking at it), then the others in the hub's order. A shrimp counts only when it is idle and on power; one that is in a talk, holds an open ask, is off or is low keeps working on ${FROM} and goes when it can. A shrimp whose turn comes shows the card without a question: one Yes covered it.`),
    q('A shrimp that waits shows nothing.', 'Its scene is its scene. Where the rollout stands is the phone app\'s to show (R10Phone).'),
    q('If one goes back, the rollout stops:', `the shrimps that have not started stay on ${FROM} (R10After).`),
  )}`,
};

// ================================================================================================
// 3 + 4 · RESTARTING, THE FIRST MINUTE, "UPDATED", "WENT BACK"
// ================================================================================================
const splashCard = ({ line: ln, lineC = DIM, dots: n }) => card({ mark: mShrimp(), word: OS, lines: [ln ? tline(ln, lineC) : '', n ? tdots(n) : ''] });
const restarting = card({ mark: mShrimp(), word: 'Restarting', lines: [fromTo(), l2('Back in a moment')] });
const updatedW = { s: 'calm', kind: 'device', mark: 'check', name: `Updated to ${TO}`, head: '' };
const updatedStrip = strip(updatedW);
const updatedFull = dev(`<div style="position:absolute;left:0;right:0;top:52px;display:flex;flex-direction:column;align-items:center"><svg viewBox="0 0 48 48" width="64" height="64" style="display:block" role="img" aria-label="Success"><circle cx="24" cy="24" r="24" fill="${W}"/><path d="M14 25l7 7 13-15" fill="none" stroke="#000" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="v" style="font-size:36px;line-height:38px;margin-top:10px">Updated</div><div class="det" style="color:${DIM}">to ${TO}</div></div>`);
const updatedNote = dev(stack(P(CC.api, 119, 'top'), P({ s: 'calm2', kind: 'device', mark: 'check', name: OS, time: ['now'], head: `Now on ${TO}` }, 119, 'bottom')));
const back = (reason, o = {}) => card({ mark: mWarn(), word: o.word ?? 'Went back', lines: [l1(reason), l2(o.line ?? `Still on ${FROM}`)] });
const REASONS = [
  ['rolled-back', 'timeout', 'the new firmware started, but did not prove itself within two minutes: no welcome from its hub', 'Went back', `${TO} lost the hub`],
  ['rolled-back', 'reset', 'the new firmware restarted before it had proved itself: a crash, the watchdog, a power cut', 'Went back', `${TO} did not start`],
  ['refused', 'signature · approval', 'no key this shrimp trusts signed the image, or the hub\'s key has no Yes yet (R10Trust)', 'Stopped', 'No signature I trust'],
  ['refused', 'board · chip · layout', 'the image was built for another device', 'Stopped', 'Not for this shrimp'],
  ['refused', 'floor', 'the image is older than this shrimp may ever go back to', 'Stopped', 'Too old to install'],
  ['failed', 'header · manifest · hash · image', 'what arrived is not what was signed', 'Stopped', 'Damaged on the way'],
  ['failed', 'size · write', 'the image does not fit the slot, or the flash could not be written', 'Stopped', 'Could not write it'],
  ['failed', 'gap · idle', 'a piece went missing, or the hub stayed quiet for ten minutes', 'Stopped', 'The hub went away'],
];
REASONS.forEach((r) => fits(r[4], 17, 600, LINE_W));
const after = {
  file: 'R10After', title: 'Restarting, updated, went back', over: 'ROUND 10 · THE UPDATE MOMENTS · 3 AND 4 · AFTERWARDS', h1: 'It restarts, and says how it went',
  sub: `The image is written and checked. The shrimp restarts into it, and the new firmware has to prove itself: a frame drawn, a minute up, and a welcome from its own hub, all within two minutes, or the shrimp goes back by itself (ADR 0015). What the person sees of that, how "Updated to ${TO}" is said and goes away, and what the shrimp says when it went back.`,
  body: `${h2('Restarting, and the boot')}
${rows3([
    cell(restarting, 'Restarting', 'the last frame of the old firmware: the shrimp whole, the versions, one calm line. A second, then the panel goes dark for about one more', '1 · RESTARTING · 1 s', K_NONE),
    cell(splashCard({}), 'The new firmware\'s first frame', 'the splash of every boot. It is the same card on the same grid: the shrimp has not moved since the question', '2 · THE SPLASH'),
    cell(splashCard({ line: `Connected · ${TO}`, lineC: W, dots: 3 }), 'Connected, and what runs', `on the first boot of a new image the line carries the version: a fact, said where the eye already is. The welcome came about 6 s after the restart (measured)`, '3 · CONNECTED'),
  ])}
${h2('The first minute: nothing to see')}
${rows3([
    cell(rising(splashCard({ line: `Connected · ${TO}`, lineC: W, dots: 3 })), 'The scene arrives', 'as after any boot: its first pane grows over the card (960 ms)', '4 · THE SCENE'),
    cell(sApi, 'It is just your shrimp', 'buttons, touch and talking work. Behind the glass the new firmware is on trial until it has been up for a minute. Nothing on the screen says so', '5 · PROVING ITSELF · TO 60 s'),
    cell(updatedStrip, 'Updated', `the proof is in: a strip rises at the bottom edge, the device's icon with a check and "Updated to ${TO}". 6 s, then it sinks. No press is needed and none is taken`, '6 · UPDATED · 6 s'),
  ])}
${tl([
    ['The shrimp', [['restarts', 6], ['splash', 6], ['the scene · everything works', 38, 'x'], ['"Updated" · 6 s', 12, 'w'], ['the scene', 12, 'x']]],
    ['Behind the glass', [['', 6, 'x'], ['welcome at 6 s', 8, 'g'], ['up for a minute: healthy at 60 s', 36, 'g'], ['proven: the image is kept', 24, 'g']]],
  ])}
${rules(
    q('Does the person see the trial? No.', 'A minute of "checking myself" would be a minute of a device you cannot use, for a proof that almost always passes; and a line that says "on trial" asks you to worry about something you can do nothing about. The shrimp works from the moment it is connected. If the trial fails it restarts once more and says so (below).'),
    q('"Updated" is said after the proof, not before:', `the splash's "Connected · ${TO}" is a fact about what is running. "Updated to ${TO}" is the promise that it stays, so it waits for the minute.`),
  )}
${h2(`Three ways to say "Updated" · the strip recommended`)}
${rows3([
    cell(updatedStrip, 'A strip at the bottom edge', 'where the device already says "Reconnecting": its own line over the scene, which stays. Rises, 6 s, sinks', `U1 · THE STRIP${REC}`),
    cell(updatedFull, 'A card with a check', 'the form of "Paired", without confetti, for 3 s. It takes the whole screen a minute after you went back to work', 'U2 · A FULL SCREEN'),
    cell(updatedNote, 'A calm notice in the stack', 'a widget of the OS with a check, quiet from the start, which leaves after five minutes or by a flick. It changes your layout to say it', 'U3 · A NOTICE'),
  ])}
${rules(
    q('Recommended: U1 · the strip.', 'An update that worked is the least important news of the day: it gets the smallest thing the device has. It covers nothing you were reading, wants no answer and is gone in six seconds.'),
    q('How it goes away, and if nobody was there:', 'it sinks by itself. If the screen was dark when the minute was up, it shows once at the next wake, for the same 6 s. After that the version stands in the control centre (R10Control); nothing else remembers the update.'),
    q('No confetti:', 'confetti ends a flow you were in (pairing). This one mostly ends while you look elsewhere.'),
  )}
${h2('It went back: said once, calmly, with the reason')}
${rows3([
    cell(splashCard({ line: `Connected · ${FROM}`, lineC: W, dots: 3 }), 'The old firmware boots', `${TO} did not prove itself, and the shrimp restarted into the firmware it had. Its splash says what runs`, '1 · BACK ON THE OLD ONE'),
    cell(back(REASONS[0][4]), 'Went back', `the title card with the warning badge, as "Hub too old" and safe mode wear it: what happened, the reason in words, and where it stands now. No orange surface: nothing is asked of you`, '2 · WENT BACK', ['seen', 'seen', 'seen']),
    cell(sApi, 'Any press, or a tap', 'and it is the scene again. The card is never shown a second time. Until someone presses, it stays: it dims and sleeps with the screen and is there at the next wake', '3 · SEEN'),
  ])}
${rows3([
    cell(back(REASONS[1][4]), 'It did not start', 'a crash, a hang or a power cut before the proof: the bootloader took the old firmware by itself', 'THE REASON: RESET', ['seen', 'seen', 'seen']),
    cell(back(REASONS[5][4], { word: 'Stopped' }), 'Stopped before the restart', 'the image did not pass its check. Nothing was switched, so the word is "Stopped": the shrimp never left its firmware', 'THE REASON: THE CHECK', ['seen', 'seen', 'seen']),
    cell(back(REASONS[2][4], { word: 'Stopped' }), 'Refused', 'refused before a byte was written. With a hub that checks first this is rare; it is drawn so that it has words', 'THE REASON: REFUSED', ['seen', 'seen', 'seen']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:92px">Reported</th><th style="width:170px">Its reason</th><th>Means</th><th style="width:92px">The word</th><th style="width:170px">The line</th></tr>
${REASONS.map(([what, code, means, word, ln]) => `<tr><td>${what}</td><td><code>${code}</code></td><td>${means}</td><td><b>${word}</b></td><td><b>${ln}</b></td></tr>`).join('')}</table>
${rules(
    q('Calm:', 'black, the orange shrimp with the warning badge, three short lines. Nothing broke: the shrimp did what it is built to do, and it works. "Went back" is the ADR\'s own wording: "the shrimp goes back to the firmware it had, and says so".'),
    q('Said once:', `the card needs one press from anyone, then it is over on this shrimp. The hub stops the rollout, so the other shrimps are not touched, and it does not offer ${TO} again by itself; the next release asks as usual. What failed where, and the way to try again, is the phone app's and the CLI's (R10Phone).`),
    q('The second line is the state,', `"Still on ${FROM}": the sentence you need if you read nothing else. The reason is one line of 17 in white, never a code.`),
    q('The reasons are the protocol\'s own', '(<code>UPDATE_REASONS</code>), grouped into eight lines. A card shows only when the update has ended for now. What the hub sorts out by itself never reaches the screen: <code>busy</code>, <code>pending</code>, <code>same</code>, <code>battery</code> (it waits, R10Question), <code>cancelled</code>, <code>slot</code>, <code>replaces</code>, <code>downgrade</code>, <code>sideways</code>.'),
  )}`,
};

// ================================================================================================
// 5 · THE HUB IS OLDER THAN THIS SHRIMP
// ================================================================================================
const oldToday = card({ mark: mWarn(), word: OS, lines: [l1('Hub too old'), l2('Update your hub')] });
const older = (o = {}) => card({ mark: mWarn(), word: 'Older hub', lines: [l1('Update your hub'), l2(o.line ?? `hub ${FROM} · shrimp ${TO}`)], pills: o.noBack ? '' : pill('r', 'Go back', 'calm', o.mode ?? 'line') });
// H2 · two columns: the hub and this shrimp, a button under each.
const colOf = (icon, name, ver) => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:3px">${icon}<div class="nm" style="margin-top:3px">${fits(name, 15, 600, 85)}</div><div class="v" style="font-size:28px;line-height:29px;white-space:nowrap">${fits(ver, 28, 700, 85, -0.03)}</div></div>`;
const olderCols = dev(`<div class="full"><div class="v" style="font-size:22px;line-height:23px;white-space:nowrap">${fits('Your hub is older', 22, 700, 180, -0.03)}</div><div style="height:12px"></div><div style="display:flex;gap:10px">${colOf(iconB('home', 22, 'calm', 'warn'), HUB, FROM)}${colOf(kicon('device', 22, W, K), NAME, TO)}</div><div style="height:12px"></div>${choice('calm', ['Update', 'Go back'], { h: 40, fill: -1 })}</div>`);
const backAsk = (answered) => osAsk({ head: `Downgrade to ${FROM}?`, opts: [[36, 2], [28, 3]], labels: ['Cancel', 'Go back'], answered, grow: [4, 5], check: true });
const hubOlder = {
  file: 'R10Hub', title: 'The hub is older than this shrimp', over: 'ROUND 10 · THE UPDATE MOMENTS · 5 · THE HUB IS OLDER', h1: 'Your hub is older than this shrimp',
  sub: `A shrimp can end up newer than its hub: the hub was moved back, restored or reinstalled, or the shrimp was updated elsewhere. One protocol version apart just works. Further apart, the hub refuses normal use and keeps only the update messages (the lifeline), and the shrimp says so on its whole screen, with two ways out: update the hub, which is the normal one, or put this shrimp back on the hub's firmware, which needs an explicit Yes and never goes below the floor (ADR 0015). Today's card says "Hub too old · Update your hub" and offers nothing.`,
  body: `${h2('Two ways to draw it · H1 recommended')}
${rows3([
    cell(oldToday, 'Today', 'the splash\'s card with the warning badge. It names the problem and one way out, no versions, and nothing can be done on the device', 'TODAY · AS BUILT'),
    cell(older(), 'Today\'s card, grown', 'the word is the problem, the first line the normal way out, the second line the two versions. The other way out is one pill under the right button', `H1 · THE CARD${REC}`, ['', '', 'Go back']),
    cell(olderCols, 'Two columns', 'the hub and this shrimp side by side, each with its version, and under each the button that changes that one. Both outlined: neither is "the Yes"', 'H2 · TWO COLUMNS', ['hold: how to', '', 'hold: back']),
  ])}
<table class="t" style="width:100%"><tr><th style="width:150px"></th><th>H1 · The card (recommended)</th><th>H2 · Two columns</th></tr>
<tr><td><b>Reads as</b></td><td class="yes">the device about itself, with a warning: the card you already see when the hub is too old</td><td>a comparison: two things, two numbers</td></tr>
<tr><td><b>The versions</b></td><td>one dim line of 14</td><td class="yes">two numbers of 28</td></tr>
<tr><td><b>"Update the hub"</b></td><td class="yes">said on the screen, as the first line</td><td>a button that can only explain: the shrimp cannot update a hub that refuses it</td></tr>
<tr><td><b>Going back</b></td><td>a pill, off to one side: there, and not pushed</td><td>one of two equal buttons</td></tr>
<tr><td><b>Stands for days</b></td><td class="yes">black, calm, the shrimp the only orange</td><td>black, with two buttons that wait</td></tr>
<tr><td><b>To build</b></td><td class="yes">two strings and one pill on today's card</td><td>a new layout of two columns</td></tr></table>
${rules(
    q('Recommended: H1 · the card.', `Updating the hub is the answer nearly every time, and it happens elsewhere, so the screen says it in words and puts no button behind it. Going back is the exception, so it is small and one press away. The two versions are detail: "hub ${FROM} · shrimp ${TO}" is enough to check that the screen is right.`),
    q('H2', 'is the one to take if the two numbers should be the picture. Its left button has nothing to do but show a sentence, and two equal buttons make going back look as good a way as updating.'),
    q('Black, not orange:', 'this screen can stand for days, until someone updates the hub. Orange is for a question; the question comes after the pill.'),
  )}
${h2('Going back: one press, then an explicit Yes')}
${rows3([
    cell(older(), 'The standing card', 'a short press of right, or a tap on the pill, asks. It only opens the question, so it needs no hold', '1 · OLDER HUB', ['', '', 'Go back']),
    cell(backAsk(), 'The question', `an ask in place, as "Forget ${HUB}?": you went looking for it. Only the whole hold of right is the Yes; a tap may say Cancel, never Go back. "Cancel", a short middle, or 20 s without a press: the card again`, '2 · THE EXPLICIT YES', ['hold: Cancel', 'Cancel', 'hold: Go back']),
    cell(backAsk(1), 'Got it', 'for a second, as after every answer', '3 · GOT IT · 1 s', K_NONE),
    cell(pCard(42, { from: TO, to: FROM }), 'The same progress', `the hub sends its own firmware over the lifeline. The numbers run the other way: ${TO} → ${FROM}`, '4 · IT GOES BACK', K_NONE),
    cell(splashCard({ line: `Connected · ${FROM}`, lineC: W, dots: 3 }), 'Restarted, connected', 'now the hub can use it, and the scene arrives', '5 · CONNECTED'),
    cell(strip({ s: 'calm', kind: 'device', mark: 'check', name: `Back on ${FROM}`, head: '' }), 'Said as an update is', 'a minute later the strip says where it stands, for 6 s', '6 · BACK ON THE OLD ONE'),
  ])}
${h2('When going back is not possible, and when the hub is updated')}
${rows3([
    cell(older({ noBack: true, line: `no way back to ${FROM}` }), 'Below the floor', `a release can forbid everything before it (a known hole). Then there is no pill, and the second line says why. The one way out is the hub`, 'NEVER BELOW THE FLOOR', K_NONE),
    cell(splashCard({ line: `Connecting to ${HUB}`, dots: 2 }), 'The hub was updated', 'it restarts, the shrimp connects as after any restart of the hub, and the card is gone without a word', 'THE NORMAL WAY OUT'),
    cell(CC2.tiles('hub'), 'What still works', 'a hold of middle on the card opens the control centre: brightness, sleep, power off, "This shrimp". No widgets and no talking, the hub refuses those: a double press does nothing', 'MEANWHILE', ['ring back', 'opens it', 'ring on']),
  ])}
${rules(
    q('The words:', `"Older hub", "Update your hub", "hub ${FROM} · shrimp ${TO}". The sentence of the ADR, "Your hub is older (${FROM}) than this shrimp (${TO})", is 44 characters; the card says the same in three lines that fit.`),
    q('How to update the hub is not on this screen:', 'it depends on how the hub is installed, and it is the hub\'s and the phone app\'s to say (R10Phone: the app shows "Update your hub" as its first pane). A command would be wrong for half the people.'),
    q('Why two steps:', 'going back puts older firmware on the device. The pill only asks; the Yes is the whole hold of the button that says "Go back" (a tap never says Yes), on an orange screen that says to which version.'),
  )}`,
};

// ================================================================================================
// 6 · TRUSTING THE HUB'S FIRMWARE KEY
// ================================================================================================
const trust = (state, hub = HUB) => card({ s: 'need', mark: mShrimp(K, O), word: 'Trust?', lines: [l1(hub, K), l2('to install firmware here', K)], pills: pills('No', 'Yes', 'need', state) });
const trustAsk = osAsk({ head: `Trust firmware from ${HUB}?`, opts: [[28, 3], [22, 3]], labels: ['No', 'Yes'] });
const newKey = (state) => card({ s: 'need', mark: mWarn('need'), word: 'New key', lines: [l1(HUB, K), l2('changed its firmware key', K)], pills: pills('No', 'Trust', 'need', state) });
// The pairing screens of round 7 (P2), rebuilt from the same pieces.
const pairLine = (right) => line(kicon('device', 22, W, K), 'Pair', tm(right));
const p2 = dev(stack(
  `<div class="pane" style="background:${W};height:148px;align-items:center;padding:0">${QR.svg(R7.qr, 3)}</div>`,
  `<div class="pane" style="background:#000;color:${W};height:90px;padding-bottom:6px">${pairLine(HUB)}<div class="v" style="font-size:40px;line-height:42px;margin-top:2px;white-space:nowrap">481 516</div></div>`));
const think = `<div style="display:flex;gap:9px;margin-top:14px">${[0, 1, 2].map((i) => `<div style="width:10px;height:10px;border-radius:5px;background:${i === 1 ? W : OFF}"></div>`).join('')}</div>`;
const checking = dev(`<div class="full">${pairLine(HUB)}<div style="height:10px"></div>${headHtml(fitHead('Checking the code', [[36, 2]], 180))}${think}</div>`);
const CONF = [[44, 38, 10, W, 20], [182, 32, 12, O, -15], [200, 96, 8, W, 40], [28, 112, 9, O, 30], [114, 20, 7, DIM, 10], [204, 158, 7, O, 25], [38, 172, 6, DIM, -20]];
const paired = dev(`${CONF.map(([x, y, s, c, r]) => at(`left:${x}px;top:${y}px;width:${s}px;height:${s}px;background:${c};transform:rotate(${r}deg)`, '')).join('')}<div style="position:absolute;left:0;right:0;top:52px;display:flex;flex-direction:column;align-items:center"><svg viewBox="0 0 48 48" width="64" height="64" style="display:block" role="img" aria-label="Success"><circle cx="24" cy="24" r="24" fill="${W}"/><path d="M14 25l7 7 13-15" fill="none" stroke="#000" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg><div class="v" style="font-size:36px;line-height:38px;margin-top:10px">Paired</div><div class="det" style="color:${DIM}">with ${HUB}</div></div>`);
const readyToPair = card({ s: 'need', mark: mShrimp(K, O), word: OS, lines: [l1('Ready to pair', K), tline('openshrimp device pair', K, 600, 14)] });
const K_T = ['hold: No', '', 'hold: Yes'];
const trusting = {
  file: 'R10Trust', title: 'Trusting the hub\'s firmware', over: 'ROUND 10 · THE UPDATE MOMENTS · 6 · TRUST', h1: 'Trust firmware from this hub?',
  sub: `A shrimp installs firmware from exactly two signers: the project's release keys, and its own hub's firmware key (ADR 0015). The hub's key is trusted with a Yes on the shrimp's own screen: at pairing, once for a shrimp that was paired before this existed, and again if the hub's key ever changes. Three moments, one card. It follows the pick on R10Question: drawn here as the title card, with the ask it would be instead.`,
  body: `${h2('In the pairing moment: before the celebration')}
${rows3([
    cell(readyToPair, 'Ready to pair', 'round 7, unchanged: your turn, full orange', '1 · YOUR TURN'),
    cell(p2, 'The code', 'the phone scans it, or the digits are typed on the hub\'s side', '2 · THE CODE'),
    cell(checking, 'Checking', 'the shrimp and the hub prove the code to each other. Inside that proven channel the hub sends its firmware key', '3 · CHECKING'),
    cell(trust(), 'Your turn once more', `orange again, the black shrimp: one word, the hub's name, and what the Yes allows. It is the only Yes of the pairing that is given on the shrimp`, '4 · TRUST?', K_T),
    cell(trust('yes'), 'Got it', 'the pill is filled and wears a check, for a second. The key is kept with the hub\'s binding, and goes when the hub is forgotten', '5 · YES · 1 s', K_NONE),
    cell(paired, 'Paired', 'then the celebration and "Here I am.", as round 7 drew them. Confetti ends a flow, so the question comes before it', '6 · THE CELEBRATION'),
  ])}
${rules(
    q('Where it sits:', 'after "Checking the code", before "Paired". The pairing itself is done by then; the question decides one more thing, and the celebration closes both. The colours tell the turns: orange (pair me), black and white (the code), orange (trust?), black (done).'),
    q('A No still pairs.', `"Paired" follows all the same. The shrimp then takes releases, which are signed by the project, and refuses everything the hub signs itself: your own builds, and firmware from others that you approved in the hub. The hub says that in words where you tried ("${NAME} does not trust firmware from this hub"); the shrimp says nothing more.`),
    q('Nobody answers:', 'the card waits, dims and sleeps with the screen, and is there at the next wake. The pairing does not time out over it.'),
  )}
${h2('The card, and the ask it would be instead')}
${rows3([
    cell(trust(), 'The title card', `"Trust?" at 36, then who, then for what. The hub's name has a line to itself at 17, so a long one fits ("Home hub", "Living room hub") and is cut only beyond 19 characters`, `THE TITLE CARD${REC}`, K_T),
    cell(trustAsk, 'The OS\'s ask', `the ADR's sentence as a question at 28, two buttons. It is what you get if A is picked on R10Question. A long hub name pushes the question to three lines`, 'THE ASK', K_T),
    cell(trust('no'), 'No', 'the same second of "got it", on the other pill', 'NO · 1 s', K_NONE),
  ])}
${rules(
    q('The words:', `the ADR's question is "Trust firmware from ${HUB}?". The card says the same in the order the eye takes it: "Trust? · ${HUB} · to install firmware here". The answers are No and Yes, the left and the right button.`),
    q('What "firmware" means is not explained on the shrimp:', 'three lines are what a card has. The phone app and the command that started the pairing say the sentence: "Say Yes on your shrimp, so that this hub may install firmware on it."'),
  )}
${h2('On its own, and when the key changed')}
${rows3([
    cell(trust(), 'A shrimp that was paired before', 'the same card, once, when the shrimp is idle: it arrives and steps back by the rules of the update question (R10Question). The link it comes over is already the pinned, encrypted one', 'ALREADY PAIRED · ONCE', K_T),
    cell(newKey(), 'The hub has a new firmware key', 'the warning badge and another word, so it cannot be taken for the first question. Right after you moved or reset your hub, this is expected. Out of nowhere: No', 'THE KEY CHANGED', ['hold: No', '', 'hold: Trust']),
    cell(newKey('yes'), 'Trusted again', 'the new key replaces the old one. A No keeps nothing: the old key is gone on the hub, so the hub\'s own builds are refused until someone says Yes', 'TRUST · 1 s', K_NONE),
  ])}
${rules(
    q('A surprise must look like one:', 'the first question has no badge and asks "Trust?". A changed key wears the warning badge, says "New key" and names what changed. The right pill says "Trust", not "Yes": you say what you do.'),
    q('What a changed key does not stop:', 'releases keep installing, they are signed by the project. If you suspect someone else has your hub\'s key, a No here is not enough: forget the hub and pair again.'),
    q('Asked again later:', 'a No is not final. The hub can ask again when its owner wants (a command, the phone app); the same card comes back, never by itself.'),
  )}`,
};

// ================================================================================================
// 7 · THE CONTROL CENTRE: THE VERSION, AND "CHECK FOR UPDATES"
// ================================================================================================
const prow = (k, v, c = W) => `<div style="display:flex;justify-content:space-between;align-items:center;height:20px"><div style="display:flex;align-items:center;gap:6px;font-size:15px;font-weight:500;color:${DIM};white-space:nowrap">${k}</div><div style="font-size:15px;font-weight:600;white-space:nowrap;color:${c}">${v}</div></div>`;
const kv = (k, v, c) => { fits(`${k}   ${v}`, 15, 600, 180); return prow(k, v, c); };
const pageOf = ({ icon, by, right = '', head, rows, labels, opt = {}, extra = '' }) => dev(`<div class="full">${line(icon, by, right)}<div class="v" style="font-size:36px;line-height:38px;margin-top:4px;white-space:nowrap">${fits(head, 36, 700, 180, -0.03)}</div><div style="height:4px"></div>${rows.join('')}${extra}<div style="height:8px"></div>${choice('calm', labels, { h: 40, fill: -1, ...opt })}</div>`);
const KEYROW = kv('Key', DEVICE.key);
const thisShrimp = (ver = TO, key = PRODUCT, cue = true) => pageOf({ icon: kicon('agent', 22, W, K), by: 'This shrimp', head: NAME, rows: [kv('Hub', HUB), KEYROW, prow(`${cue ? keyDots('m') : ''}${key}`, fits(ver, 15, 600, 180 - 36 - measure(key, 15, 500) - 8))], labels: ['Back', 'Forget'] });
const software = ({ ver = TO, rows, labels = ['Back', 'Check'], opt, right = '' }) => pageOf({ icon: kicon('device', 22, W, K), by: PRODUCT, right, head: ver, rows, labels, opt });
const swRows = (checked, c) => [kv('Firmware', HASH), kv('Hub', TO), kv('Checked', checked, c)];
const dotsInline = `<span style="display:inline-flex;gap:4px;align-items:center">${[0, 1, 2].map((i) => `<i style="display:block;width:6px;height:6px;border-radius:3px;background:${i === 1 ? W : OFF}"></i>`).join('')}</span>`;
const swIdle = software({ rows: swRows('today 09:12') });
const swChecking = software({ rows: [kv('Firmware', HASH), kv('Hub', TO), prow('Checking', dotsInline)], opt: { dim: 1 } });
const swFresh = software({ rows: swRows('just now') });
const swReady = software({ ver: FROM, rows: [kv('Firmware', '9e41b07'), kv('Hub', FROM), kv('Ready', TO)], labels: ['Back', 'Update'], opt: { fill: 1 } });
const swNoHub = software({ rows: [kv('Firmware', HASH), kv('Hub', 'not connected', DIM), kv('Checked', 'yesterday')], opt: { dim: 1 } });
// U1 · three actions on one page: the name in the byline makes room for a hint.
const u1 = dev(`<div class="full">${line(kicon('agent', 22, W, K), 'This shrimp')}<div class="v" style="font-size:28px;line-height:29px;margin-top:3px;white-space:nowrap">${NAME}</div><div style="height:3px"></div>${kv('Hub', HUB)}${KEYROW}${kv('Version', `${TO} · ${HASH}`)}<div style="height:5px"></div>${hint('m', 'Check for updates')}<div style="height:7px"></div>${choice('calm', ['Back', 'Forget'], { h: 40, fill: -1 })}</div>`);
const control = {
  file: 'R10Control', title: 'The control centre: version and check', over: 'ROUND 10 · THE UPDATE MOMENTS · 7 · THE CONTROL CENTRE', h1: 'Which version, and "Check for updates"',
  sub: `Hub, firmware and phone app share one version number, shown as "${PRODUCT} ${TO} · firmware ${HASH}": the number, and a short hash of the image that runs (ADR 0015). The control-centre round decided that updates are "one level down or on the phone, not here", so there is no seventh tile. "This shrimp", behind the hub tile, already names the version. What is new is where the hash stands, and where "Check for updates now" is pressed.`,
  body: `${h2('Where it is: one page behind "This shrimp" · recommended')}
${rows3([
    cell(CC2.tiles('hub'), 'The tiles, unchanged', 'six tiles. The hub tile opens "This shrimp", as since round 7', '1 · THE HUB TILE', ['ring back', 'opens it', 'ring on']),
    cell(thisShrimp(), 'This shrimp', `the third row reads "${PRODUCT} ${TO}" where it said "ShrimpOS 0.1.0". The three dots before it are the top edge's buttons with the middle one lit: that button opens this row`, '2 · THIS SHRIMP', ['hold: Back', 'the version', 'hold: Forget']),
    cell(swIdle, 'The version\'s own page', `the number as the headline, then the image's hash, the hub's version and when the hub last looked. Two buttons, as on "This shrimp": Back, and Check`, `3 · ${PRODUCT.toUpperCase()}${REC}`, ['hold: Back', 'Back', 'hold: Check']),
  ])}
${h2('"Check for updates now"')}
${rows3([
    cell(swChecking, 'Checking', 'the hub asks for the newest release and verifies its manifest before it downloads anything. The button is dim while it runs; the row says what is happening', '1 · CHECK · A FEW SECONDS', K_NONE),
    cell(swFresh, 'Nothing new', '"Checked just now" is the whole answer. No "You are up to date!", no check mark, no second screen', '2A · UP TO DATE', ['hold: Back', 'Back', 'hold: Check']),
    cell(qCard(scopeLine.two, undefined, NEXT), 'Something new', 'the update question itself, at once: you asked. Its answers are its own, "Later" brings you back to the scene', '2B · THE QUESTION', K_Q),
    cell(swReady, 'After a "Later"', `the update that waits has a row, and the right button reads "Update". It opens the question; the Yes is given there, where the card says what it covers`, 'AN UPDATE WAITS', ['hold: Back', 'Back', 'hold: Update']),
    cell(swNoHub, 'No hub', 'the version and the hash are the shrimp\'s own and always show. Checking is the hub\'s: without it the button is dim', 'THE HUB IS AWAY', ['hold: Back', 'Back', '']),
    cell(thisShrimp(`${TO} ready`, 'New'), 'One level up', `while an update waits, the row on "This shrimp" says so: "New · ${TO} ready". Nothing on the tiles and nothing on the scene does: after "Later" the shrimp is quiet until tomorrow`, 'AN UPDATE WAITS · THIS SHRIMP', ['hold: Back', 'the version', 'hold: Forget']),
  ])}
${rules(
    q('How it is shown:', `the number where a person looks for it ("${PRODUCT} ${TO}" on "This shrimp", "${TO}" at 36 on its own page), the hash one press further ("Firmware ${HASH}"), for the day two builds of one version have to be told apart. An image flashed by cable has no number: the headline is then the hash, and the row "Firmware" says "by cable".`),
    q('The middle button on "This shrimp"', 'was a second "Back" (the left button and a tap already go back). It now opens the version\'s page; a tap on the row does too. From there a short middle is Back, as on every page of the control centre.'),
    q('Why a page and not just a button:', '"Check" needs somewhere to say "Checking" and "Checked just now", and a waiting update needs somewhere to be found between two daily questions.'),
  )}
${h2('The other way: three actions on "This shrimp"')}
${rows3([
    cell(u1, 'One page for all of it', `the hash joins the version row and "Check for updates" becomes the middle button's action, as a hint. To make room the name steps down from 36 to 28`, 'U1 · ON THIS SHRIMP', ['hold: Back', 'Check', 'hold: Forget']),
    cell(thisShrimp(), 'Against the recommended page', 'the same information without the hash, and one cue instead of a sentence', 'U2 · THIS SHRIMP', ['hold: Back', 'the version', 'hold: Forget']),
    cell(swIdle, 'and its second level', 'where the check has room for its states', `U2 · ITS PAGE${REC}`, ['hold: Back', 'Back', 'hold: Check']),
  ])}
${rules(
    q('U1', 'is one press shorter and fills the page to the last unit: seven things on a screen that asks for one hero. It has no room to say "Checking" or "Checked just now" except by swapping the hint\'s words, and none at all for an update that waits.'),
    q('Not a tile:', 'the control-centre round kept updates off the tiles, and nothing here argues against it: the hub checks every day by itself, so "check now" is for the rare impatient moment.'),
  )}`,
};

// ================================================================================================
// 8 · THE PHONE APP (round 6's language, restated: PR #112 is not on main)
// ================================================================================================
// A screen: a byline as on a widget (kind icon, whose page, a count or a state), one headline,
// full-width panes in the two calm tones, the orange pane that needs you, and the bottom strip
// (back on the left, the screen's action on the right). Light surfaces; dark follows the phone.
const PW = W, PW2 = '#E9E3DA', PDIM = '#5A5652', OFFO = '#C9502C';
KIND.settings = (c, k) => `<rect x="2.4" y="4.2" width="19.2" height="5.6" rx="2.8" fill="${c}"/><rect x="2.4" y="14.2" width="19.2" height="5.6" rx="2.8" fill="${c}"/><circle cx="15.6" cy="7" r="4.6" fill="${c}"/><circle cx="8.4" cy="17" r="4.6" fill="${c}"/><circle cx="15.6" cy="7" r="1.9" fill="${k}"/><circle cx="8.4" cy="17" r="1.9" fill="${k}"/>`;
const LINEI = { back: '<path d="M15 5l-7 7 7 7"/>', chev: '<path d="M9 5l7 7-7 7"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>', check: '<path d="M4.5 12.5l5 5 10-11"/>' };
const ic = (name, size, color, sw = 2.6) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block">${LINEI[name]}</svg>`;
const statusBar = (c) => `<div style="position:absolute;top:0;left:0;right:0;height:54px;z-index:60;font-family:Inter,sans-serif"><div style="position:absolute;left:0;width:132px;top:18px;text-align:center;font-size:17px;line-height:22px;font-weight:600;color:${c};letter-spacing:-0.02em">9:41</div><div style="position:absolute;left:132px;top:11px;width:126px;height:37px;border-radius:19px;background:#000"></div><div style="position:absolute;right:0;width:132px;top:23px;display:flex;justify-content:center;align-items:center;gap:6px"><svg width="18" height="12" viewBox="0 0 18 12" fill="${c}"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg><svg width="27" height="13" viewBox="0 0 27 13" fill="none"><rect x=".5" y=".5" width="23" height="12" rx="3.8" stroke="${c}" opacity=".4"/><rect x="2" y="2" width="20" height="9" rx="2.5" fill="${c}"/><rect x="25" y="4.3" width="1.5" height="4.4" rx=".75" fill="${c}" opacity=".5"/></svg></div></div>`;
const homeBar = (c) => `<div style="position:absolute;bottom:8px;left:126px;width:138px;height:5px;border-radius:3px;background:${c};z-index:60"></div>`;
const PVARS = `--bg:${PW};--bg2:${PW2};--fg:#000;--dim:${PDIM};--off:#B4AEA6;--inv:#000;--oninv:${PW}`;
const PNEED = `--bg:${O};--bg2:${OFFO};--fg:#000;--dim:#000;--off:${OFFO};--inv:#000;--oninv:${O}`;
const phone = ({ kind, name, right = '', head, body, back: hasBack = true, keys: k, action, need = false, strip: hasStrip = true }) => {
  const p = need ? O : PW;
  const right2 = k ?? (action ? `<div class="p-key fill">${action}</div>` : '');
  return `<div class="ph" style="background:${p}"><div class="p-s" style="${need ? PNEED : PVARS}">${statusBar('#000')}
<div class="p-top"><div class="p-by">${kicon(kind, 24, '#000', p)}<b>${name}</b><span>${right}</span></div><div class="p-h">${head}</div></div>
<div class="p-body">${body}</div>
${hasStrip ? `<div class="p-strip">${hasBack ? `<div class="p-key">${ic('back', 24, '#000')}</div>` : ''}<div class="p-sp"></div>${right2}</div>` : ''}</div>${homeBar('#000')}</div>`;
};
const pane = (cls, h, inner, extra = '') => `<div class="p-pane ${cls}" style="height:${h}px;${extra}">${inner}</div>`;
const pcol = (inner, extra = '') => `<div style="flex:1;min-width:0;${extra}">${inner}</div>`;
const seg = (a, b, first) => `<div class="p-seg"><span class="${first ? 'on' : ''}">${a}</span><span class="${first ? '' : 'on'}">${b}</span></div>`;
const thumb = (px, frame) => `<div style="width:${px}px;height:${px}px;flex:none;display:flex;align-items:center;justify-content:center"><div style="zoom:${(px / 268).toFixed(4)}">${frame}</div></div>`;
const PHUB = 'Home hub';
const sec = (cls, kind, bg, name, detail) => pane(cls, 86, `${kicon(kind, 34, '#000', bg)}${pcol(`<div class="p-n">${name}</div><div class="p-d">${detail}</div>`)}${ic('chev', 24, PDIM)}`);
const shrimpPane = (frame, name, where, showing, cls = 'alt') => pane(cls, 164, `${thumb(116, frame)}${pcol(`<div class="p-n" style="font-size:30px;line-height:34px">${name}</div><div class="p-d" style="margin-top:2px">${where}</div><div class="p-t" style="font-size:17px;line-height:22px;margin-top:8px">${showing}</div>`)}`);
const phQCard = card({ s: 'need', mark: mShrimp(K, O), word: 'Update?', lines: [l1(`${PRODUCT} ${TO}`, K), l2('hub + 2 shrimps', K)], pills: pills('Later', 'Update', 'need') });
const phHome = phone({
  kind: 'home', name: PHUB, right: 'Connected', head: 'Needs you', strip: false,
  body: `<div class="p-pane p-need" style="height:150px">${pcol(`<div style="display:flex;align-items:center;gap:8px;height:22px">${kicon('device', 22, K, O)}<div style="font-size:15px;line-height:20px;font-weight:600;flex:1">${PRODUCT}</div></div><div class="p-n" style="margin-top:8px;font-size:28px;line-height:32px">Update to ${TO}?</div><div class="p-d" style="margin-top:6px">Hub + 2 shrimps · also on Desk</div>`)}<div class="p-disc fill" style="width:48px;height:48px;border-radius:24px">${ic('arrow', 24, O)}</div></div>
${shrimpPane(phQCard, 'Desk', `On your desk · ${FROM}`, 'Asks: Update?')}${sec('', 'app', PW, 'Apps', '1 on · 1 paused')}${sec('alt', 'settings', PW2, 'Settings', `${FROM} · update ready`)}`,
});
const prowP = (lab, text, sub) => `<div style="display:flex;gap:14px;align-items:baseline;min-height:30px"><div class="p-lab" style="width:76px;flex:none">${lab}</div><div style="flex:1"><div class="p-t" style="font-size:17px;line-height:22px">${text}</div>${sub ? `<div class="p-d" style="font-size:15px;line-height:20px">${sub}</div>` : ''}</div></div>`;
const phAsk = phone({
  need: true, kind: 'device', name: PRODUCT, right: 'now', head: `Update<br>to ${TO}?`,
  body: `<div style="${PVARS};background:var(--bg);color:var(--fg);padding:20px 28px 20px;flex:none;display:flex;flex-direction:column;gap:8px">${prowP('HOME HUB', `${FROM} → ${TO}`, 'goes first')}${prowP('DESK', `${FROM} → ${TO}`, 'on power · about 2 minutes')}${prowP('BEDSIDE', `${FROM} → ${TO}`, 'at 34 %: when it is on the cable')}<div style="height:2px"></div>${prowP('NEW', 'Widgets by voice, faster wake', 'Release notes')}</div>
<div style="display:flex;align-items:center;gap:16px;padding:20px 28px 0">${thumb(84, phQCard)}<div class="p-d" style="flex:1">Desk asks the same. Whichever answers first counts.</div></div>`,
  keys: '<div class="p-key line">Later</div><div class="p-key fill">Update</div>',
});
const pbar = (p) => `<div style="height:8px;border-radius:4px;background:#B4AEA6;overflow:hidden;margin-top:9px"><div style="width:${Math.round(p * 100)}%;height:8px;border-radius:4px;background:#000"></div></div>`;
const phCount = card({ mark: gShrimp(3), word: '42 %', lines: [fromTo(), l2('Keep me plugged in')] });
const phUpdating = phone({
  kind: 'home', name: PHUB, right: 'Connected', head: 'Updating', strip: false,
  body: `${pane('alt', 92, `${kicon('home', 34, '#000', PW2)}${pcol(`<div class="p-n">${PHUB}</div><div class="p-d">${TO} · done</div>`)}${ic('check', 26, '#000', 3)}`)}
${pane('', 164, `${thumb(116, phCount)}${pcol(`<div class="p-n" style="font-size:30px;line-height:34px">Desk</div><div class="p-d" style="margin-top:2px">${FROM} → ${TO} · 42 %</div>${pbar(0.42)}<div class="p-d" style="margin-top:9px">Keep it plugged in</div>`)}`)}
${pane('alt', 110, `${thumb(72, sPasta)}${pcol(`<div class="p-n">Bedside</div><div class="p-d">Still on ${FROM}, at 34 %. It updates when it is on the cable.</div>`)}`)}`,
});
const phDone = phone({
  kind: 'home', name: PHUB, right: 'Connected', head: 'All calm', strip: false,
  body: `${pane('', 64, `${ic('check', 22, '#000', 3)}${pcol(`<div class="p-t" style="font-size:17px;line-height:22px">Updated to ${TO}</div>`)}<div class="p-d" style="font-size:15px">1 waits</div>`, 'border-top:2px solid #000;border-bottom:2px solid #000')}
${shrimpPane(sPasta, 'Desk', `On your desk · ${TO}`, 'Pasta timer, 12:40 left')}${sec('', 'app', PW, 'Apps', '1 on · 1 paused')}${sec('alt', 'settings', PW2, 'Settings', `${PRODUCT} ${TO}`)}`,
});
const phBackCard = back(REASONS[0][4]);
const phBack = phone({
  kind: 'home', name: PHUB, right: 'Connected', head: 'All calm', strip: false,
  body: `${pane('', 150, `${pcol(`<div style="display:flex;align-items:center;gap:8px;height:22px">${iconB('device', 22, 'note', 'warn')}<div style="font-size:15px;line-height:20px;font-weight:600;flex:1;margin-left:4px">Desk</div><div class="p-d" style="font-size:15px">2 min ago</div></div><div class="p-n" style="margin-top:8px;font-size:28px;line-height:32px">Went back to ${FROM}</div><div class="p-d" style="margin-top:6px">${TO} lost the hub. Bedside was not started.</div>`)}${ic('chev', 24, PDIM)}`, 'border-top:2px solid #000;border-bottom:2px solid #000')}
${shrimpPane(phBackCard, 'Desk', `On your desk · ${FROM}`, `Says: Went back`)}${sec('', 'app', PW, 'Apps', '1 on · 1 paused')}${sec('alt', 'settings', PW2, 'Settings', `${TO} · 2 shrimps on ${FROM}`)}`,
});
const setRow = (cls, lab, name, detail, rightEl, h = 104) => pane(cls, h, `${pcol(`<div class="p-lab">${lab}</div><div class="p-n" style="margin-top:5px">${name}</div><div class="p-d">${detail}</div>`)}${rightEl}`);
const phUpdates = phone({
  kind: 'settings', name: PHUB, right: 'Settings', head: 'Updates', action: 'Check now',
  body: `${setRow('alt', 'THIS HUB AND THE APP', `${PRODUCT} ${TO}`, 'Up to date · checked today 09:12', '')}
${setRow('', 'LOOK FOR RELEASES', 'Every day', 'The hub asks GitHub once a day. Nothing is sent.', seg('On', 'Off', true), 110)}
${setRow('alt', 'PRE-RELEASES', 'Off', 'Every change, before it is a release.', seg('On', 'Off', false))}
${pane('', 132, pcol(`<div class="p-lab">SHRIMPS</div><div style="display:flex;justify-content:space-between;margin-top:8px"><div class="p-t">Desk</div><div class="p-d">${TO} · ${HASH}</div></div><div style="display:flex;justify-content:space-between;margin-top:4px"><div class="p-t">Bedside</div><div class="p-d">${FROM} · waits for power</div></div>`))}`,
});
const pcell = (html, tag, bold, rest) => `<div class="cell" style="width:242px"><div class="tag">${tag}</div><div class="phz">${html}</div><div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const prows = (cells) => `<div class="wide" style="grid-template-columns:repeat(3,242px);column-gap:0;justify-content:space-between;padding:0 6px">${cells.join('\n')}</div>`;
const phoneBoard = {
  file: 'R10Phone', title: 'The phone app\'s side', over: 'ROUND 10 · THE UPDATE MOMENTS · 8 · THE PHONE APP', h1: 'The same update, on the phone',
  sub: `One Yes "on any own shrimp or in the phone app" (ADR 0015). The app is where the detail goes: what is new, which shrimp gets what and when, what went wrong. Drawn in round 6's language (A · Ember refined: a byline, one headline, full-width panes in two calm tones, orange for what waits for you, the strip with back on the left and the action on the right), light; dark follows the phone as in round 6. The phones are drawn at 62 %.`,
  body: `${h2('The question, and the Yes')}
${prows([
    pcell(phHome, '1 · HOME', 'One more orange pane', `the home stack says "Needs you" and the update is the ask on top, like any ask. The shrimp's thumbnail shows its card. Settings says it too, in a line`),
    pcell(phAsk, '2 · THE ASK, OPENED', 'What the Yes covers', 'the pane grown to the screen. On the calm surface: every device with its two versions and when its turn is, and what is new. The strip answers: Later on the left, Update on the right'),
    pcell(phUpdating, '3 · AFTER THE YES', 'Updating', 'the headline is the state, as "All calm" is. A pane per device: the hub is done, Desk counts with its own screen beside it, Bedside waits and says why'),
  ])}
${h2('Afterwards, and the place it lives')}
${prows([
    pcell(phDone, '4 · DONE', 'A line, then nothing', 'home is "All calm" again and one line says what happened and that a shrimp still waits. It leaves when you leave the screen. Every shrimp shows its version'),
    pcell(phBack, '5 · A SHRIMP WENT BACK', 'The reason, and what stopped', 'the same line grown to a pane: which shrimp, the reason in the shrimp\'s own words, and that the rest was not started. It opens the detail and "Try again". Not orange: nothing is asked'),
    pcell(phUpdates, '6 · SETTINGS · UPDATES', 'Where updates live', 'a place under Settings: the version, "Check now" as the screen\'s one action, the daily check and the pre-release channel as On | Off, and each shrimp with its version and hash'),
  ])}
${rules(
    q('How the app grows with this round:', `one new place and no new component. (1) The update is an ask: the orange pane on the home stack and the ask screen, both as round 6 drew them. (2) "Updating" joins the home stack's states (All calm, Needs you, Connecting, Reconnecting). (3) One line on home that says what just happened and leaves by itself. (4) "Updates" is a place behind Settings, with the screen's one action in the strip. (5) Every shrimp, on Shrimps and on home, carries its version in its detail line.`),
    q('The same question on both:', 'the shrimp asks in three lines, the phone has the room for the list. Whichever answers first counts, and the other one shows the answer for a second, as with any ask.'),
    q('What only the phone has:', 'what is new, the order and the reasons for a shrimp that waits, trying again after a shrimp went back, stopping an update that runs, the daily check and the pre-release channel. None of it is needed to update.'),
    q('The other moments on the phone, not drawn:', `at pairing, the app gains one sentence while the shrimp asks: "Say Yes on your shrimp, so that ${PHUB} may install firmware on it." "Your hub is older" is an orange pane on home, "Update your hub", that opens Updates. A changed firmware key is a line that says to look at the shrimp: that Yes is never given on the phone.`),
    q('One name, one number:', `the app says "${PRODUCT} ${TO}" for the hub, the app and the shrimps alike; the hash appears only where builds are told apart (Updates, the shrimp's detail).`),
  )}`,
};

// ================================================================================================
// THE BUILDERS' SHEET
// ================================================================================================
const guide = (y, label = y, colm = 0) => `<div style="position:absolute;left:0;top:${y}px;width:${260 + colm * 32}px;border-top:1px solid ${BLUE}"></div><div style="position:absolute;left:${263 + colm * 32}px;top:${y - 7}px;font:600 10px/14px Inter,sans-serif;color:${BLUE};white-space:nowrap">${label}</div>`;
const half = (frame, guides, tag, title, rowsT) => `<div class="hf"><div class="tag">${tag}</div><div style="position:relative;width:240px;height:240px;margin:22px 0 0 14px">${frame}${guides.map((g) => guide(...[].concat(g))).join('')}</div><h3>${title}</h3><table class="t rt-t">${rowsT.map(([a, b2]) => `<tr><td><b>${a}</b></td><td>${b2}</td></tr>`).join('')}</table></div>`;
const pairs = (...cells) => `<div class="pairs">${cells.join('\n')}</div>`;
const tk = (name) => `<code>${name}</code>`;
const build = {
  file: 'R10Build', title: 'The builders\' sheet', over: 'ROUND 10 · FOR THE FIRMWARE, THE HUB AND THE SIMULATOR · THE BUILD SHEET', h1: 'What to build, in units',
  sub: 'The recommended screens of round 10 on the 240 grid, for whoever builds task 7 once the user has chosen. Positions and sizes in units (one unit is two pixels), type as size / line height and weight, colours by their token, times in milliseconds. A blue line is a guide at that y. Every card stands on the splash\'s grid of round 7 (R7Build): only the pills and the two-coloured shrimp are new. This sheet repeats the other boards of the round; where they differ, they win.',
  body: `${h2('1 · The card, with pills and as a gauge')}
${pairs(
    half(qCard(), [[6, '6 · the pills, 28 high'], 32, 126, 168, 190], 'YOUR TURN · FULL ORANGE, A BLACK SHRIMP', 'The question, "Trust?", "New key"', [
      ['Surface', `${tk('orange')}; everything centred on x = 120`],
      ['The pills', `28 high, top 6, radius 14, a border of 2, centred at x = 60 and x = 180 (under the left and the right button). As wide as the word at 17 / 21, weight 600, plus 24; 56 at least, 86 at most (beyond that the screen's corner cuts the pill's). Left outlined (${tk('black')} on ${tk('orange')}), right filled (${tk('orange')} on ${tk('black')})`],
      ['Hit areas', 'each pill answers from its half of the top band, 120 × 46, as the overlay\'s do'],
      ['The mark', `the shrimp glyph, 88 × 88 at (76, 32): ${tk('black')}, its eye ${tk('orange')}. With a warning: the badge of 39 at its lower right, as on "Hub too old"`],
      ['The word', `36 / 38, weight 700, tracking −0.03 em, ${tk('black')}; top 126; at most 184 wide`],
      ['Line 1', `17 / 22, weight 600; top 168. Line 2: 14 / 18, weight 500; top 190. Both ${tk('black')}, at most 184 wide; a hub's name is cut with an ellipsis`],
      ['A hold', 'from 300 ms the pill under the held button fills from its outer side, the other takes the surface\'s off colour (' + tk('trackOnOrange') + '); chosen at 800 ms. A tap: filled on touch-down, chosen on release inside'],
      ['Got it', 'the chosen pill filled, a check of 17 before its word; the pill grows by 21 towards the middle, its outer edge stays; 1,000 ms'],
    ]),
    half(pCard(42), [32, 126, 168, 190], 'BY ITSELF · BLACK, THE SHRIMP AS A GAUGE', 'Progress, "Checking", "Restarting"', [
      ['Surface', `${tk('black')}; no pills, nothing that takes a press`],
      ['The mark', `the same glyph at (76, 32), in two colours. Eight parts in this order: the head segment with the antennae, the six further segments along the back, the tail fan. Lit: ${tk('orange')}; not lit: ${tk('orangeHalf')}; the eye ${tk('black')}`],
      ['Lit parts', '<code>floor(percent × 8 / 100)</code>: none at 0 %, one from 12.5 %, all eight at 100 %. The mark\'s box is redrawn only when the count changes'],
      ['The word', `"0 %" to "100 %" (a space before the sign), then "Checking", then "Restarting"; 36 / 38, weight 700, ${tk('warmWhite')}`],
      ['Line 1', `from, an arrow, to: 17 / 22, weight 600, ${tk('warmWhite')}. The arrow is a shape, 18 × 11, a stroke of 2.4, 7 from each number`],
      ['Line 2', `"Keep me plugged in" (on battery "Leave me on"), 14 / 18, weight 500, ${tk('dim')}. After a press or a tap: "Buttons pause for now" in ${tk('warmWhite')} for 2,000 ms. Link down: "Waiting for <i>hub</i>" in ${tk('warmWhite')}`],
      ['The panel', 'stays on until the restart; it dims on its timer and does not turn off'],
    ]),
  )}
${h2('2 · Every card')}
<table class="t" style="width:100%"><tr><th>Card</th><th>Surface</th><th>Mark</th><th>Word</th><th>Line 1</th><th>Line 2</th><th>Pills</th><th>Until</th></tr>
<tr><td><b>the question</b></td><td>${tk('orange')}</td><td>shrimp, black</td><td>Update?</td><td>${PRODUCT} <i>to</i></td><td>what it covers (5 forms)</td><td>Later · Update</td><td>an answer</td></tr>
<tr><td><b>plug me in</b></td><td>${tk('black')}</td><td>the battery, its level</td><td>Plug me in</td><td>to update to <i>to</i></td><td><i>n</i> % · it starts above 50 %</td><td></td><td>5,000 ms; again at every wake</td></tr>
<tr><td><b>hub first</b></td><td>${tk('black')}</td><td>shrimp, orange</td><td>Hub first</td><td>then this shrimp</td><td><i>hub</i> is updating</td><td></td><td>3,000 ms</td></tr>
<tr><td><b>progress</b></td><td>${tk('black')}</td><td>the gauge</td><td><i>n</i> %</td><td><i>from</i> → <i>to</i></td><td>Keep me plugged in</td><td></td><td>100 %</td></tr>
<tr><td><b>checking</b></td><td>${tk('black')}</td><td>the gauge, all lit</td><td>Checking</td><td><i>from</i> → <i>to</i></td><td>Keep me plugged in</td><td></td><td>the image is verified</td></tr>
<tr><td><b>restarting</b></td><td>${tk('black')}</td><td>shrimp, orange</td><td>Restarting</td><td><i>from</i> → <i>to</i></td><td>Back in a moment</td><td></td><td>1,000 ms, then the restart</td></tr>
<tr><td><b>the splash, first boot of an image</b></td><td>${tk('black')}</td><td>shrimp, orange</td><td>ShrimpOS</td><td>Connected · <i>version</i> (16 / 500)</td><td>three dots</td><td></td><td>as every splash</td></tr>
<tr><td><b>went back</b></td><td>${tk('black')}</td><td>shrimp, orange, warning</td><td>Went back</td><td>the reason (R10After)</td><td>Still on <i>from</i></td><td></td><td>any press or tap</td></tr>
<tr><td><b>stopped</b></td><td>${tk('black')}</td><td>shrimp, orange, warning</td><td>Stopped</td><td>the reason</td><td>Still on <i>from</i></td><td></td><td>any press or tap</td></tr>
<tr><td><b>older hub</b></td><td>${tk('black')}</td><td>shrimp, orange, warning</td><td>Older hub</td><td>Update your hub</td><td>hub <i>x</i> · shrimp <i>y</i></td><td>right only: Go back (outlined)</td><td>the hub is updated, or going back</td></tr>
<tr><td><b>trust</b></td><td>${tk('orange')}</td><td>shrimp, black</td><td>Trust?</td><td><i>hub</i></td><td>to install firmware here</td><td>No · Yes</td><td>an answer</td></tr>
<tr><td><b>the key changed</b></td><td>${tk('orange')}</td><td>shrimp, black, warning</td><td>New key</td><td><i>hub</i></td><td>changed its firmware key</td><td>No · Trust</td><td>an answer</td></tr></table>
${h2('3 · Buttons and touch')}
<table class="t" style="width:100%"><tr><th style="width:170px">Screen</th><th>Left</th><th>Middle</th><th>Right</th><th>Touch</th></tr>
<tr><td><b>a card with two pills</b></td><td>hold 0.8 s: the left pill</td><td>short: nothing · hold: the control centre · double: the shrimp listens, the card steps back</td><td>hold 0.8 s: the right pill</td><td>tap a pill: answers · the top edge: the tiles</td></tr>
<tr><td><b>trust, the key changed</b></td><td>hold: No</td><td>as above</td><td>the whole hold: Yes / Trust</td><td>a tap may say No, never Yes</td></tr>
<tr><td><b>progress, checking, restarting, hub first</b></td><td>—</td><td>— (no control centre, no listening)</td><td>—</td><td>— ; a press or a tap gets the line "Buttons pause for now"</td></tr>
<tr><td><b>went back, stopped, plug me in</b></td><td>seen</td><td>seen</td><td>seen</td><td>a tap: seen</td></tr>
<tr><td><b>older hub</b></td><td>—</td><td>hold: the control centre</td><td>short: the question "Downgrade to <i>x</i>?"</td><td>tap the pill: the question</td></tr>
<tr><td><b>"Downgrade to <i>x</i>?"</b> (an ask in place)</td><td>hold: Cancel</td><td>short: Cancel</td><td>the whole hold: Go back</td><td>tap Cancel: answers · a tap never says Go back</td></tr>
<tr><td><b>the "Updated" strip</b></td><td colspan="4">takes nothing: every press and touch goes to the scene under it</td></tr>
<tr><td><b>"This shrimp"</b></td><td>hold: Back</td><td>short: the version's page</td><td>hold: Forget</td><td>tap a button; tap the version row: its page</td></tr>
<tr><td><b>the version's page</b></td><td>hold: Back</td><td>short: Back</td><td>hold: Check, or Update when one waits</td><td>tap a button</td></tr></table>
${h2('4 · Times, and what changes hands')}
<div class="two"><table class="t"><tr><th>Time</th><th>ms</th></tr>
<tr><td><b>idle before the question shows</b></td><td>60,000 without a press, no ask, no talk; it may wake a dark screen</td></tr>
<tr><td><b>pills live after the card stands</b></td><td>400</td></tr>
<tr><td><b>a hold shows · is chosen</b></td><td>300 · 800</td></tr>
<tr><td><b>got it</b></td><td>1,000</td></tr>
<tr><td><b>"Later" asks again</b></td><td>the next day, once a day</td></tr>
<tr><td><b>"Hub first"</b></td><td>3,000</td></tr>
<tr><td><b>"Plug me in"</b></td><td>5,000</td></tr>
<tr><td><b>the line after a press</b></td><td>2,000</td></tr>
<tr><td><b>link down mid-way, until it gives up</b></td><td>600,000 (the core's <code>IDLE_MS</code>)</td></tr>
<tr><td><b>"Restarting"</b></td><td>1,000</td></tr>
<tr><td><b>the "Updated" strip</b></td><td>rises as a peek; 6,000; sinks. At the proof, or at the next wake</td></tr>
<tr><td><b>"Downgrade to <i>x</i>?" unanswered</b></td><td>20,000, then the card</td></tr></table>
<table class="t"><tr><th>Who</th><th>Knows and does</th></tr>
<tr><td><b>the hub</b></td><td>finds the release, counts what the Yes covers, decides when a shrimp is idle and whose turn it is, asks again the next day, stops the rollout</td></tr>
<tr><td><b>the shrimp</b></td><td>draws every card itself, from numbers and names: the question and the trust card must not depend on text the hub composes. It checks the power rule, counts the bytes, and says "Went back" by itself, also with no hub</td></tr>
<tr><td><b>new from the hub</b></td><td>the question (a version, a scope, a count), that the hub is about to restart for its own update, that an update waits (for the control centre), when it last checked</td></tr>
<tr><td><b>new from the shrimp</b></td><td>the answer (Later, Update, No, Yes), "check now"</td></tr></table></div>
${rules(
    q('Fonts and glyphs:', 'no new size: 36 / 700, 17 / 600, 16 / 500, 14 / 500 and 15 / 500 are baked. New shapes: the arrow, the check in a pill, the shrimp glyph in two colours (the same paths, a colour per part).'),
    q('Colours:', `all tokens that exist: ${tk('black')}, ${tk('orange')}, ${tk('warmWhite')}, ${tk('dim')}, ${tk('orangeHalf')} (the gauge's unlit parts), ${tk('trackOnOrange')} (the pill not chosen, on orange), ${tk('dimOnWhite')} (the dots not lit, the pill not chosen on black).`),
    q('On the C6:', 'nothing here moves. A percent redraws the word\'s box (184 × 38); a new part redraws the mark\'s box (88 × 88); the strip rises as the "Reconnecting" strip does. The transfer and the flash set the pace, so the screen is drawn between chunks.'),
  )}`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R10_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const R10CSS = `
table.t td{vertical-align:top}
code{font:500 12px/18px ui-monospace,Menlo,monospace;color:#111}
.cell .tag{min-height:32px;display:flex;align-items:flex-end}
.keys{display:grid;grid-template-columns:90px 60px 90px;width:240px;margin:-8px 0 -6px;text-align:center;font:600 11px/13px Inter,sans-serif;color:#161616}
.keys i{display:block;width:26px;height:5px;border-radius:3px;background:#161616;margin:0 auto 4px}
.keys .n{color:#a6a6a3;font-weight:500}
.keys .n i{background:#c4c4c2}
.pairs{display:grid;grid-template-columns:1fr 1fr;gap:36px 32px;padding:0 20px;align-items:start}
.hf h3{font:600 18px/24px 'Space Grotesk',sans-serif;color:#111;margin:26px 0 6px}
table.rt-t{width:100%}
.hf table.rt-t td:first-child{width:84px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:28px;align-items:start}
.two table.t{width:100%}
.tl{display:flex;flex-direction:column;gap:8px;padding:0 20px}
.tlr{display:flex;align-items:center;gap:14px}
.tll{width:132px;flex:none;font:600 12px/16px Inter,sans-serif;color:#111}
.tlb{flex:1;display:flex;gap:2px;min-width:0}
.tls{height:40px;min-width:0;box-sizing:border-box;border-radius:5px;display:flex;align-items:center;justify-content:center;text-align:center;overflow:hidden;font:600 11px/13px Inter,sans-serif;background:#111;color:#F4EFE8;padding:0 4px}
.tls.o{background:#FF6A3D;color:#000}
.tls.w{background:#F4EFE8;color:#111;box-shadow:inset 0 0 0 1px #bdbdbd}
.tls.g{background:#c9c9c6;color:#111}
.tls.x{background:transparent;color:#5a5a5a;box-shadow:inset 0 0 0 1px #c4c4c2}
.ph{width:390px;height:844px;border-radius:50px;overflow:hidden;position:relative;flex:none;box-shadow:0 0 0 8px #0a0a0b,0 0 0 9px #bdbdbd;-webkit-font-smoothing:antialiased;text-align:left}
.phz{zoom:.62;width:390px;height:844px;margin:6px 0 0 0}
.p-s{position:absolute;inset:0;font-family:'Space Grotesk',sans-serif;color:var(--fg);background:var(--bg);display:flex;flex-direction:column}
.p-top{padding:66px 28px 0;flex:none}
.p-by{display:flex;align-items:center;gap:10px;height:26px}
.p-by b{font-size:17px;line-height:22px;font-weight:600;flex:1;white-space:nowrap}
.p-by span{font-size:15px;line-height:22px;font-weight:500;color:var(--dim);white-space:nowrap}
.p-h{font-size:44px;line-height:46px;font-weight:700;letter-spacing:-0.035em;margin:14px 0 0;white-space:nowrap}
.p-body{flex:1;display:flex;flex-direction:column;margin-top:22px;min-height:0;overflow:hidden}
.p-pane{box-sizing:border-box;padding:0 28px;display:flex;align-items:center;gap:16px;background:var(--bg);color:var(--fg);flex:none}
.p-pane.alt{background:var(--bg2)}
.p-need{--bg:#FF6A3D;--bg2:#C9502C;--fg:#000;--dim:#000;--off:#C9502C;--inv:#000;--oninv:#FF6A3D;background:#FF6A3D;color:#000}
.p-n{font-size:26px;line-height:30px;font-weight:700;letter-spacing:-0.025em;white-space:nowrap}
.p-d{font-size:16px;line-height:21px;font-weight:500;color:var(--dim)}
.p-lab{font-size:12px;line-height:15px;font-weight:700;letter-spacing:.08em;color:var(--dim)}
.p-t{font-size:18px;line-height:24px;font-weight:600;letter-spacing:-0.01em}
.p-strip{flex:none;display:flex;align-items:center;gap:10px;padding:12px 24px 30px}
.p-key{height:56px;min-width:56px;border-radius:28px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;gap:8px;font-size:18px;font-weight:600;white-space:nowrap;flex:none}
.p-key.fill{background:var(--inv);color:var(--oninv);border-color:var(--inv);padding:0 26px}
.p-key.line{padding:0 22px}
.p-sp{flex:1}
.p-seg{display:flex;height:34px;border-radius:17px;border:2px solid var(--fg);padding:2px;flex:none;font-size:15px;line-height:20px;font-weight:600}
.p-seg span{width:52px;display:flex;align-items:center;justify-content:center;border-radius:13px}
.p-seg span.on{background:var(--inv);color:var(--oninv)}
.p-disc{display:flex;align-items:center;justify-content:center;flex:none}
.p-disc.fill{background:#000}`;
const HEIGHTS = { R10Question: 4852, R10Progress: 3530, R10After: 4091, R10Hub: 3107, R10Trust: 2898, R10Control: 2760, R10Phone: 2300, R10Build: 3610 };
if (process.env.R10_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R10_HEIGHTS));
const all = [question, progress, after, hubOlder, trusting, control, phoneBoard, build];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${R10CSS}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
module.exports = { REASONS, R10CSS, ann, finger, h2, rules, cell, rows3, tl, pill, CHECKG, phone, pane, pcol, ic, thumb, sec, shrimpPane, prowP, pcell, prows };
