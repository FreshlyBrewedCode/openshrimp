// Writes the boards of round 11 into boards/: R11*.dc.html. The phone app becomes useful (epic
// #182): its shape (R11Shape), the conversation (R11Talk, R11Morph, R11TalkEdge), a thing the assistant sent
// (R11Sent), settings (R11Settings), a connection set up from the phone (R11Connect), apps and
// what the shrimps showed lately (R11Apps), a desktop window (R11Desktop), dark (R11Dark) and two
// screens at a phone's real size (R11TrueHome, R11TrueTalk). The screens are in r11-phone.cjs, in
// round 6's language; the shrimp's own frames come from r6r-ember.cjs. See round-11-phone.md.
// Usage: node r11-boards.cjs   (R11_HEIGHTS='{"R11Talk":4000}' overrides heights while measuring)
const fs = require('fs'), path = require('path');
const P = require('./r11-phone.cjs');
const R = require('./r6r-ember.cjs');
const OUT = path.join(__dirname, 'boards');
const { phone, win, home, talk, said, err, waves, dots, strip, act, back, close, board: kb, talkKey, shr, pane, col, seg, Q1, Q2, HUB, O, K, W, ic } = P;

const Z = 0.68, CW = Math.round(390 * Z);
const FONTS = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=Roboto+Mono:wght@400;500&amp;family=Space+Grotesk:wght@400;500;600;700&amp;display=block';
const CSS = `
body{margin:0}
${P.css}
.phz{zoom:${Z};width:390px;height:844px}
.wz{zoom:.66;width:1280px;height:800px;border-radius:14px;overflow:hidden;box-shadow:0 0 0 1.5px #111}
.cell{display:flex;flex-direction:column;gap:14px}
.cap{font:600 14px/19px Inter,sans-serif;color:#161616}
.cap span{font-weight:400;color:#4f4f4f}
.tag{font:700 12px/16px Inter,sans-serif;letter-spacing:0.06em;color:#B23A0A;min-height:16px}
.sec{font:600 23px/28px 'Space Grotesk',sans-serif;color:#111;margin:14px 0 0}
.grid{display:grid;gap:34px 0;justify-content:space-between}
.q{font:400 15px/22px Inter,sans-serif;color:#333;margin:0;max-width:860px}
.q b{color:#111;font-weight:600}
.dev{display:flex;justify-content:center;padding:6px 0}
table.m{border-collapse:collapse;font:400 14px/20px Inter,sans-serif;color:#333;width:100%}
table.m td,table.m th{border-top:1px solid #c9c9c6;padding:7px 12px 7px 0;text-align:left;vertical-align:top}
table.m th{font-weight:600;color:#111;border-top:0}
table.m b{color:#111;font-weight:600}`;
const doc = (title, w, h, bg, pad, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link href="${FONTS}" rel="stylesheet">
<style>
${CSS}${pad ? '' : '\n.ph{border-radius:0;box-shadow:none}'}
</style>
</helmet>
<div style="width: ${w}px; height: ${h}px; box-sizing: border-box; padding: ${pad}px; background: ${bg}; font-family: Inter, sans-serif"><div id="b" style="display: flex; flex-direction: column; gap: 26px">
${body}
</div></div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"accent":{"editor":"color","default":"#FF6A3D","options":["#FF6A3D"]},"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return { accent: this.props.accent ?? '#FF6A3D' };
}
}
</script>
</body>
</html>
`;
const HEIGHTS = /*H*/{ R11Apps: 1635, R11Connect: 3969, R11Dark: 2268, R11Desktop: 3946, R11Morph: 1553, R11Sent: 3497, R11Settings: 4576, R11Shape: 2017, R11TalkEdge: 3320, R11Talk: 3898 }/*H*/;
if (process.env.R11_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R11_HEIGHTS));
const cell = (html, tag, bold, rest) => `<div class="cell" style="width:${CW}px"><div class="tag">${tag}</div><div class="phz">${html}</div><div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const dcell = (html, tag, bold, rest) => `<div class="cell" style="width:${CW}px"><div class="tag">${tag}</div><div class="dev">${html}</div><div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const wcell = (html, tag, bold, rest) => `<div class="cell"><div class="tag">${tag}</div><div class="wz">${html}</div><div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const grid = (cells, n = 3) => { const c = [...cells]; while (c.length % n) c.push(`<div style="width:${CW}px"></div>`); return `<div class="grid" style="grid-template-columns:repeat(${n},${CW}px)">${c.join('\n')}</div>`; };
const sec = (t) => `<div class="sec">${t}</div>`;
const notes = (...l) => `<div style="display:flex;flex-direction:column;gap:10px">${l.map(([a, b]) => `<p class="q"><b>${a}:</b> ${b}</p>`).join('')}</div>`;
const table = (head, rows) => `<table class="m"><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td>${i ? c : `<b>${c}</b>`}</td>`).join('')}</tr>`).join('')}</table>`;
const BOARDS = [];
const add = (file, over, h1, sub, blocks, w = 920) => BOARDS.push({ file, w, html: (h) => doc(`Round 11 ${h1}`, w, h, '#E8E8E6', 44, `<div><div style="font-size: 13px; font-weight: 600; letter-spacing: 0.08em; color: #B23A0A">ROUND 11 · THE PHONE APP · ${over}</div>
<h1 style="margin: 4px 0 6px; font-family: 'Space Grotesk', sans-serif; font-weight: 600; font-size: 40px; line-height: 44px; color: #111">${h1}</h1>
<p style="margin: 0; font-size: 17px; line-height: 24px; color: #444; max-width: 860px">${sub}</p></div>\n${blocks.join('\n')}`) });

