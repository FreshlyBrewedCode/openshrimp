// Writes the boards of round 9 into boards/: R9*.dc.html. The round is about a widget's life on
// the screen after two days of real use: how each kind ends (R9Life), what dismissing a widget
// that is still alive means (R9Dismiss), clearing the screen (R9Clear), getting things back
// (R9Shelf) and piling up (R9Pile). See round-9-widgets.md. Every frame is built from the pieces
// of the earlier rounds (r5b, r5c, r5d, cc, cc2, r7), so the boards sit in the language as it is.
// Blue is the boards' annotation colour and never on the device.
// Usage: node r9-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, CALM2, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { S, measure, kicon, iconB, content, P, F, cellB, q } = B;
const C = require('./r5c-boards.cjs'); // adds the grid's inks to S (gOn, gOff, gAsk)
const { at, cellOf } = C;
const CC = require('./cc-boards.cjs');
const { fits, DEVICE, glyph, tm, v15, pips } = CC;
const CC2 = require('./cc2-boards.cjs');
const { BTN_X, battG } = CC2;
const D = require('./r5d-boards.cjs');
const R7 = require('./r7-boards.cjs');
const OUT = path.join(__dirname, 'boards');

// ================================================================================================
// ANNOTATIONS (as in round 7: the boards' own, in blue, not part of any screen)
// ================================================================================================
const BLUE = '#1F6FEB';
const ann = (frame, layers) => frame.replace(/<\/div>$/, `${layers}</div>`);
const chip = (x, y, text) => at(`left:${x}px;top:${y}px;transform:translate(-50%,-50%);background:${BLUE};color:#fff;font:700 11px/15px Inter,sans-serif;padding:1px 7px;border-radius:8px;white-space:nowrap;box-shadow:0 0 0 1.5px #fff`, text);
const flick = (x, y, dir, len = 56) => {
  const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[dir];
  const ex = x + dx * len, ey = y + dy * len, hx = -dy, hy = dx;
  const d = `M${x} ${y}L${ex} ${ey}M${ex} ${ey}L${ex - dx * 12 + hx * 8} ${ey - dy * 12 + hy * 8}M${ex} ${ey}L${ex - dx * 12 - hx * 8} ${ey - dy * 12 - hy * 8}`;
  return `<svg viewBox="0 0 240 240" width="240" height="240" style="position:absolute;left:0;top:0" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="#fff" stroke-width="8"/><circle cx="${x}" cy="${y}" r="8" fill="#fff"/><path d="${d}" stroke="${BLUE}" stroke-width="4"/><circle cx="${x}" cy="${y}" r="6" fill="${BLUE}"/></svg>`;
};
const finger = (x, y, d = 44) => at(`left:${x - d / 2}px;top:${y - d / 2}px;width:${d}px;height:${d}px;box-sizing:border-box;border-radius:50%;border:2.5px solid ${BLUE};background:rgba(31,111,235,0.3);box-shadow:0 0 0 1.5px #fff`, '');
// A press on one of the three buttons of the top edge: a blue key above the frame's edge.
const press = (which, text) => chip(BTN_X[which], 13, text);
const LEGEND = `<div class="leg"><span><svg viewBox="0 0 34 16" width="34" height="16" style="vertical-align:-3px;margin-right:6px" fill="none" stroke="${BLUE}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="8" r="4" fill="${BLUE}" stroke="none"/><path d="M5 8h24M22 2l7 6-7 6"/></svg>a flick</span><span><i class="lg" style="border-radius:50%;border:2.5px solid ${BLUE};background:rgba(31,111,235,0.3)"></i>a tap</span><span><i class="lg" style="border-radius:7px;background:${BLUE};width:44px"></i>a press: the label sits under its button (left, middle, right)</span><span><b style="color:${BLUE}">Blue is the board's, never on the screen.</b></span></div>`;

// ================================================================================================
// PIECES
// ================================================================================================
const rows3 = (cells) => `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">${cells.join('\n')}</div>`;
const h2 = (t) => `<h2 class="h2">${t}</h2>`;
const rules = (...qs) => `<div class="rules">${qs.join('')}</div>`;
const OFF = '#5A5652';