// ---- 1 · the shape ------------------------------------------------------------------------------
const EGGS = [P.tm('9:20', 'at Desk'), P.me('How long do soft eggs take?'), P.it('Six minutes. Timer set.')];
// B: the app opens on the shrimp, ready to listen; the stack is one step away.
const front = (o = {}) => ({
  kind: 'home', name: HUB, right: 'Connected',
  stage: `<div class="stage"><div style="height:22px;flex:none"></div>${o.top ?? ''}<div style="flex:1"></div><div class="bub">${o.bub}</div>${shr()}</div>`,
  strip: strip(`<div class="key">${ic('stack', 25, 'var(--fg)', 2.4)}</div>`, talkKey(o.key), kb),
});
const wide = (h) => `<div style="align-self:stretch">${h}</div>`;
const LISTEN = (o = {}) => talk({ right: 'Listening', bub: waves, quiet: true, key: 'Tap to send', ...o });
add('R11Shape', '1 · ITS SHAPE', 'Where the talking lives', 'Two honest shapes, on the same four moments; A is decided. Both keep Ember, the orange pane for a question, and no tab bar. They differ in one thing: what the app opens on.', [
  sec('A · The stack, with a key to talk · decided'),
  grid([
    cell(phone(false, home()), 'A · NOTHING HAPPENS', 'Home as today, plus two things', 'a wide key with the shrimp at the bottom, and “Sent to you”. The order never changes'),
    cell(phone(false, home({ ask: {} })), 'A · A QUESTION WAITS', 'The orange pane on top', 'as decided. It opens the question; it has no Yes of its own'),
    cell(phone(false, home({ news: true })), 'A · SOMETHING WAS SENT', 'Its row grows where it stands', 'two ink lines mean news, as in round 10. Nothing else moves'),
    cell(phone(false, LISTEN({ said: EGGS.join('') })), 'A · YOU TALK', 'The conversation comes up', 'after one tap on the key. Closing it leads back to where you were'),
  ], 4),
  sec('B · The shrimp first'),
  grid([
    cell(phone(false, front({ bub: 'Nothing needs you.' })), 'B · NOTHING HAPPENS', 'The app opens on the shrimp', 'everything else is behind the key on the left'),
    cell(phone(false, front({ bub: 'Robin’s mail waits<br>for your Yes.', top: wide(P.askPane()) })), 'B · A QUESTION WAITS', 'The same orange pane', 'and the shrimp says it too: one thing twice'),
    cell(phone(false, front({ bub: 'I sent you<br>the report.', top: wide(pane('news', `${P.icon('sheet')}${col('<div class="lab">SENT TO YOU · 1 NEW</div>', `<div class="n2" style="margin-top:4px">${P.REPORT}</div>`)}${P.chev}`, 'min-height:96px')) })), 'B · SOMETHING WAS SENT', 'A pane above the shrimp', 'a second one, and the shrimp has no room left'),
    cell(phone(false, LISTEN({ said: EGGS.join('') })), 'B · YOU TALK', 'The same conversation', 'no step in between: this is its one gain'),
  ], 4),
  notes(
    ['Why A', 'you mostly open the app because something waits: a question, a report, a setting. A shows that at once, and talking is one tap away in the same second. B puts a second shrimp in your pocket, which pulls the eye from the one on the desk, hides the shrimps’ screens and the state behind a key, and grows badly: every new thing must squeeze in above the shrimp.'],
    ['What B does better', 'it feels alive, and it says “talk to me” without a word. A keeps that for the moment you talk: then the shrimp rises out of its key.'],
    ['Not drawn', 'a place “Chat” in the list, or tabs. That would make it a chat app, and tabs were turned down in round 6.'],
    ['Left out on purpose', 'a feed of everything, a copy of the widgets to arrange, unread counts on the icon, a search. The app stays the place for what the small screen cannot hold.'],
  ),
], 1240);

// ---- 2 · the conversation -----------------------------------------------------------------------
const A1 = 'Yes, from five.<br>Robin asked about<br>dinner at seven.', flat = (t) => t.replaceAll('<br>', ' ');
const desk = (n) => (P.MY[n] ? P.mini(268, ...P.MY[n]()) : R.device(n));
const RAIN = [P.tm('8:12'), P.me('Do I need an umbrella?'), P.it('From four. Take the train.')];
const FREE = [P.tm('9:40'), P.me(Q1), P.it(flat(A1))];
const MAIL = [P.tm('9:41'), P.me(Q2), P.ev('You said Yes to the mail')], SENT = 'Sent. Dinner with Robin, Friday at seven.';
const rest = (...l) => talk({ noShrimp: true, chip: 'Earlier', said: l.flat().join('') });
const day = (cls, d, n, what) => pane(cls, `${col(`<div class="n2">${d}</div>`, `<div class="d">${n} · ${what}</div>`)}${P.chev}`, 'min-height:80px');
add('R11Talk', '2 · TALKING', 'You tap, you speak, it answers', 'The device’s conversation at phone size: the shrimp comes up, one bubble at a time, short answers. Behind it stands the day’s history.', [
  sec('One conversation, start to end'),
  grid([
    cell(phone(false, home()), '1 · HOME', 'One key, with the shrimp', 'tap it. Nothing is held'),
    cell(phone(false, talk({ right: 'Listening', said: EGGS.join(''), bub: P.micPill, quiet: true, key: 'Tap to send' })), '2 · IT COMES UP', 'The key became the pill', 'a microphone, as on the device. Behind it the last exchange, here one at the desk'),
    cell(phone(false, LISTEN({ said: EGGS.join('') })), '3 · YOU SPEAK', 'The waves', 'tap again to send: the pill, the shrimp or the words below. The cross sends nothing'),
    cell(phone(false, talk({ right: 'Thinking', said: said(Q1), bub: dots, quiet: true, key: '' })), '4 · IT THINKS', 'Your message goes to the top', 'so a mistake shows before the answer does. Tap it to fix it'),
    cell(phone(false, talk({ said: said(Q1), bub: A1, chip: 'Earlier' })), '5 · THE ANSWER', 'First the bubble', 'short, and for as long as on the device'),
    cell(phone(false, rest(said(Q1, P.it(flat(A1))))), '6 · THEN THE HISTORY', 'It stands under your message', 'the shrimp is back in its key, and the screen is free to read'),
    cell(phone(false, LISTEN({ said: FREE.join('') })), '7 · YOU GO ON', 'Tap again', 'its last words stay in view while you answer'),
    cell(phone(false, P.askScreen(false)), '8 · IT NEEDS YOUR YES', 'The question as decided', 'the whole screen orange, every detail, No and Yes. For the first 0.4 s the keys do nothing'),
    cell(phone(false, talk({ said: MAIL.join(''), bub: SENT.replace('with ', 'with<br>'), chip: 'Earlier' })), '9 · DONE', 'It says what it did', 'and one line keeps what you said Yes to'),
    cell(phone(false, rest(RAIN, EGGS, FREE, MAIL, P.it(SENT))), '10 · SCROLLED UP', 'The whole day', 'a time before each exchange, and the shrimp’s name if it was said there. Sending takes you down again'),
    cell(phone(false, { kind: 'agent', name: 'Your shrimp', head: 'Earlier', body: day('alt', 'Yesterday', '6 talks', 'trains, the dentist, a timer') + day('', 'Monday', '2 talks', 'the plumber, a reminder') + day('alt', 'Sunday', '11 talks', 'recipes, packing for the mountains') + day('', 'Friday 11 December', '4 talks', 'the weekend plan'), strip: P.acts() }), '11 · “EARLIER”', 'The days before', 'a day without a talk is not listed'),
    cell(phone(false, { kind: 'agent', name: 'Earlier', right: '2 talks', head: 'Monday', body: `<div class="hist">${[P.tm('8:05', 'at Desk'), P.me('When does the plumber come?'), P.it('Between ten and twelve.'), P.tm('18:30'), P.me('Remind me to pay them on Friday.'), P.it('Friday at nine.')].join('')}</div>`, strip: P.acts() }), '12 · ONE DAY', 'To read', 'nothing is added to it: the key to talk is not here'),
  ]),
  sec('What the shrimp on the desk shows meanwhile'),
  grid([
    dcell(desk('pasta'), 'WHILE YOU TALK (2 TO 7)', 'Nothing of it', 'the phone is a device of its own. A talk on it stays on it, as a talk at one shrimp stays off the other'),
    dcell(desk('pasta'), 'WHILE THE PHONE ASKS (8)', 'Still nothing', 'you asked on the phone, so the phone asks. If you close the app with the question open, the shrimp takes it over'),
    dcell(desk('robin'), 'AFTER “REMIND ME AT SIX”', 'What it made', 'a widget lands on the desk as always, whoever asked for it'),
  ]),
  notes(
    ['Which shrimp hears it', 'none. The phone counts as a shrimp with a bigger screen: one assistant, one memory of the day, and the answer comes back where you spoke. So you can start at the desk and go on outside.'],
    ['What the history holds', 'the whole session of the day, the talks at the shrimps too. It is for finding again what was said; the answers do not get longer for it.'],
    ['One at a time', 'if someone is talking at the desk, the phone says so and waits (next board).'],
    ['Why the shrimp comes up here', 'round 6 keeps it off the phone except for special moments. Being spoken to is one. It comes out of the key and goes back into it.'],
    ['Why the same short answers', 'an answer too long for a bubble becomes a thing it sends you (board 3), so the history stays a row of short lines.'],
  ),
]);