// ---- the widgets of the round ------------------------------------------------------------------
const api = CC.api; // an agent at work
const fw = CC.fw; // an agent that finished: news
const fwQuiet = { ...fw, s: 'calm', time: ['6m'] };
const docsAsk = CC.docsAsk;
const docsSettled = { s: 'calm', kind: 'agent', mark: 'check', name: 'docs', time: ['1m'], head: 'Delete', detail: 'Delete the dist folder?' };
const pasta = { s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40', detail: 'of 20 minutes', edge: 0.37 };
const pastaZero = { ...pasta, value: '0:00', edge: 1 };
const pastaAgain = { ...pasta, value: '20:00', edge: 0 };
const ring = { s: 'need', kind: 'timer', name: 'Timer', time: ['now'], head: 'Pasta: time is up', choice: ['Again', 'Done'] };
const remAsk = { s: 'need', kind: 'reminder', name: 'Reminders', time: ['now'], head: 'Pasta timer done', choice: ['Later', 'Done'] };
const remDone = { s: 'note', kind: 'reminder', mark: 'check', name: 'Reminders', time: ['now'], head: 'Pasta timer done' };
const trash = { s: 'need', kind: 'reminder', name: 'Reminders', time: ['now'], head: 'Take the trash out', choice: ['Later', 'Done'] };
const weather = { s: 'note', kind: 'weather', name: 'Weather', time: ['now'], head: '7° and light rain', detail: 'High of 9 · rain all day' };
const weatherQuiet = { ...weather, s: 'calm', time: ['6m'] };
const weatherNext = { ...weather, head: '4° and clear', detail: 'Tomorrow · high of 8' };
const mail = { s: 'calm', kind: 'mail', name: 'Mail', value: '3', unit: 'unread' };
const mailNews = { s: 'note', kind: 'mail', name: 'Mail', value: '5', unit: 'unread' };
const pomo = { s: 'work', kind: 'timer', name: 'Pomodoro', value: '18:20', detail: 'Focus · round 2', edge: 0.27 };
const pomoAsk = { s: 'need', kind: 'timer', mark: 'ask', name: 'Pomodoro', time: ['now'], head: 'Time for a break?', choice: ['Stop', 'Break'] };
const pomoBreak = { ...pomo, value: '4:59', detail: 'Break', edge: 0 };
const billing = { s: 'work', kind: 'agent', name: 'billing', time: ['9m'], head: 'Migrating the invoices', detail: 'Bash · bun run migrate' };
const web = { s: 'work', kind: 'agent', name: 'web', time: ['4m'], head: 'Updating the dependencies' };
const infra = { s: 'calm', kind: 'agent', mark: 'cross', name: 'infra', time: ['3m'], head: 'Deploy stopped at migrate' };

// ---- the hold: a mark under the held button, a word where the byline's time was ------------------
const HOLD = {
  dismiss: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="${W}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M4 13l5 5 11-12"/></svg>`,
  hide: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="${W}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" style="display:block"><path d="M12 3v15M5 12l7 7 7-7"/></svg>`,
  stop: `<svg viewBox="0 0 24 24" width="14" height="14" style="display:block"><rect x="4.5" y="4.5" width="15" height="15" rx="3.5" fill="${W}"/></svg>`,
};
const holdMark = (which, p, g) => `<div style="position:absolute;left:${BTN_X[which] - 15}px;top:2px;width:30px;height:30px"><svg viewBox="0 0 30 30" width="30" height="30" style="position:absolute;inset:0" fill="none"><circle cx="15" cy="15" r="15" fill="#000"/><circle cx="15" cy="15" r="12" stroke="${OFF}" stroke-width="3"/><circle cx="15" cy="15" r="12" stroke="${W}" stroke-width="3" stroke-linecap="round" pathLength="100" stroke-dasharray="${Math.round(p * 100)} 100" transform="rotate(-90 15 15)"/></svg><div style="position:absolute;left:8px;top:8px">${HOLD[g]}</div></div>`;
const worded = (html) => html.replace(/class="tm" style="color:[^"]*"/, 'class="nm"');
// A widget full screen while left or right is held: the word of the hold in the byline.
const held = (w, text, side, g, p = 0.6, dots = '') => dev(`<div class="full">${worded(content({ ...w, time: [text] }, 'full', 180).html)}</div>${dots}${holdMark(side, p, g)}`, w.s);
const fullDots = (list, cur, rest = false) => CC2.focus(list, cur, rest);

// ---- the roster: a widget below the screen is its kind icon with its badge ----------------------
const ink = (w) => (w.mark === 'cross' ? 'calm' : 'gOn');
const ricon = (w) => iconB(w.kind, 22, ink(w), w.mark);
const plus = (n) => `<div style="height:22px;display:flex;align-items:center;font:600 14px/18px 'Space Grotesk',sans-serif;letter-spacing:-0.02em;color:${DIM};white-space:nowrap">+${n}</div>`;
const roster = (list, point, more = 0) => `<div style="display:grid;grid-template-columns:repeat(6,30px);row-gap:5px;justify-items:center">${list.map((w, i) => cellOf(ricon(w), i === point)).join('')}${more ? cellOf(plus(more), false) : ''}</div>`;
// The shelf: the pointed widget as the hero (its half form, on black), the roster under it.
const shelfIn = (list, point = 0, more = 0) => `<div class="full">${content({ ...list[point], s: 'calm' }, 'half', 87).html}<div style="height:16px"></div>${roster(list, point, more)}</div>`;
const shelf = (list, point = 0, more = 0, extra = '') => dev(`${shelfIn(list, point, more)}${extra}`, 'calm');
// The roster as a strip: the sixth row of a full screen.
const shelfStrip = (list, more, h = 34, bg = '#000') => `<div class="r" style="background:${bg};color:${W};height:${h}px;padding-bottom:8px;justify-content:flex-start"><div style="display:grid;grid-template-columns:repeat(6,30px);justify-items:center;align-items:center">${list.map(ricon).join('')}${more ? plus(more) : ''}</div></div>`;

// ---- the control centre with a tile list of our own ---------------------------------------------
const cross = (size, c) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="clear"><path d="M5.5 5.5l13 13M18.5 5.5l-13 13" stroke="${c}" stroke-width="3.2" stroke-linecap="round" fill="none"/></svg>`;
const num14 = (t, c = W) => `<div style="font-size:14px;line-height:14px;font-weight:700;color:${c}">${t}</div>`;
const TILE = {
  sleep: () => glyph('moon', 30, W, GREY),
  battery: () => `${battG(28, W, GREY, { level: DEVICE.pct / 100 })}${num14(DEVICE.pct)}`,
  bright: () => `${glyph('sun', 26, W, GREY)}${pips(4, 3)}`,
  speed: () => `${glyph('speed', 24, W, GREY)}${pips(3, 2)}`,
  clear: (n) => (n ? `${cross(24, W)}${num14(n)}` : cross(26, '#6E6964')),
  hub: () => glyph('bars', 28, W, GREY, { n: 3 }),
  power: () => glyph('power', 30, W, GREY),
};
const tilesIn = (ids, focus, name, right, n) => `<div style="position:absolute;left:30px;right:30px;top:26px;display:flex;justify-content:space-between;align-items:center;height:20px">${v15(DEVICE.time)}${tm(DEVICE.name)}</div><div style="position:absolute;left:30px;top:54px;display:grid;grid-template-columns:repeat(3,54px);gap:9px">${ids.map((id) => `<div style="width:54px;height:54px;border-radius:16px;background:${GREY};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;${id === focus ? `outline:3px solid ${W};outline-offset:3px;` : ''}">${TILE[id](n)}</div>`).join('')}</div>${name ? `<div style="position:absolute;left:30px;right:30px;top:178px;display:flex;justify-content:space-between;align-items:center;height:22px"><div class="v" style="font-size:17px;letter-spacing:-0.01em;white-space:nowrap">${fits(name, 17, 700, 110)}</div>${right}</div>` : ''}`;
const NEW = ['sleep', 'battery', 'bright', 'clear', 'hub', 'power'], OLD = ['sleep', 'battery', 'bright', 'speed', 'hub', 'power'];
const tiles = (ids, focus, name, right, n, extra = '') => dev(`${tilesIn(ids, focus, name, right, n)}${extra}`);

// ---- specimens: a pane on its own, for the lives ------------------------------------------------
const PAD = { half: 16, third: 10, strip: 4 };
const spec = (w, size = 'half', h = 119) => { const r = content(w, size, h - 2 * PAD[size]); return `<div class="${r.row ? 'r' : 'pane'} sp" style="background:${S[w.s].bg};color:${S[w.s].fg};height:${h}px;width:240px;border-radius:14px;position:relative;overflow:hidden">${r.html}</div>`; };
const none = (text, h = 119) => `<div class="gone" style="height:${h}px">${text}</div>`;
const lc = (html, bold, rest, tag) => `<div class="lc"><div class="tag">${tag}</div>${html}<div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const life = (title, cells) => `<div class="lf"><h3>${title}</h3>${rows3(cells.map(([html, b, r, t]) => lc(html, b, r, t)))}</div>`;

// ---- a timeline: one bar per kind, segments in the surface colours ------------------------------
const tl = (label, segs) => `<div class="tlr"><div class="tll">${label}</div><div class="tlb">${segs.map(([flex, cls, text]) => `<div class="tls ${cls}" style="flex:${flex}">${text}</div>`).join('')}</div></div>`;

// ================================================================================================
// 1 · A WIDGET'S LIFE
// ================================================================================================
const twoUp = (a, b) => dev(stack(P(a, 119, 'top'), P(b, 119, 'bottom')));
const lifeBoard = {
  file: 'R9Life', title: 'A widget\'s life', over: 'ROUND 9 · WIDGETS · 1 · A WIDGET\'S LIFE', h1: 'One job, one widget, one ending',
  sub: 'After two days of real use the screen piled up: a timer that ended left two widgets behind, and the screen had to be cleared by asking. The rule proposed here: a job has one widget from its start to its end; when the job ends the same widget becomes its ending, in place; and an ending leaves by itself. The timer is the worked example, the other kinds follow below.',
  body: `${LEGEND}
${h2('The timer today: three widgets for one job')}
${rows3([
    cellB(twoUp(api, pasta), 'It runs', 'a countdown the assistant showed, and a reminder it set for the same minute: two owners for one job. Left and right open a pane, the middle button shows one full screen', '1 · TODAY'),
    cellB(dev(stack(P(api, 34, 'top'), P(pastaZero, 34), P(remAsk, 168, 'bottom'))), 'It ends', 'the reminder arrives as a second widget and opens; the countdown stands at zero above it. Hold right (or tap) answers "Done"', '2 · TODAY'),
    cellB(dev(stack(P(api, 78.67, 'top'), P(pastaZero, 78.67), P(remDone, 78.67, 'bottom'))), 'After "Done"', 'two widgets are left: the dead countdown, which nobody removes, and the reminder\'s check, which stays ten minutes', '3 · TODAY'),
  ])}
${h2('The timer as proposed: it rings in place, and Done removes it')}
${rows3([
    cellB(twoUp(api, pasta), 'It runs', 'one widget, one owner. While you look at it: hold left hides it, hold right stops it (R9Dismiss)', '1 · PROPOSED'),
    cellB(twoUp(api, ring), 'It rings, in place', 'the same widget in the same pane turns orange and asks. It wakes the screen; under another widget full screen it peeks, as every ask does. Hold left: "Again", hold right: "Done"; a tap on either answers', '2 · PROPOSED'),
    cellB(twoUp(api, { ...ring, answered: 1 }), 'Got it', 'the chosen option fills and wears the check for one second, as after every answer', '3 · HOLD RIGHT, OR A TAP'),
    cellB(F(api), 'Gone', 'nothing is left of the timer: the answer was its ending. The agent has the screen again', '4 · ONE SECOND LATER'),
    cellB(twoUp(api, pastaAgain), '"Again"', 'the same widget runs once more, in place: no second timer', '3B · HOLD LEFT INSTEAD'),
    cellB(ann(dev(stack(P(api, 204, 'top'), P(ring, 34, 'bottom'))), `${flick(70, 186, 'right', 96)}`), '"Not now"', 'a flick to the side on an ask folds it to its strip: still orange, no buttons, and the OS does not open it again by itself. A tap or a step opens it', '3C · A FLICK TO THE SIDE'),
  ])}
${h2('The other kinds: what lives, how it ends, what remains')}
<div class="lives">
${life('An agent session', [
    [spec(api), 'Lives', 'while the session runs. Owner: the agents integration. You may hide it; nobody at the desk can stop it', 'LIVES'],
    [spec(fw), 'Ends as news', 'the same widget turns white with its mark: done, or failed on black with the orange cross', 'ENDS'],
    [spec(fwQuiet), 'Quiet, then gone', 'quiet once you saw it (or after 5 minutes); it leaves 10 minutes after it ended, never while you look at it. As built', 'LEAVES'],
  ])}
${life('A question (an agent\'s, the assistant\'s)', [
    [spec(docsAsk), 'Lives', 'until it has an answer: here, at the terminal, or the asker gives up', 'LIVES'],
    [spec({ ...docsAsk, answered: 1 }), 'Answered', 'got it, one second', 'ENDS'],
    [spec(docsSettled), 'Settles or goes', 'an agent\'s question settles into a quiet check with the chosen option and leaves like an ending (as built); anything else leaves after the second', 'LEAVES'],
  ])}
${life('A reminder that fired', [
    [none('nothing on screen:<br>it waits for its time'), 'Waits', 'a reminder has no widget until it is due', 'LIVES'],
    [spec(trash), 'Is due', 'an ask: "Later" brings it back in 30 minutes, "Done" ends it', 'ENDS'],
    [none('gone after "got it"'), 'Gone', 'proposed: no check card for ten minutes. The answer was the ending', 'LEAVES'],
  ])}
${life('A result (the weather, a count you asked for)', [
    [none('no life:<br>a result is an ending from the start'), 'Nothing runs', 'the assistant looked something up once', 'LIVES'],
    [spec(weather), 'Arrives as news', 'asked again ("and tomorrow?"), the same widget is replaced in place: never a second weather', 'ENDS'],
    [spec(weatherQuiet), 'Quiet, then gone', 'it leaves 10 minutes after it was shown or last replaced; longer only when you asked for that. "Keep this" makes it an app', 'LEAVES'],
  ])}
${life('Something an app keeps showing (unread mail)', [
    [spec(mail), 'Lives', 'for as long as the app shows it. You may hide it', 'LIVES'],
    [spec(mailNews), 'News, in place', 'when its number matters again the same widget is news; a hidden one comes back', 'CHANGES'],
    [spec({ ...mailNews, s: 'calm' }), 'Calm again', 'it never leaves by time. Its app removes it, or you pause the app (the phone, a sentence)', 'STAYS'],
  ])}
${life('A running app (Pomodoro)', [
    [spec(pomo), 'Lives', 'one widget for the whole run. Hold left hides it, hold right stops the app', 'LIVES'],
    [spec(pomoAsk), 'Each phase, in place', 'the same widget asks; "Break" turns it back into a countdown', 'CHANGES'],
    [none('gone when the app stops'), 'Ends with its job', '"Stop" (the option, the hold, a sentence) ends the run and the widget goes with it', 'LEAVES'],
  ])}
</div>
<table class="t" style="width:100%"><tr><th style="width:150px">Kind</th><th>Leaves by itself</th><th>Its owner</th><th>The assistant</th><th>You, on the device</th></tr>
<tr><td><b>agent session</b></td><td>when it ends; silent for 6 h</td><td>ends it</td><td>may hide it</td><td>Hide</td></tr>
<tr><td><b>an ending</b> (done, failed, a settled answer)</td><td>10 min after it ended</td><td>replaces it when the work goes on</td><td>may dismiss it</td><td>Dismiss</td></tr>
<tr><td><b>a question</b></td><td>never while it is open</td><td>withdraws it when answered elsewhere</td><td>its own: withdraws, times out</td><td>answer it; "not now" folds it</td></tr>
<tr><td><b>a running timer</b></td><td>never: it rings</td><td>the Timer app</td><td>stops it with the app's action</td><td>Hide, Stop</td></tr>
<tr><td><b>a timer that rang, a reminder that fired</b></td><td>never: it asks</td><td>removes it after the answer</td><td>removes the reminder</td><td>answer it; "not now"</td></tr>
<tr><td><b>a result</b></td><td>10 min after it was shown or replaced; up to a day if said</td><td>the assistant</td><td>replaces it, dismisses it</td><td>Dismiss</td></tr>
<tr><td><b>an app's standing widget</b></td><td>never</td><td>the app</td><td>pauses the app</td><td>Hide</td></tr>
<tr><td><b>a running app</b></td><td>never</td><td>the app, when its job ends</td><td>stops it with the app's action</td><td>Hide, Stop</td></tr></table>
${rules(
    q('One job, one widget.', 'A job keeps one widget from start to finish. It changes in place: the pane keeps its position, the surface cross-fades, the content morphs (the motion the OS has). An owner never shows a second widget for the ending of the first.'),
    q('An ending is one thing, and it leaves by itself.', 'News in white until you saw it (or 5 minutes), quiet after that, gone 10 minutes after it ended: what the agents already do, for every owner. Never while you look at it.'),
    q('Time only removes what has ended.', 'A running timer, an open question, a session at work stay until their job is over. A question never times out on the screen\'s side.'),
    q('What needs your "Done" asks for it.', 'The owner decides whether its ending needs you (the timer: orange, "Again" / "Done") or is news (an agent that finished: white, a check). Either way it is the same widget, and after your answer nothing remains.'),
    q('For the timer this needs one owner.', 'Today a timer is the assistant\'s countdown plus a reminder: two owners cannot end as one. Proposed: a Timer app beside Reminders, started with "15 minutes" or "until 18:30".'),
  )}`,
};

// ================================================================================================
// 2 · DISMISSING: HIDDEN OR STOPPED
// ================================================================================================
const TWO = [api, pasta];
const apiAlone = F(api);
const comesBack = twoUp(api, ring);
const dismissBoard = {
  file: 'R9Dismiss', title: 'Dismissing: hidden or stopped', over: 'ROUND 9 · WIDGETS · 2 · DISMISSING · THREE OPTIONS', h1: 'Dismissing a widget that is still alive',
  sub: 'Today only what is finished can be sent away (a notice: hold left, or a flick to the side). You want to dismiss any widget. For something that is still running, the question is what the dismissal means: is the job stopped, or only hidden? Three options on the running timer, each as the gesture, the moment after, and the minute its time is up.',
  body: `${LEGEND}
${h2('A · Dismiss stops it')}
${rows3([
    cellB(held(pasta, 'Dismiss', 'l', 'dismiss'), 'Hold left, or flick', 'one word for everything: "Dismiss"', 'A · 1 · THE GESTURE'),
    cellB(apiAlone, 'Gone, and cancelled', 'the owner is told and must end the job. There is no way back: an accidental flick costs the timer', 'A · 2 · RIGHT AFTER'),
    cellB(apiAlone, 'Nothing rings', 'what is not on the screen does not run. Simple, until it is an agent: nothing at the desk can stop one, so its dismissal would be refused or a lie', 'A · 3 · TWELVE MINUTES LATER'),
  ])}
${h2('B · Dismiss hides it')}
${rows3([
    cellB(held(pasta, 'Hide', 'l', 'hide'), 'Hold left, or flick', 'the word says what happens: "Hide" on what is alive, "Dismiss" on what is finished', 'B · 1 · THE GESTURE'),
    cellB(apiAlone, 'Off the screen, still running', 'the owner hears nothing. The timer waits below the screen (R9Shelf); an accident costs nothing', 'B · 2 · RIGHT AFTER'),
    cellB(comesBack, 'It comes back and rings', 'a hidden widget returns the moment it wants you more than when you hid it. A timer set by mistake rings too: to cancel it you have to say so', 'B · 3 · TWELVE MINUTES LATER'),
  ])}
${h2('C · Left hides, right stops · recommended')}
${rows3([
    cellB(held(pasta, 'Stop', 'r', 'stop'), 'Hold right: "Stop"', 'hiding is B, on the left button and the flick. Stopping is its own act on the right button, offered only where the owner can stop the job. No flick stops anything', 'C · 1 · THE OTHER BUTTON'),
    cellB(apiAlone, 'Stopped on purpose', 'the owner ends the job: the Timer app cancels the countdown, Pomodoro ends its run', 'C · 2 · RIGHT AFTER'),
    cellB(apiAlone, 'Nothing rings', 'and had you hidden it instead, it would have come back as in B', 'C · 3 · TWELVE MINUTES LATER'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:150px">What it means for</th><th>A · stops</th><th>B · hides</th><th>C · hides; right stops</th></tr>
<tr><td><b>a running timer</b></td><td>cancelled</td><td>runs on, rings from below the screen</td><td class="yes">Hide keeps it, Stop cancels it</td></tr>
<tr><td><b>an agent at work</b></td><td>cannot be stopped: refused, or it is back at its next report</td><td>hidden until it finishes, fails or asks</td><td class="yes">Hide only; no "Stop" shows, because nothing can stop it</td></tr>
<tr><td><b>a running app</b> (Pomodoro)</td><td>the app stops (as today: a dismissed ask ended the run)</td><td>runs on; its next question comes back</td><td class="yes">Hide, or Stop: the app's own stop</td></tr>
<tr><td><b>a standing widget</b> (unread mail)</td><td>unclear: the app shows it again at its next load</td><td>hidden until it has news</td><td class="yes">Hide only</td></tr>
<tr><td><b>an open question</b></td><td>unanswered: the asker waits or gives up</td><td colspan="2">never hidden: "not now" folds it to an orange strip (below)</td></tr>
<tr><td><b>what is finished</b></td><td colspan="3">gone, in all three: it was over</td></tr>
<tr><td><b>the owner's contract</b></td><td>every owner must treat "dismissed" as "stop"</td><td>none: hiding is the screen's</td><td class="yes">one optional event, <code>stop</code>; a widget says whether it can be stopped</td></tr>
<tr><td><b>an accident costs</b></td><td>the job</td><td>nothing: it is below the screen</td><td class="yes">nothing by touch; a hold of 0.8 s with "Stop" showing</td></tr></table>
${h2('The recommended rules, on each kind of widget')}
${rows3([
    cellB(ann(held(fw, 'Dismiss', 'l', 'dismiss'), flick(60, 214, 'right', 100)), 'Finished: "Dismiss"', 'a notice, an outcome, a result, a settled answer: hold left or flick to the side and it is gone for good. As today. Hold right: nothing', 'WHAT HAS ENDED'),
    cellB(ann(held(api, 'Hide', 'l', 'hide'), flick(60, 214, 'right', 100)), 'Alive: "Hide"', 'hold left or flick to the side: off the screen, the session runs on, it comes back when it finishes or asks. Hold right: nothing shows, an agent cannot be stopped from here', 'WHAT IS ALIVE'),
    cellB(held(pomo, 'Stop', 'r', 'stop'), 'Alive, and it can stop: "Stop"', 'hold right, where the owner offers it (a timer, a running app). From 0.3 s the word shows, at 0.8 s the job ends. Hold left hides it instead', 'WHAT CAN BE STOPPED'),
    cellB(CC2.askFull(docsAsk, ['l', 0.6]), 'A question: the holds answer', 'left is its first option, right its second, as today: so no button dismisses a question, and that is its guard', 'A QUESTION · BUTTONS'),
    cellB(ann(F(docsAsk), flick(60, 214, 'right', 100)), 'A question: "not now"', 'a flick to the side does not answer and does not hide: it folds the question', 'A QUESTION · TOUCH'),
    cellB(dev(stack(P(api, 204, 'top'), P(docsAsk, 34, 'bottom'))), 'Folded', 'its strip, orange, the question badge, no buttons. The OS leaves it folded until it changes. A tap, or a step with right, opens it again. With the buttons: step to another pane and it folds the same way', 'RIGHT AFTER'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:190px">On the widget you look at</th><th>Hold left · flick to the side</th><th>Hold right</th><th>Short presses · tap</th></tr>
<tr><td><b>finished</b></td><td>"Dismiss": gone</td><td>nothing</td><td rowspan="4">navigate, as today: left and right step, the middle button and a tap look closer</td></tr>
<tr><td><b>alive</b></td><td>"Hide": below the screen, runs on</td><td>"Stop", if its owner can stop it; else nothing</td></tr>
<tr><td><b>a question</b></td><td>hold: the first option · flick: folds it</td><td>the second option</td></tr>
<tr><td><b>a widget with two buttons of its own</b></td><td>hold: its first button · flick: as its kind</td><td>its second button</td></tr></table>
${rules(
    q('Recommended: C.', 'A dismissal never ends a job. That keeps the flick harmless (the worst a brush of the glass does is something you can take back, round 7\'s rule), it is honest for agents, and it matches "revisit active widgets that were dismissed". B alone leaves the timer set by mistake: it would ring from below the screen unless you say "cancel the timer". So stopping gets the one hold that is still free, on the right button.'),
    q('How the OS tells finished from alive:', 'a widget that has a time to leave (every notice, every result) is finished; one that stays for as long as its job runs is alive. The same field drives the ageing (R9Pile), so the word of the hold and the clock never disagree.'),
    q('A hidden widget comes back by itself', 'when it wants you more than when you hid it: a timer rings, an agent finishes, fails or asks, a count has news. It arrives as every widget does (the peek, then the split).'),
    q('Why not A:', 'it makes every owner implement "dismissed means stop", it cannot be true for agents, and it turns the cheapest gesture on the glass into the one that cannot be undone.'),
    q('Not drawn: asking each time', '("Stop Pasta?" with Hide and Stop). It is the safest and the slowest: every dismissal becomes a question, on a screen that should ask rarely.'),
    q('On the C6:', 'nothing new moves. A hidden pane leaves as a dismissed one does (it shrinks away where it sits); the word and the mark of the hold are the ones the notice has today, with two more glyphs of 14 units.'),
  )}`,
};

// ================================================================================================
// 3 · CLEAR THE SCREEN
// ================================================================================================
const SIX = dev(stack(P(api, 30, 'top'), P(fwQuiet, 30), P(docsAsk, 80), P(pasta, 30), P(weatherQuiet, 30), P({ ...mail, s: 'calm2' }, 30, 'bottom')));
const keepHolding = dev(`<div class="full">${cross(48, W)}<div style="height:8px"></div><div class="v" style="font-size:28px;line-height:30px">Keep holding to clear the screen</div><div style="height:12px"></div><div style="height:8px;border-radius:4px;background:${GREY};overflow:hidden"><div style="height:8px;width:60%;background:${W};border-radius:4px"></div></div><div style="height:8px"></div><div style="font-size:15px;line-height:20px;font-weight:500;color:${DIM}">Let go to keep the rest</div></div>${holdMark('l', 1, 'dismiss')}`);
const clearBoard = {
  file: 'R9Clear', title: 'Clear the screen', over: 'ROUND 9 · WIDGETS · 3 · DISMISS ALL', h1: 'Clear the screen',
  sub: 'The screen had to be cleared by asking the assistant, several times a day. With the rules of R9Life it should be needed less; when it is, it should be one press and never cost a running job. Three places it could live, then what it does and what it spares.',
  body: `${LEGEND}
${h2('Where it lives')}
${rows3([
    cellB(tiles(NEW, 'clear', 'Clear', v15('5 of 6'), 6), 'A · A tile · recommended', 'in the control centre (hold the middle button, or flick down from the top edge). The tile carries the number of widgets on screen; the line says how many it will take. A tap, or the ring and the middle button', 'A · THE CONTROL CENTRE'),
    cellB(D.pop.speak(SIX, 'Clearing.'), 'B · A sentence only', '"Clear the screen" stays possible in every option: the assistant gets one tool that does what the tile does. Alone it costs a double press, a sentence and the brain\'s seconds, every time', 'B · SPOKEN'),
    cellB(keepHolding, 'C · Keep holding left', 'at 0.8 s the widget you look at goes, held on to 1.6 s the rest follows: the ladder the middle button has. Nothing to find it by, and on a question the hold is an answer', 'C · A LONGER HOLD'),
  ])}
${h2('What it does: the tile, step by step')}
${rows3([
    cellB(SIX, 'Six widgets', 'two agents (one finished and seen), a question, a timer, the weather from earlier, the mail count', '1 · BEFORE'),
    cellB(ann(tiles(NEW, 'sleep', 'Sleep', tm('screen off'), 6), `${press('m', 'hold 0.8 s')}${flick(74, 4, 'down', 26)}`), 'The control centre', 'as built; "Clear" sits where "Speed" was. Left three times (or right three times) puts the ring on it', '2 · HOLD MIDDLE, OR FLICK DOWN'),
    cellB(ann(tiles(NEW, 'clear', 'Clear', v15('5 of 6'), 6), `${finger(57, 144)}${press('m', 'press')}`), 'Clear', '"5 of 6": the question stays. The middle button or a tap on the tile clears and closes the control centre. No "are you sure": nothing it does ends a job', '3 · THE RING ON CLEAR'),
    cellB(F(docsAsk), 'The question stays', 'alone, so full screen. The finished agent and the weather are dismissed; the agent at work, the timer and the mail count are hidden and run on', '4 · AFTER'),
    cellB(R7.frames.e1, 'Answered: the screen is clear', 'the empty state of round 7. The hidden timer will ring; the agent comes back when it is done', '5 · THE QUESTION ANSWERED'),
    cellB(tiles(NEW, 'clear', 'Clear', tm('nothing to clear'), 0), 'Nothing to clear', 'the tile is muted and a press does nothing', 'AN EMPTY SCREEN'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:230px">Clear</th><th>does</th><th>why</th></tr>
<tr><td><b>what is finished</b> (notices, outcomes, results, settled answers)</td><td>dismisses it, read or not</td><td>it was over; you are looking at the screen when you press</td></tr>
<tr><td><b>what is alive</b> (timers, sessions, apps, standing widgets)</td><td>hides it; it runs on and comes back when it wants you</td><td>clearing is not stopping: "clear my screen and stop the app" were two wishes</td></tr>
<tr><td><b>an open question, a timer that rings</b></td><td>spares it</td><td>orange is never cleared away: it still needs you</td></tr>
<tr><td><b>the shrimp overlay, the device's own screens</b></td><td>not touched</td><td>they are not widgets</td></tr></table>
<table class="t" style="width:100%"><tr><th style="width:230px">How</th><th>Buttons</th><th>Touch</th></tr>
<tr><td><b>open the control centre</b></td><td>hold middle 0.8 s</td><td>flick down from the top edge</td></tr>
<tr><td><b>Clear</b></td><td>left or right to the tile (three presses from "Sleep"), then middle</td><td>tap the tile</td></tr>
<tr><td><b>by voice</b></td><td colspan="2">double press, "clear the screen": the assistant's <code>clear</code> tool, the same effect</td></tr></table>
${rules(
    q('Recommended: A, with B kept.', 'The control centre is where the device\'s own acts live, it is one flick and one tap by touch, and a tile can be found without being told. The sentence stays, as one tool call instead of a dismissal per widget.'),
    q('The price: a tile.', 'The six tiles are full. "Speed" (Calm, Normal, Snappy) is set once and gives its place; it moves to the phone\'s page for this shrimp and stays a firmware setting. If Speed must stay on the device, Clear is spoken only until the tiles are redrawn.'),
    q('Why not C:', 'a hold that first takes one widget and then all of them cannot be found, cannot be used on a question (the hold answers it) and has no place when no pane is open.'),
    q('On the C6:', 'one glyph and a number in a tile; the clearing is one new scene, and the panes leave together in the move the OS has.'),
  )}`,
};

// ================================================================================================
// 4 · GETTING THINGS BACK
// ================================================================================================
const BELOW3 = [pasta, pomo, billing];
const shelfRow = (list, point, more = 0) => at('left:30px;top:204px', `<div style="display:grid;grid-template-columns:repeat(6,30px);justify-items:center">${list.map((w, i) => cellOf(ricon(w), i === point)).join('')}${more ? cellOf(plus(more), false) : ''}</div>`);
const NINE = [infra, { ...fwQuiet, name: 'mobile', head: 'Release notes written' }, pasta, pomo, billing, web, mail, { ...web, name: 'search', head: 'Indexing the new docs' }, { ...web, name: 'ci', head: 'Running the nightly build' }, { ...web, name: 'hub', head: 'Porting the layout tests' }, { ...mail, kind: 'reminder', name: 'Trash out', value: '19:00', unit: undefined }];
const shelfBoard = {
  file: 'R9Shelf', title: 'Getting things back', over: 'ROUND 9 · WIDGETS · 4 · GETTING THINGS BACK', h1: 'Where hidden widgets go',
  sub: 'A widget you hid is still alive, and so is one the screen has no room for (today it waits unseen, counted but not drawn). Both need one small place where you can find them again, on a 240 square with three buttons and touch. Three places on the device, and the phone.',
  body: `${LEGEND}
${h2('Three places')}
${rows3([
    cellB(shelf(BELOW3, 0), 'A · Below the stack · recommended', 'the stack goes on below the screen. One step past the last pane shows what is there: the decided grid, "Hero and roster", with widgets as its entities. Nothing is drawn while you are not there', 'A · THE SHELF'),
    cellB(tiles(OLD, null, 'Pasta', v15('12:40'), 0, shelfRow(BELOW3, 0)), 'B · Behind the control centre', 'a row under the tiles; the ring walks on into it and the line names the widget. No new screen, but the control centre is full to the edge, and it is the device\'s own: it would have to learn the hub\'s widgets', 'B · A ROW UNDER THE TILES'),
    cellB(dev(stack(P(api, 119, 'top'), P({ ...mail, s: 'calm2' }, 85), shelfStrip(BELOW3, 0, 32))), 'C · A strip that stays', 'the roster as a last row, always there. Honest, and never calm: a cleared screen still shows a row of icons, and hiding one widget only swaps its strip for an icon', 'C · ALWAYS ON SCREEN'),
  ])}
${h2('A · The shelf, step by step')}
${rows3([
    cellB(ann(twoUp(api, mail), `${press('r', 'right ×3')}${flick(196, 216, 'up', 60)}`), 'At rest: nothing shows', 'two widgets on screen, three hidden. Right opens the first pane, then the second; one more step (or a flick up on the last pane) goes below', '1 · THE SCREEN'),
    cellB(shelf(BELOW3, 0), 'The shelf', 'the pointed widget is the hero, in its half form; under it every widget below the screen as its kind icon with its badge, sorted by attention. The bar marks the hero', '2 · ONE STEP PAST THE LAST PANE'),
    cellB(ann(shelf(BELOW3, 1), `${press('r', 'right')}${finger(75, 161, 34)}`), 'Step along the roster', 'right and left move the bar; a tap on an icon moves it there (the nearest icon wins). Past the last icon: back to the even split. Left from the first: up to the last pane', '3 · RIGHT, OR TAP AN ICON'),
    cellB(ann(fullDots([api, mail, pomo], 2, null), `${press('m', 'middle')}`), 'Middle brings it back', 'the pointed widget is on the screen again, full screen, as the middle button does everywhere; so does a tap on the hero', '4 · MIDDLE, OR TAP THE HERO'),
    cellB(dev(stack(P(api, 78.67, 'top'), P({ ...mail, s: 'calm' }, 78.67), P(pomo, 78.67, 'bottom'))), 'It has its pane again', 'middle once more: the stack, with the widget in it. To put it away again, hold left', '5 · MIDDLE AGAIN'),
    cellB(shelf(NINE, 0, 4), 'More than fit: "+N"', 'two roster rows of six: eleven icons and "+4" for the end of the order (three rows with a smaller hero from eighteen). Failed first, then done, then at work, then calm, as decided for the grid', 'FIFTEEN BELOW'),
  ])}
${h2('What the screen shows of it')}
${rows3([
    cellB(twoUp(api, mail), 'What you hid: no mark', 'you put it there and it comes back when it matters, so the screen stays as calm as you made it', 'UP TO SIX WIDGETS'),
    cellB(dev(stack(P(api, 30, 'top'), P(fw, 30), P(docsAsk, 80), P(pasta, 30), P({ ...web, s: 'work' }, 30), shelfStrip([pomo, billing, mail, weatherQuiet], 0, 30, CALM2))), 'What has no room: "the rest"', 'from the seventh widget the sixth row is the roster: five rows, then the icons of everything below, "+N" when they do not fit. A tap or a step on it opens the shelf', 'A FULL SCREEN'),
    cellB(comesBack, 'It comes back by itself', 'a hidden timer rings, a hidden agent finishes or asks: it arrives as every widget does and has its pane again', 'WHEN IT WANTS YOU'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:230px">On the shelf</th><th>Buttons</th><th>Touch</th></tr>
<tr><td><b>get there</b></td><td>right, one step past the last pane (in full screen: past the last widget). Left from the even split still opens the last pane: the shelf is only ever below</td><td>flick up on the last pane; tap the roster strip of a full screen</td></tr>
<tr><td><b>choose a widget</b></td><td>right and left move the bar</td><td>tap an icon; flick up or down</td></tr>
<tr><td><b>bring it back</b></td><td>middle: full screen; middle again: the stack</td><td>tap the hero</td></tr>
<tr><td><b>send it away from there</b></td><td>hold left on a finished one: "Dismiss"; hold right on one that can stop: "Stop"</td><td>flick to the side: dismisses a finished one</td></tr>
<tr><td><b>leave</b></td><td>right past the last icon, left from the first</td><td>flick down on the first</td></tr></table>
${rules(
    q('Recommended: A.', 'It needs no new place in the head: the stack already runs downwards, right already means "the next one", and the screen is simply the top of the pile. It costs nothing while you are not there, and it gives the grid the user picked a first use.'),
    q('One shelf for two reasons.', 'A widget you hid and one that found no room sit in the same roster, in the order of attention. The difference is who comes back: one that found no room returns as soon as a place is free, one you hid only when it wants you more, or when you fetch it.'),
    q('No questions down there.', 'An open question is never hidden (it folds, R9Dismiss) and never loses its place to a newcomer, so nothing orange waits out of sight.'),
    q('The phone (D):', 'the full list, also of what has already left, belongs there, and it works with any of the three. Alone it would mean taking the phone out for a timer you hid a minute ago.'),
    q('On the C6:', 'the shelf is one text block and up to eighteen icons, less than an accordion of six; stepping onto it is the move to full screen the OS has. The roster strip is five icons and a number.'),
  )}`,
};

// ================================================================================================
// 5 · PILING UP
// ================================================================================================
const TODAY6 = dev(stack(P(weatherQuiet, 30, 'top'), P({ ...weatherQuiet, s: 'calm2', head: '4° and clear', time: ['3m'] }, 30), P(pastaZero, 30), P({ ...remDone, s: 'calm2', time: ['2m'] }, 30), P(pomo, 80), P({ ...mail, s: 'calm' }, 30, 'bottom')));
const pileBoard = {
  file: 'R9Pile', title: 'Piling up', over: 'ROUND 9 · WIDGETS · 5 · LIMITS AND AGEING', h1: 'Piling up',
  sub: 'Most of what piled up was already over: an answer from an hour ago, a countdown at zero, the check of a reminder. So the first answer to piling up is ageing, not a smaller limit. Then: how many panes, who gives way first, and how this meets the grid "Hero and roster".',
  body: `${h2('The same afternoon, twice')}
${rows3([
    cellB(TODAY6, 'Today', 'the weather, the weather again for tomorrow, a countdown at zero, its reminder\'s check, Pomodoro, the mail count. Four of six are over; a seventh widget would wait unseen', 'AS BUILT'),
    cellB(twoUp(pomo, { ...mail, s: 'calm' }), 'With the rules', 'the second weather replaced the first and both aged out; the timer left with its "Done". What is left is what is alive', 'PROPOSED · THE SAME MOMENT'),
    cellB(dev(stack(P(pomo, 78.67, 'top'), P({ ...mail, s: 'calm' }, 78.67), P(weatherNext, 78.67, 'bottom'))), 'And a minute after an answer', 'a result is news, then quiet, then gone: one more pane for ten minutes', 'PROPOSED · A RESULT ARRIVES'),
  ])}
${h2('Ageing: when each kind leaves by itself')}
<div class="tl">
${tl('agent that finished', [[5, 'w', 'news · until seen, 5 min at most'], [5, '', 'quiet'], [3, 'x', 'gone at 10 min']])}
${tl('a result', [[5, 'w', 'news · until seen, 5 min at most'], [5, '', 'quiet'], [3, 'x', '10 min after shown']])}
${tl('an answered question', [[1, 'o', '1 s'], [9, '', 'an agent\'s: settled, quiet · any other: gone'], [3, 'x', 'gone at 10 min']])}
${tl('a timer', [[6, '', 'runs: as long as its job'], [4, 'o', 'rings until answered'], [3, 'x', 'gone 1 s after "Done"']])}
${tl('a session, an app', [[10, 'g', 'alive: as long as its job · an agent silent for 6 h goes'], [3, 'x', 'gone with its job']])}
${tl('an open question', [[13, 'o', 'until it is answered or its asker gives up: the screen never times it out']])}
</div>
${h2('Limits: how many panes, and who gives way')}
${rows3([
    cellB(dev(stack(P(api, 58.5, 'top'), P(fw, 58.5), P(pasta, 58.5), P({ ...mail, s: 'calm2' }, 58.5, 'bottom'))), 'Up to four: equal panes', 'as built', 'FOUR'),
    cellB(dev(stack(P(api, 30, 'top'), P(fw, 30), P(docsAsk, 80), P(pasta, 30), P({ ...web, s: 'work' }, 30), P({ ...mail, s: 'calm' }, 30, 'bottom'))), 'Five and six: the accordion', 'one open pane and strips, as built; an open question keeps its third', 'SIX'),
    cellB(dev(stack(P(api, 30, 'top'), P(fw, 30), P(docsAsk, 80), P(pasta, 30), P({ ...web, s: 'work' }, 30), shelfStrip([pomo, billing, mail, weatherQuiet], 0, 30, CALM2))), 'Seven and more: five and the roster', 'new: the sixth row shows the rest as icons instead of hiding it. Six rows stay the limit', 'TEN'),
  ])}
<table class="t" style="width:100%"><tr><th style="width:60px">Goes below</th><th style="width:250px">Who</th><th>Why</th></tr>
<tr><td><b>first</b></td><td>quiet endings (a finished agent you saw, an old result)</td><td>they leave within ten minutes anyway</td></tr>
<tr><td><b>then</b></td><td>calm standing widgets (a count, a clock), the oldest first</td><td>nothing happens to them while they are away</td></tr>
<tr><td><b>then</b></td><td>widgets at work, the oldest first</td><td>they come back the moment they finish or ask</td></tr>
<tr><td><b>last</b></td><td>news you have not seen</td><td>only for something that needs you</td></tr>
<tr><td><b>never</b></td><td>an open question, the widget you look at, the open pane</td><td>as built</td></tr></table>
${h2('The grid, Hero and roster: what the shelf takes, what must change')}
<table class="t" style="width:100%"><tr><th style="width:190px">In the grid as decided</th><th>For the shelf</th></tr>
<tr><td><b>hero and roster, icons of 22, six to a row</b></td><td>the same, unchanged</td></tr>
<tr><td><b>sorted by attention, "+N" last</b></td><td>the same order; no asks in it, because a question never goes below</td></tr>
<tr><td><b>left and right step the bar and fall through at the ends</b></td><td>the same; the shelf is entered from above only</td></tr>
<tr><td><b>middle opens the entity full screen</b></td><td>the same press: here it also gives the widget its pane back</td></tr>
<tr><td><b>entities are one integration's items</b></td><td class="yes">changes: an entity may be a whole widget of any kind; the hero is that widget's own half form (a timer shows its time)</td></tr>
<tr><td><b>one to three: rows with state shrimps</b></td><td class="yes">changes: hero and roster from the first widget, so the bar is always there to step</td></tr>
<tr><td><b>below a half: a count and badges</b></td><td class="yes">adds: the roster as a strip, five icons and "+N" (the sixth row of a full screen)</td></tr></table>
${rules(
    q('Ageing first, the grid second.', 'The rules of R9Life and R9Dismiss stand without the grid, and they are what empties the screen: build them first (a hidden widget then comes back by itself, by a sentence, or from the phone). The shelf is the grid\'s first and smallest use; build the roster once and the agents\' grid gets it for free.'),
    q('The limit stays six rows.', 'Nothing gets smaller. What changes is that the seventh widget is no longer invisible.'),
    q('The hub keeps the clocks,', 'not the model: a result leaves without a model call (principle 4), and the device only draws what it is sent.'),
  )}`,
};

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R9_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const R9CSS = `
.leg{display:flex;gap:8px 22px;align-items:center;flex-wrap:wrap;font:400 13px/18px Inter,sans-serif;color:#3a3a3a}
.lg{display:inline-block;width:14px;height:14px;box-sizing:border-box;vertical-align:-2px;margin-right:6px}
table.t td{vertical-align:top}
code{font:500 12px/18px ui-monospace,Menlo,monospace;color:#111}
.lives{display:flex;flex-direction:column;gap:30px}
.lf{display:flex;flex-direction:column;gap:12px}
.lf h3{font:600 16px/22px 'Space Grotesk',sans-serif;color:#111;margin:0;padding:0 20px}
.lc{display:flex;flex-direction:column;gap:8px;width:240px}
.lc .cap{margin-top:2px}
.gone{width:240px;box-sizing:border-box;border:2px dashed #b4b4b1;border-radius:14px;display:flex;align-items:center;justify-content:center;text-align:center;font:500 13px/18px Inter,sans-serif;color:#5a5a5a;padding:0 20px}
.tl{display:flex;flex-direction:column;gap:8px;padding:0 20px}
.tlr{display:flex;align-items:center;gap:14px}
.tll{width:132px;flex:none;font:600 12px/16px Inter,sans-serif;color:#111}
.tlb{flex:1;display:flex;gap:2px;min-width:0}
.tls{height:36px;min-width:0;box-sizing:border-box;border-radius:5px;display:flex;align-items:center;justify-content:center;text-align:center;white-space:nowrap;overflow:hidden;font:600 11px/13px Inter,sans-serif;background:#111;color:#F4EFE8;padding:0 6px}
.tls.o{background:#FF6A3D;color:#000}
.tls.w{background:#F4EFE8;color:#111;box-shadow:inset 0 0 0 1px #bdbdbd}
.tls.g{background:#2A2826;color:#F4EFE8}
.tls.x{background:transparent;color:#5a5a5a;box-shadow:inset 0 0 0 1px #c4c4c2}`;
const HEIGHTS = { R9Life: 4331, R9Dismiss: 3885, R9Clear: 2490, R9Shelf: 2938, R9Pile: 2522 };
if (process.env.R9_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R9_HEIGHTS));
const all = [lifeBoard, dismissBoard, clearBoard, shelfBoard, pileBoard];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, 920, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, `${B.CSS}${R9CSS}`);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}