const MZ = 0.47, mcell = (html, tag, bold, rest) => `<div class="cell" style="width:${Math.round(390 * MZ)}px"><div class="tag">${tag}</div><div style="zoom:${MZ};width:390px;height:844px">${html}</div><div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const typing = (right, hist, text) => talk({ kb: true, noShrimp: true, right, said: hist, after: `<div class="field" style="align-self:stretch;margin:0 24px 12px;flex:none">${text}</div>`, strip: `<div class="strip" style="padding-bottom:12px">${close}<div class="key">${P.icon('agent', 28)}</div><div class="sp"></div>${act('Send')}</div>` });
const row6 = (cells) => `<div style="display:flex;justify-content:space-between">${cells.join('\n')}</div>`;
const fl = (bottom, h) => `<div class="float" style="bottom:${bottom}px">${h}</div>`;
const gap = strip('<div style="height:60px"></div>');
const blob = (w, h, inner) => `<div style="width:${w}px;height:${h}px;border-radius:32px;background:var(--inv);display:flex;align-items:center;justify-content:center;position:relative">${inner}</div>`;
const shrimpIn = P.icon('agent', 34, 'var(--oninv)', 'var(--inv)');
add('R11Morph', '2 · TALKING, THE TWO MOVEMENTS', 'Out of the key, into the history', 'The same key and the same pill, not two things that swap. Times are proposals for the build. With reduced motion each step simply cuts.', [
  sec('The key becomes the pill'),
  row6([
    mcell(phone(false, home()), '0 MS', 'You tap', 'the key answers at once'),
    mcell(phone(false, { ...home(), faintBody: 0.45, strip: gap, float: fl(72, blob(236, 62, shrimpIn)) }), '80 MS', 'It lifts off', 'it gets narrower as it rises; Home steps back'),
    mcell(phone(false, talk({ faint: 0.5, said: EGGS.join(''), show: 0.3, key: '', float: fl(176, blob(168, 80, `<div style="opacity:.35;position:absolute">${shrimpIn}</div><div style="opacity:.65">${P.icon('mic', 34, 'var(--oninv)')}</div>`)) })), '200 MS', 'The shrimp follows', 'it comes up under the key; its picture gives way to the microphone'),
    mcell(phone(false, talk({ said: EGGS.join(''), bub: P.micPill, quiet: true, key: 'Tap to send' })), '320 MS', 'The pill', 'it listens from here on, not before'),
    mcell(phone(false, LISTEN({ said: EGGS.join('') })), 'YOU SPEAK', 'The waves', 'they grow out of the microphone, as on the device'),
    mcell(phone(false, typing('', EGGS.join(''), '<i></i>')), 'OR THE KEYBOARD', 'The pill goes away', 'the shrimp sinks with it, the field comes up'),
  ]),
  sec('The bubble moves into the history'),
  row6([
    mcell(phone(false, talk({ said: said(Q1), bub: dots, quiet: true, key: '' })), 'SENT', 'Your message is on top', 'what came before has scrolled up'),
    mcell(phone(false, talk({ said: said(Q1), bub: A1 })), 'THE ANSWER', 'In the bubble', 'a second, plus 70 ms a character: here about 4 s'),
    mcell(phone(false, talk({ said: said(Q1), show: 0.3, key: '', float: `<div style="position:absolute;z-index:5;left:46px;top:330px"><div class="bub quiet" style="margin:0;font-size:21px;line-height:26px;padding:14px 20px;opacity:.6">${A1}</div></div>` })), 'ITS TIME IS OVER', 'It travels up', 'it loses its tail and its black; the shrimp sinks. 240 ms'),
    mcell(phone(false, rest(said(Q1, P.it(flat(A1))))), 'IN THE HISTORY', 'Under your message', 'the shrimp is in its key again'),
    mcell(phone(false, LISTEN({ said: said(Q1, P.it(flat(A1))) })), 'YOU TAP AGAIN', 'Nothing jumps', 'the history stays where it is while you speak'),
    mcell(phone(false, talk({ said: P.tm('9:42') + P.me(Q2), bub: dots, quiet: true, key: '' })), 'SENT AGAIN', 'The new one takes the top', 'the first exchange is one flick above'),
  ]),
  notes(
    ['A tap too early', 'a second tap in the first 320 ms closes it again and sends nothing.'],
    ['Nothing said', 'the microphone pales after 6 s and goes back into the key after 8 s, as on the device.'],
    ['You scrolled up', 'a new answer does not pull you down. It shows as the bubble, and then waits below.'],
    ['You tap during the bubble', 'it goes into the history at once and the pill is there.'],
  ),
], 1240);

const under = (h) => `<div style="align-self:stretch;margin-bottom:22px">${h}</div>`;
add('R11TalkEdge', '2 · TALKING, WHEN IT DOES NOT WORK', 'Misheard, typed, not allowed, away', 'Every one of these says what happened and what to do. Typing is always there, one quiet key on the right, and never the first thing you see.', [
  sec('It heard you wrong, or you would rather type'),
  grid([
    cell(phone(false, talk({ right: 'Thinking', said: said('Remind me to call the <u style="text-decoration-thickness:2px;text-underline-offset:4px">density</u> at nine.'), bub: dots, quiet: true, key: '' })), 'MISHEARD', 'You see it at once', '“density” should be “dentist”. Tap your message: it stops thinking'),
    cell(phone(false, typing('Fix it', P.tm('9:41') + P.me('Remind me to call the density at nine.').replace('class="me"', 'class="me" style="opacity:.45"'), 'Remind me to call the dentist<i></i> at nine.')), 'YOU FIX IT', 'Change the word, send', 'the new message takes the place of the pale one. If it had answered, it is told you meant something else'),
    cell(phone(false, typing('', FREE.join(''), 'Is the parcel here yet?<i></i>')), 'TYPING', 'The pill goes away', 'in a meeting, or at night. The shrimp’s key on the left goes back to speaking; the answer comes as the same bubble'),
  ]),
  sec('The microphone'),
  grid([
    cell(phone(false, talk({ bub: 'May I use the<br>microphone? Only after<br>you tap the key.', strip: strip(act('Type instead', 'line'), '<div class="sp"></div>', act('Allow')) })), 'THE FIRST TIME', 'It asks before the phone does', '“Allow” brings the phone’s own question. Sound goes to your hub and nowhere else'),
    cell(phone(false, { kind: 'agent', name: 'Your shrimp', right: '', head: 'It can’t hear you', sub: 'The microphone is off for OpenShrimp on this phone.', body: pane('alt', col('<div class="lab">TO TURN IT ON</div>', '<div class="p" style="margin-top:6px">In the phone’s settings, open Apps, then OpenShrimp, and allow the microphone.</div>')) + pane('', col('<div class="d">Typing works without it. Answers are the same.</div>')), strip: P.acts(act('Type instead')) }), 'YOU SAID NO ONCE', 'Where to change it', 'the words follow the phone or browser you use. The action is what works now'),
    cell(phone(false, talk({ bub: err('I didn’t catch<br>that.'), key: 'Tap to talk' })), 'NOTHING IN IT', 'As on the shrimp', 'the mark leads, the words are its own. Tap and say it again'),
  ]),
  sec('The other side'),
  grid([
    cell(phone(false, home({ link: 'Reconnecting…', head: 'Reconnecting', key: 'Home hub is away', keyCls: 'dim' })), 'THE HUB IS AWAY', 'The key says so', 'it does not listen then. Nothing is kept to be sent later, when you may have changed your mind'),
    cell(phone(false, talk({ said: said(Q2), bub: err('I lost the connection.<br>One moment.'), keyCls: 'dim', key: 'One moment…' })), 'IT DROPS HALFWAY', 'It waits ten seconds', 'then “I’m back. Say it again?”, or “Still no connection.” What you typed stays in the field'),
    cell(phone(false, talk({ bub: 'I’m talking at Desk.<br>One moment.', keyCls: 'dim', key: 'In a moment…', right: '' })), 'SOMEONE TALKS AT THE DESK', 'One talk at a time', 'the key comes back by itself when the other one is over. Then their talk stands in the history'),
  ]),
  sec('Long, and large'),
  grid([
    cell(phone(false, talk({ said: said('Look into quiet fans and send me a report.'), bub: 'Done. Take a tower fan.<br>The rest is here:', under: '', after: under(pane('news', `${P.icon('sheet')}${col(`<div class="n2">${P.REPORT}</div>`, '<div class="d">A report · 1 picture, 1 link</div>')}${P.chev}`, 'min-height:84px')) , size: 150 })), 'MORE THAN A BUBBLE', 'It sends it instead', 'the answer in one line, the rest as a thing to open. On the desk it says “It’s on your phone”'),
    cell(phone(false, talk({ big: true, size: 140, said: said('Ist Freitagabend frei?'), key: 'Antippen', bub: 'Ja, ab fünf.<br>Robin fragt nach<br>Essen um sieben.' })), 'LARGER TEXT, IN GERMAN', 'The words come first', 'the shrimp gives way, the keys keep their place'),
    cell(phone(false, talk({ bub: 'Voice isn’t set up<br>on your hub yet.', strip: strip(close, act('Type', 'line'), '<div class="sp"></div>', act('Set it up')) })), 'A HUB WITHOUT VOICE', 'The way out is there', '“Set it up” opens Settings, Voice, where the hub fetches what it needs'),
  ]),
]);

// ---- 3 · a thing it sent ------------------------------------------------------------------------
add('R11Sent', '3 · A THING IT SENT', '“Look into it and send me the report”', 'It arrives as one notification, opens as one page to read, and goes by itself a week after you read it. Text, a picture, links. Nothing to fill in yet.', [
  sec('It arrives'),
  grid([
    dcell(R.device('pasta', { say: 'It’s on your phone.' }).replace('18:52', '9:53'), 'AT THE DESK', 'It defers, like a watch', 'one short bubble. Without notifications it says “It’s in the app”'),
    cell(P.lockScreen('OpenShrimp', 'Your assistant sent you something.'), 'THE NOTIFICATION', 'General words', 'as for questions: a locked phone shows it to anyone. Nothing is sent until you turn it on'),
    cell(P.lockScreen('Your assistant', P.REPORT), 'WITH “SHOW THE TEXT”', 'The title, no more', 'the content never leaves the hub before you open it'),
  ]),
  sec('You read it'),
  grid([
    cell(phone(false, P.report()), 'OPENED', 'The answer first', 'then how it got there. The app’s own type and spacing: it reads like the rest, not like a web page'),
    cell(phone(false, P.report({ down: true })), 'FURTHER DOWN', 'A picture, a link, its time', 'a link always says where it leads. Pictures come through your hub, so no website sees you read'),
    cell(phone(false, talk({ name: P.REPORT, said: said('And what does it cost to run?'), bub: 'About two cents a night,<br>on the lowest step.' })), '“ASK ABOUT IT”', 'Dive deeper by asking', 'the key is the talk key. It knows which page you are on'),
  ]),
  sec('Where it waits, and how it leaves'),
  grid([
    cell(phone(false, P.sent()), 'SENT TO YOU', 'New, read, kept, coming', 'a long title wraps. “Coming” is what is due, and the app behind it'),
    cell(phone(false, P.report({ down: true, kept: true })), 'KEPT', 'One control', '“Keep” lets it stay. That is all the sorting there is'),
    cell(phone(false, P.sent({ empty: true })), 'EMPTY', 'It says how to fill it', 'the row on Home says “Nothing now”'),
    cell(phone(false, { kind: 'sheet', name: 'From your assistant', head: 'This one is gone', body: pane('alt', col('<div class="p">You read it on 2 December, and it left a week later. Ask for it again if you need it.</div>')), strip: strip(back, talkKey()) }), 'AN OLD NOTIFICATION', 'Never an empty page', 'it says why it is gone'),
    cell(phone(false, P.report({ big: true })), 'LARGER TEXT', 'The page grows', 'nothing is cut. The picture keeps its width'),
  ]),
  table(['So that it never fills up', ''], [
    ['It leaves by itself', 'seven days after you read it. What you have not read stays.'],
    ['A series is one thing', 'this Friday’s plan replaces last Friday’s, unless you kept that one.'],
    ['Twenty at most unread', 'then the assistant is told so, and it tells you when you ask for the next.'],
    ['Only what you asked for', 'an answer too long, a report you wanted, or an app you let do it. No tips, no summaries nobody asked for.'],
    ['No badge, no “unread” count on the icon', 'the row on Home says “1 new”. That is enough.'],
  ]),
]);

// ---- 4 · settings --------------------------------------------------------------------------------
const longHub = 'Hub in the cupboard under the stairs';
add('R11Settings', '4 · SETTINGS', 'Seven places, the whole hub', 'Every setting of the hub has one place, named after what you would look for. What only the hub’s computer may change is shown too, with a lock.', [
  sec('The categories, and the assistant'),
  grid([
    cell(phone(false, P.settings()), 'SETTINGS', 'A line each', 'under the name stands what is set now, so most visits end here'),
    cell(phone(false, P.assistant()), 'ASSISTANT', 'The model, and how hard it thinks', 'the steps come from the model: one without any shows no control'),
    cell(phone(false, P.assistant({ high: true })), 'CHANGED', 'At once, with an undo', 'the line under it says what it costs you. It counts from the next sentence'),
  ]),
  sec('Agents: the headline style'),
  grid([
    cell(phone(false, P.agents()), 'AGENTS', 'From what, and how', 'the sentence that matters for privacy stands at the choice itself'),
    cell(phone(false, P.style()), 'YOUR OWN WORDS', 'See it before you save', '“Try it” writes the last headline again, this way'),
    cell(phone(false, P.voice()), 'VOICE', 'A change that takes a while', 'it fetches, says how far, and hears as before until it is ready'),
  ]),
  sec('Names'),
  grid([
    cell(phone(false, P.rename({ hub: true, text: 'Studio', count: '6 of 40' })), 'RENAMING THE HUB', 'One field', 'the name on the home screen and at every pairing. Keys and pairings stay'),
    cell(phone(false, P.rename({ text: 'Upstairs reading corner', count: '23 of 24' })), 'RENAMING A SHRIMP', 'The same step', '24 letters at most, so that it fits the shrimp’s own “This shrimp” page'),
    cell(phone(false, P.rename({ text: 'Desk', bad: 'Another shrimp is called Desk.' })), 'TAKEN', 'It says which', 'the assistant must know which one you mean'),
  ]),
  sec('The other pages'),
  grid([
    cell(phone(false, P.shrimpPage()), 'A SHRIMP', 'Its own settings are with it', 'under Shrimps, not under Settings: you look for them at the thing'),
    cell(phone(false, P.notifications()), 'NOTIFICATIONS', 'Two kinds, one “show the text”', 'both off until you turn them on. A phone that is off gets nothing'),
    cell(phone(false, P.hubPage()), 'THIS HUB', 'What is locked says where', 'new ways in and new programs are made at the hub’s computer. The phone shows them'),
    cell(phone(false, P.settings({ big: true })), 'LARGER TEXT', 'It scrolls', 'the lines wrap; no name is cut'),
    cell(phone(false, home({ hub: longHub, shrimp: 'Upstairs reading corner', where: 'On the shelf', sent: 'Nothing now' })), 'LONG NAMES', 'Two ways to give way', 'the hub’s name ends in dots in the small line; a shrimp’s name wraps'),
    cell(phone(false, P.hubPage({ hub: longHub })), 'IN FULL', 'Where you set it', 'the whole name is always on its own page'),
  ]),
  table(['Setting of the hub', 'Today', 'Its place', 'From the phone'], [
    ['Provider, model, reasoning effort, per role', 'brain.json; model in the app', 'Assistant', 'yes, among what the hub knows'],
    ['The assistant’s own tools', 'brain.json', 'Assistant', 'shown, locked'],
    ['Language, words to know, reading pace', 'voice.json; pace not a setting yet', 'Voice', 'yes'],
    ['Headlines: on, source, style', 'brain.json', 'Agents', 'yes'],
    ['One grid or one each, and the order', 'start options', 'Agents', 'yes'],
    ['Notifications', 'in the app', 'Notifications', 'yes, for this phone'],
    ['Phones: name, trusted, remove', 'command line', 'Phones', 'remove and rename; adding stays at the computer'],
    ['Channel, daily check, automatic', 'in the hub', 'Updates (round 10)', 'yes'],
    ['The hub’s name', 'fixed', 'This hub', 'yes'],
    ['Secrets, addresses, harnesses, time zone', 'command line', 'This hub', 'shown, locked'],
    ['A shrimp: name, motion, brightness, sleep', 'the shrimp, USB', 'Shrimps, its page', 'yes'],
  ]),
]);

// ---- 5 · a connection ----------------------------------------------------------------------------
add('R11Connect', '5 · CONNECTIONS', 'A new connection, from the phone', 'Three steps: where it is, what it can do, sign in. No file, no command. What the server can do is on the screen before you let it in.', [
  sec('Start to end'),
  grid([
    cell(phone(false, P.connections()), 'CONNECTIONS', '“Add one” is the last row', 'a short list of well-known services can stand above it later'),
    cell(phone(false, P.address()), '1 · WHERE IS IT?', 'Paste the address', 'the one time the app says “MCP”: the help page you copy it from says it too'),
    cell(phone(false, P.found()), '2 · WHAT IT CAN DO', 'Before you sign in', 'reading runs, changing asks. The same rule as everywhere, said with the server’s own tools'),
    cell(P.provider(), '3 · THEIR PAGE', 'In your browser', 'not ours: drawn plain. Your password is typed there'),
    cell(phone(false, P.connected()), 'CONNECTED', 'You land on its approvals', 'and one sentence to try. The app got here by itself while you were away'),
    cell(phone(false, P.paste()), 'IF THE PAGE CANNOT COME BACK', 'The way that works today', 'only when the hub has no address of its own that the browser may return to'),
  ]),
  sec('Other ways to let it in'),
  grid([
    cell(phone(false, P.apiKey()), 'A KEY', 'Written once, never shown', 'a field you can fill and replace, not read'),
    cell(phone(false, P.ownClient()), 'A PROVIDER THAT WANTS MORE', 'Honest about the effort', 'the big mail providers ask for this. The steps stay ticked, so you can do it in two sittings'),
    cell(phone(false, P.program()), 'A PROGRAM', 'Not from a phone', 'it runs on the hub’s computer, so it is set up there. The line is ready to copy'),
  ]),
  sec('When it fails'),
  grid([
    cell(phone(false, P.address({ nokb: true, text: 'recipes.example.com/mpc', bad: 'recipes.example.com answers, but not as an MCP server.', more: 'Is the end right? Most end in /mcp.', keys: act('Look again') })), 'THE WRONG ADDRESS', 'What was found, and a guess', 'your text stays in the field'),
    cell(phone(false, P.address({ nokb: true, text: 'recipes.home.example/mcp', bad: 'No answer from recipes.home.example.', more: 'Your hub looks for it, not this phone. It may be switched off, or in a network your hub cannot reach.', keys: act('Look again') })), 'NO ANSWER', 'Who was looking', 'the hub asks, so a page that opens on the phone can still fail here'),
    cell(phone(false, P.signInStopped()), 'YOU STOPPED', 'Nothing half done', 'the connection waits. The same page comes after ten minutes without an answer, with “It took too long”'),
    cell(phone(false, P.connected({ readonly: true })), 'ONLY HALF ALLOWED', 'It says what will not work', 'and the way to allow it. Nothing is hidden until the first failure'),
    cell(phone(false, P.connections({ expired: true })), 'WEEKS LATER', 'Its row turns orange', 'as today. On Home, Connections turns orange too'),
  ]),
]);

// ---- 6 · apps and lately ---------------------------------------------------------------------------
add('R11Apps', '6 · APPS AND LATELY', 'What an app does, and what you missed', 'Two small places to look things up. An app explains itself in plain words; “Lately” holds what left the shrimp’s screen today.', [
  grid([
    cell(phone(false, P.apps()), 'APPS', 'As today, and it opens', 'a long name wraps; the control stays at its right'),
    cell(phone(false, P.app()), 'ONE APP', 'What, when, with what', 'what it does in a sentence, when it runs, what it may reach, what it made. “Change it” talks about this app'),
    cell(phone(false, P.app({ broken: true })), 'IT STOPPED', 'Why, and what happens next', 'not orange: it asks nothing of you'),
    cell(phone(false, P.shrimps()), 'SHRIMPS', '“Lately” is their last row', 'what is on a screen is in its picture; what left it is one step further'),
    cell(phone(false, P.lately()), 'LATELY', 'On the shelf, and gone', '“Show” brings a widget back to the shrimp. A gone one opens here, to read'),
    cell(phone(false, P.lately({ empty: true })), 'LATELY, EARLY IN THE DAY', 'Empty is fine', 'it starts fresh every night'),
  ]),
]);

// ---- 7 · a desktop window --------------------------------------------------------------------------
// Beside an open conversation the list has no key to talk: there is only ever one.
const quietList = (o) => ({ ...o, strip: strip('<div style="height:60px"></div>') });
add('R11Desktop', '7 · A DESKTOP WINDOW', 'The list beside the place', 'The rule that is built already: what you opened stands beside the list you opened it from. Every new place fits it without a layout of its own. 1280 × 800.', [
  wcell(win(false, quietList(home()), talk({ said: said(Q1), bub: A1, chip: 'Earlier' })), 'TALKING', 'The conversation is the opened place', 'the key to talk moves here from the list. Click to speak, click again to send. Escape closes it'),
  wcell(win(false, { ...P.report({ full: true }), strip: strip(back) }, talk({ name: P.REPORT, said: said('And what does it cost to run?'), bub: 'About two cents a night,<br>on the lowest step.' })), 'ASKING ABOUT A REPORT', 'The page beside the talk', 'back from the talk leads to the report, so the report is the column on the left. Nothing had to be designed for it'),
  wcell(win(true, P.sent({ open: true }), P.report({ full: true })), 'READING, DARK', 'A column to read in', 'never wider than 720, so a line stays readable'),
  wcell(win(false, P.settings({ open: 'assistant' }), P.assistant({ rest: true })), 'SETTINGS', 'Seven names, one page', 'moving between categories replaces the page; back leads to Home'),
  wcell(win(false, P.connections({ open: 'add' }), P.found()), 'ADDING A CONNECTION', 'The steps on the right', 'the list keeps its place. The provider’s page opens in a new tab'),
  wcell(win(false, home({ ask: { where: 'From this browser · just now', open: true } }), P.askScreen(false, { device: 'browser' })), 'A YES IN THE MIDDLE', 'As decided', 'after it, the conversation is back on the right'),
]);

// ---- 8 · dark --------------------------------------------------------------------------------------
add('R11Dark', '8 · DARK', 'The same, in dark', 'It follows the phone. In dark the phone is closest to the shrimp: black, warm white, orange only for your turn.', [
  grid([
    cell(phone(true, home({ news: true })), 'HOME, WITH NEWS', 'Two lines, warm white', 'the same form as in light'),
    cell(phone(true, LISTEN({ said: EGGS.join('') })), 'LISTENING', 'The bubble turns', 'as on the shrimp: warm white with black bars'),
    cell(phone(true, talk({ said: said(Q1), bub: A1, chip: 'Earlier' })), 'THE ANSWER', 'The brightest thing', 'your own words step back, tinted'),
    cell(phone(true, P.askScreen(true)), 'YOUR YES', 'Orange is the same', 'in both modes'),
    cell(phone(true, P.report()), 'A REPORT', 'Easy at night', 'pictures keep their own colours'),
    cell(phone(true, P.assistant()), 'ASSISTANT', 'The controls turn', 'what is chosen is filled'),
    cell(phone(true, P.found()), 'A NEW CONNECTION', 'Step 2', 'the two calm tones carry it'),
    cell(phone(true, talk({ bub: 'I’m talking at Desk.<br>One moment.', keyCls: 'dim', key: 'In a moment…' })), 'BUSY', 'No key to tap', 'not orange: it is not your turn'),
    cell(phone(true, rest(RAIN, EGGS, FREE)), 'THE HISTORY', 'Two tones', 'your words tinted, the shrimp’s plain'),
  ]),
]);

const TRUE = [['R11TrueHome', phone(false, home({ news: true })), W], ['R11TrueTalk', phone(false, talk({ said: said(Q1), bub: A1, chip: 'Earlier' })), W]];

if (require.main === module) {
  for (const b of BOARDS) fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), b.html(HEIGHTS[b.file] ?? 9000));
  for (const [f, html, bg] of TRUE) fs.writeFileSync(path.join(OUT, `${f}.dc.html`), doc(f, 390, 844, bg, 0, html));
  console.log(BOARDS.length + TRUE.length, 'boards written:', [...BOARDS.map((b) => b.file), ...TRUE.map((t) => t[0])].join(' '));
}
