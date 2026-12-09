// Writes the boards of round 6's second pass into boards/: direction A refined after the
// user's review (R6rLight, R6rDark: the first pass's screens redrawn), the first run with the
// shrimp's hand-over to the device (R6rOnboarding), the home stack and answering an ask
// (R6rHome), the open points drawn as variants (R6rOpen), and the densest screen alone at the
// phone's own width (R6rTrueLight, R6rTrueDark: 390 × 844, for looking at on a phone).
// The screens live in r6r-ember.cjs. See round-6-mobile.md ("Decided").
// Usage: node r6r-boards.cjs            (the boards)
//        node r6r-boards.cjs --check D  (every frame, light and dark, as plain pages of four
//                                       phones into directory D, with a shots.txt)
const fs = require('fs'), path = require('path');
const { CSS: CSS6, FONTS: FONTS6, board: board6, linesOf } = require('./r6-boards.cjs');
const R = require('./r6r-ember.cjs');
const S = R.screens;
const OUT = path.join(__dirname, 'boards');

const FONTS = FONTS6.replace('&amp;display=block', '&amp;family=Roboto+Mono:wght@400;500&amp;display=block');
const CSS = `${CSS6}
${R.css}
.wide{width:620px;grid-column:span 2}
.side{display:flex;gap:35px;align-items:center}
.dcol{width:292.5px;display:flex;flex-direction:column;align-items:center;gap:16px}
.dtag{font:700 12px/16px Inter,sans-serif;letter-spacing:0.06em;color:#6a6a6a}
.dnote{font:400 13px/18px Inter,sans-serif;color:#5a5a5a;text-align:center;width:250px}
.wide .cap{height:36px}
.spec{display:grid;grid-template-columns:104px 1fr 1fr;gap:10px 18px;align-items:baseline;padding:0 6px;font-family:'Space Grotesk',sans-serif;color:#000}
.spec i{font:600 12px/16px Inter,sans-serif;color:#6a6a6a;font-style:normal}
.spec u{text-decoration:none;font-family:Inter,sans-serif}`;

// ---- the frames --------------------------------------------------------------------------------
const FRAMES = [
  { key: 'scan', name: 'Pairing: the scan', draw: (d) => S.scan(d), cap: ['The viewfinder keeps the shrimp\'s shape', 'the hint is a line of text; the strip holds back and the other way in'] },
  { key: 'code', name: 'Pairing: the typed code', draw: (d) => S.code(d), cap: ['Our digits, the system\'s pad', 'digits over bars as on the device, the phone\'s own pad; it pairs at the sixth digit'] },
  { key: 'connections', name: 'Adding a connection', draw: (d) => S.connections(d), cap: ['Connections', 'a pane each in the two calm tones; a disc adds one or says it is connected; "MCP" only on the way out'] },
  { key: 'login', name: 'The login step', draw: (d) => S.login(d), cap: ['Three statements, one action', 'where you sign in, what asks, where the key stays; a step keeps its sentence'] },
  { key: 'approvals', name: 'Approvals per tool', draw: (d) => S.approvals(d), cap: ['Chips, a control per row', 'the tools keep their order; the one whose change waits for a Yes is orange in place'] },
  { key: 'shrimps', name: 'The shrimps', draw: (d) => S.shrimps(d), cap: ['The surface is the status', 'the simulator asks, so its pane is orange, as its screen is; the one action pairs another'] },
  { key: 'apps', name: 'The apps', draw: (d) => S.apps(d), cap: ['A pane per app', 'on or off with the control of the approvals; how a new app is made is a line of text'] },
  { key: 'settings', name: 'Settings', draw: (d) => S.settings(d), cap: ['The brain and the secret store', 'a small label, the choice as the name, the detail under it; each pane opens its choice'] },
];
// Everything else that is drawn, for --check.
const MORE = [
  ['intro1', (d) => S.intro(d, 0)], ['intro2', (d) => S.intro(d, 1)], ['intro3', (d) => S.intro(d, 2)], ['scanFirst', (d) => S.scanFirst(d)],
  ['paired0', (d) => S.paired(d, 0)], ['paired1', (d) => S.paired(d, 1)], ['paired2', (d) => S.paired(d, 2)], ['home1', (d) => S.home(d)],
  ['home2', (d) => S.home(d, { two: true })], ['home1ask', (d) => S.home(d, { ask: 'send' })], ['home2ask', (d) => S.home(d, { two: true, ask: 'trash' })], ['ask', (d) => S.ask(d)],
  ['askYes', (d) => S.ask(d, { answered: true })], ['grouped', (d) => S.approvals(d, { grouped: true })], ['groupedAfter', (d) => S.approvals(d, { grouped: true, tight: 'Create a draft' })], ['fixedAfter', (d) => S.approvals(d, { tight: 'Create a draft' })],
  ['question', (d) => S.connections(d, { ask: true })],
];

// ---- the pieces of a board ----------------------------------------------------------------------
// A caption has three lines of the cell's width (two in a wide cell): longer ones would be cut.
const fits = (tag, cap, max) => { if (cap[0].length + cap[1].length + 3 > max) throw new Error(`caption too long (${cap[0].length + cap[1].length + 3} > ${max}): ${tag}`); };
const cell = (html, tag, cap) => fits(tag, cap, 120) || `<div class="cell"><div class="tag">${tag}</div><div class="phz">${html}</div><div class="cap">${cap[0]} <span>· ${cap[1]}</span></div></div>`;
// A phone and the shrimp at the same moment. The device is drawn at its own size: 240 units,
// which the 2× render turns into the panel's 480 × 480.
const wide = (html, dev, tag, cap, note) => fits(tag, cap, 185) || `<div class="cell wide"><div class="tag">${tag}</div><div class="side"><div class="phz">${html}</div><div class="dcol"><div class="dtag">THE SHRIMP, AT THE SAME MOMENT</div>${dev}<div class="dnote">${note}</div></div></div><div class="cap">${cap[0]} <span>· ${cap[1]}</span></div></div>`;
const section = (title, cells) => `<div style="display:flex;flex-direction:column;gap:18px;flex:none"><div class="sec">${title}</div><div class="grid">${cells.join('\n')}</div></div>`;
const notes = (list) => `<div style="display:flex;flex-direction:column;gap:10px;flex:none">${list.map(([q, a]) => `<p class="q"><b>${q}${/[.?]$/.test(q) ? '' : ':'}</b> ${a}</p>`).join('')}</div>`;
// Heights are measured from the rendered pages (R6R_HEIGHTS overrides them while measuring).
const HEIGHTS = { R6rLight: 3734, R6rDark: 3594, R6rOnboarding: 6171, R6rHome: 5358, R6rOpen: 4589 };
if (process.env.R6R_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R6R_HEIGHTS));
const board = (file, title, over, h1, sub, blocks) => {
  const lines = linesOf(sub, 74);
  return board6(title, HEIGHTS[file], over, h1, sub, lines, blocks.join('\n')).replace(CSS6, CSS).replace(FONTS6, FONTS);
};
// A screen alone, at the phone's own width, with no frame around it: for a phone's browser.
const bare = (title, html, bg) => `<!doctype html>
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
${CSS}
.ph{border-radius:0;box-shadow:none}
</style>
</helmet>
<div style="width: 390px; height: 844px; background: ${bg}">${html}</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"accent":{"editor":"color","default":"#FF6A3D","options":["#FF6A3D"]},"$preview":{"width":390,"height":844}}'>
class Component extends DCLogic {
renderVals() {
return { accent: this.props.accent ?? '#FF6A3D' };
}
}
</script>
</body>
</html>
`;

// ---- the words ---------------------------------------------------------------------------------
const IDEA = 'Direction A as the user chose it, with the changes of the review: the shrimp is off screen, the bottom strip is back and the screen\'s one action, the system\'s number pad, filter chips and a Runs | Asks control for approvals, "Connections", plain titles for places.';
const CHANGED = [
  ['The shrimp is off screen', 'no stage and no speech bubble on these screens. What the shrimp said is a line of text where a screen needs it, or gone. The shrimp comes for the first run and for the hand-over after a pairing (R6rOnboarding), nothing else.'],
  ['The strip', 'back on the left; on the right the screen\'s one action, where the device answers too. A screen with no action has only back. The panes scroll under it.'],
  ['The typed code', 'A\'s big digits over bars, and the phone\'s own number pad (drawn roughly here: it belongs to the system). The strip rides on the pad. It pairs at the sixth digit.'],
  ['Approvals', 'A\'s panes, C\'s chips (all, asks, runs), D\'s Runs | Asks control per row. Setting a tool to Asks applies at once. Setting it to Runs waits for a Yes on the shrimp: until then it still asks, and its row is orange. The phone cannot say that Yes.'],
  ['Words', '"Connections" for what the shrimp may reach. A place is headed by its name (Connections, Approvals, Shrimps, Apps, Settings); a step keeps a sentence ("Scan the code", "Sign in to Mail"). The byline says whose page it is: the hub, or the connection.'],
];
const MODES = [
  ['Light and dark follow the phone', 'no setting of our own. Light: warm white #F4EFE8 and #E9E3DA as the two calm tones, black ink, detail text #5A5652. Dark: black and #1A1816, warm white ink, detail text #8A8580: the device\'s tokens.'],
  ['Orange is the same in both', 'a surface with black on it (7.4 : 1), never text. The shrimp\'s own screen is black in both, so its thumbnails look the same.'],
  ['Lowest contrast on these boards', 'detail text on the second tone: 5.7 : 1 in light (#5A5652 on #E9E3DA), 4.85 : 1 in dark (#8A8580 on #1A1816). Both pass 4.5 : 1.'],
];

if (require.main === module) {
  const check = process.argv.indexOf('--check');
  if (check > 0) {
    const dir = process.argv[check + 1];
    fs.mkdirSync(dir, { recursive: true });
    const all = [...FRAMES.map((f) => [f.key, f.draw]), ...MORE], shots = [];
    for (const dark of [false, true]) for (let i = 0; i < all.length; i += 4) {
      const name = `check-R-${dark ? 'dark' : 'light'}-${i / 4 + 1}`;
      fs.writeFileSync(path.join(dir, `${name}.html`), `<!doctype html><html><head><meta charset="utf-8"><link href="${FONTS.split('&amp;').join('&')}" rel="stylesheet"><style>${CSS}</style></head><body style="background:#E8E8E6"><div style="display:flex;gap:30px;padding:20px">${all.slice(i, i + 4).map(([, draw]) => draw(dark)).join('')}</div></body></html>`);
      shots.push(`${name} ${4 * 390 + 3 * 30 + 40} ${844 + 40}`);
    }
    fs.writeFileSync(path.join(dir, 'shots.txt'), `${shots.join('\n')}\n`);
    console.log(shots.length, 'check pages written to', dir);
    process.exit(0);
  }

  const written = [];
  const write = (file, html) => { fs.writeFileSync(path.join(OUT, `${file}.dc.html`), html); written.push(file); };

  // The first pass's screens, redrawn: one board in light, one in dark.
  for (const dark of [false, true]) {
    const file = dark ? 'R6rDark' : 'R6rLight';
    write(file, board(file, `Round 6 refined A, ${dark ? 'dark' : 'light'}`, `ROUND 6 · MOBILE · A REFINED · ${dark ? 'DARK' : 'LIGHT'}`, `Ember on the phone, ${dark ? 'dark' : 'light'}`, IDEA, [
      section(dark ? 'The same screens in dark' : 'The screens of the first pass, redrawn', FRAMES.map((f) => cell(f.draw(dark), f.name.toUpperCase(), f.cap))),
      notes(dark ? MODES : CHANGED),
    ]));
  }

  // The first run.
  write('R6rOnboarding', board('R6rOnboarding', 'Round 6 the first run', 'ROUND 6 · MOBILE · A REFINED · THE FIRST RUN', 'The first run', 'How the phone finds its hub, the shrimp saying the idea in three bubbles, the pairing, and the hand-over: the shrimp leaves the phone and comes up on the device. This is the one place where the shrimp is on the phone.', [
    section('1 · The phone finds its hub, the shrimp says the idea', [
      cell(R.terminal(), 'ON YOUR COMPUTER', ['The hub prints where to start', 'assumed: a command of the hub prints a QR code and a link that works once']),
      cell(S.intro(false, 0), 'THE PHONE · 1 OF 3', ['The shrimp comes up and speaks', 'above it the device, showing what it would show: a timer that runs']),
      cell(S.intro(false, 1), '2 OF 3', ['Orange means: your turn', 'the device shows an ask; the one rule of the language, said once']),
      cell(S.intro(false, 2), '3 OF 3', ['The way in', 'the device shows what a new shrimp shows; the one action starts the pairing']),
    ]),
    section('2 · The pairing, and the hand-over', [
      cell(S.scanFirst(false), 'THE SCAN, THE FIRST TIME', ['The shrimp stays up and says the hint', 'on a later pairing the same screen has no shrimp (R6rLight)']),
      cell(S.paired(false, 0), 'PAIRED', ['It says goodbye', 'two seconds, then it goes by itself; no key, nothing to tap']),
      wide(S.paired(false, 1), R.device('code'), 'THE HAND-OVER · 1 · IT LEAVES THE PHONE', ['It sinks below the phone\'s edge', '640 ms, the time it takes to rise on the device; then a beat of 300 ms with no shrimp anywhere'], 'Still the code it showed for the pairing. Nothing has moved yet.'),
      wide(S.paired(false, 2), R.device('code', { say: 'Here I am.' }), 'THE HAND-OVER · 2 · IT COMES UP ON THE DEVICE', ['The same shrimp, in the overlay', 'the screen dims as a cut and it rises with its first words; the phone turns calm and points there'], 'The shrimp overlay of round 5: the scene at half, the shrimp, a bubble with a tail.'),
    ]),
    section('3 · In dark', [
      cell(S.intro(true, 1), '2 OF 3', ['The same stage on black', 'the bubble is warm white, as on the device']),
      cell(S.paired(true, 0), 'PAIRED', ['It says goodbye', 'the dark phone is the closest the phone gets to the device']),
      wide(S.paired(true, 2), R.device('code', { say: 'Here I am.' }), 'THE HAND-OVER · 2', ['It comes up on the device', 'the phone is calm again; the one action names the shrimp, then the home stack opens'], 'The device is always black, whatever the phone is set to.'),
    ]),
    notes([
      ['Assumed: how the phone finds its hub', 'the hub serves the app itself, over an encrypted address (ADR 0010 asks for that before a code may cross this link). A command of the hub (drawn as "openshrimp phone") prints that address as a QR code and as a link, with a code in it that works once, for ten minutes. Opening it is finding the hub: no address to type and no search of the network. The app then offers to go on the home screen. Later visits open the app; it remembers its hub.'],
      ['The shrimp\'s three bubbles', 'the vision in its own words: it shows what your AI is doing, it asks when it needs you, and it lives on the small screen. No headline on these frames: the bubble is the headline. Back and the one action sit beside the shrimp, as everywhere.'],
      ['The hand-over', 'is driven by the hub, which knows the moment the pairing is done: the phone starts the sinking, the device starts its overlay 940 ms later. The beat with no shrimp hides the delay between the two; they are never both up. It ends every pairing, not only the first; the three bubbles are for the first run only.'],
      ['On the device', 'this is the shrimp overlay as decided in round 5 (R5dStage), over whatever the device shows. The pairing moment on the device (the code, the celebration) gets its own round (#103); the confetti of R4Handoff could follow the first words.'],
      ['After it', '"Name it" asks for the shrimp\'s name with the system keyboard, then the home stack opens with a single shrimp (R6rHome).'],
    ]),
  ]));

  // The home stack and answering an ask.
  write('R6rHome', board('R6rHome', 'Round 6 the home stack and an ask', 'ROUND 6 · MOBILE · A REFINED · HOME AND AN ASK', 'Home, and answering an ask', 'What the app opens on: a stack of panes. What needs you is on top, in orange; under it the four sections in an order that never changes. And an ask, answered on the phone, with what the shrimp shows meanwhile.', [
    section('1 · What the app opens on', [
      cell(S.home(false), 'ONE SHRIMP, CALM', ['The headline is the state', '"All calm". Then the shrimp with its screen, live, and Apps, Connections, Settings']),
      cell(S.home(false, { two: true }), 'TWO SHRIMPS, CALM', ['The shrimps share their pane', 'two screens side by side; the order of the sections is the same']),
      cell(S.home(true, { ask: 'send' }), 'ONE SHRIMP, AN ASK', ['What needs you is on top', 'an orange pane with the question; the headline says "Needs you". The pane opens the ask']),
      cell(S.home(false, { two: true, ask: 'trash' }), 'TWO SHRIMPS, AN ASK', ['The same with two', 'the pane says which shrimp shows the ask too; that shrimp\'s screen is orange in its thumbnail']),
    ]),
    section('2 · Answering an ask on the phone', [
      wide(S.ask(false), R.device('send'), '1 · THE ASK, OPENED', ['The orange pane grown to the whole screen', 'the phone shows what the shrimp has no room for: the mail itself, on the calm surface'], 'The same ask, as always. It can be answered here too: whichever answers first counts.'),
      wide(S.ask(true, { answered: true }), R.device('sendYes'), '2 · YES, ON THE PHONE', ['Answered, as on the device', 'the chosen key is filled and wears a check, the other one is dimmed; held for a second'], 'It shows the Yes as if its own button had been pressed, for the same second.'),
      wide(S.home(false), R.device('sent'), '3 · AFTERWARDS', ['Back where you were', 'the orange pane is gone and the headline is calm again'], 'The ask settles into a calm notice with the answer, as after any ask.'),
    ]),
    section('3 · The one ask the phone cannot answer', [
      wide(S.approvals(false), R.device('change'), 'LETTING A TOOL RUN WITHOUT ASKING', ['The phone asks for it, the shrimp confirms it', 'the row is orange and says where the Yes is; no Yes or No on the phone, and no pane on the home stack'], 'Yes here lets the tool run. No, or setting the row back to Asks, drops the request.'),
    ]),
    notes([
      ['The order of the home stack', 'asks first (the newest on top), then Shrimps, Apps, Connections, Settings, always in this order. Only the orange panes come and go, so nothing you look for moves. With three shrimps or more the pane shows the first two and "+N" (not drawn).'],
      ['A pane that needs you opens the ask; it has no Yes of its own', 'a pane that arrives pushes the others down, and a Yes under a thumb that aimed at something else would be an accident. So the answer is always one step away, on a screen that stays still.'],
      ['The ask on the phone', 'the device\'s ask at phone size: byline, the question as the headline, the two answers in the strip with yes on the right. Between them the detail (here the mail) on the calm surface of light or dark. Both screens show the ask until one answers; then both show the answer for a second.'],
      ['What the phone may not answer', 'a request to let a tool run without asking (asks to runs). That Yes belongs to the shrimp alone, so a phone that someone else holds, or a page that pretends, cannot loosen anything. An ordinary ask (send this mail, is the trash out) is answerable on either. A fallback for "no shrimp at hand" comes later.'],
      ['No strip on the home stack', 'there is nothing to go back to and no single action for all of it; pairing another shrimp is the action of Shrimps. The place is free for talking to the shrimp from the phone, later.'],
    ]),
  ]));

  // The open points, drawn as variants.
  const SPEC = [
    ['12 / 700, caps', 'font:700 12px/15px', 'letter-spacing:.08em', 'CHANGES THINGS · 4'],
    ['15 / 600', 'font:600 15px/20px', '', 'Runs  Asks  All 8'],
    ['15 / 500', 'font:500 15px/20px', '', 'Connected · 8 tools'],
    ['16 / 500', 'font:500 16px/21px', '', 'Still asks. Say Yes on your shrimp to let it run.'],
    ['17 / 500', 'font:500 17px/23px', '', 'Your shrimp shows it for five minutes.'],
    ['18 / 600', 'font:600 18px/24px', 'letter-spacing:-0.01em', 'Read attachments'],
  ];
  write('R6rOpen', board('R6rOpen', 'Round 6 open points', 'ROUND 6 · MOBILE · A REFINED · OPEN POINTS', 'Three open points, drawn', 'Approvals grouped by state or in a fixed order; a question or the place\'s name as the headline; Space Grotesk at small sizes. Each with a recommendation, which the other boards already follow.', [
    section('1 · Approvals: grouped by state, or a fixed order', [
      cell(S.approvals(false, { grouped: true }), 'A · BY STATE', ['A\'s three panes', 'what runs, what waits for your Yes, what asks. The state is read from the pane a tool is in']),
      cell(S.approvals(false), 'B · A FIXED ORDER · RECOMMENDED', ['Two panes that never change', 'what only reads and what changes things, in the server\'s order; the control is the state']),
      cell(S.approvals(false, { grouped: true, tight: 'Create a draft' }), 'A · ONE TOOL SET TO ASKS', ['"Create a draft" has left', 'it is the first row under "Asks" now, two panes down; the rows under the finger moved up']),
      cell(S.approvals(false, { tight: 'Create a draft' }), 'B · THE SAME TOOL SET TO ASKS', ['"Create a draft" stays', 'the control flipped where it is; undoing it is the same spot, and so is the next row']),
    ]),
    notes([
      ['Recommended: B, the fixed order', 'with a control on every row, a row that jumps to another pane the moment you touch it is the wrong answer to a touch: the next tap lands on another tool. The review\'s proposal (a changed tool stays until you leave the screen) fixes that for A, but then A\'s panes lie until you come back. B keeps A\'s panes and its orange, and gives the panes a meaning that cannot change: what a tool does.'],
      ['"Show me what asks"', 'is what the chips are for: Asks 3 and Runs 5 filter the list, in the same order. A tool changed under a filter stays until you leave the filter.'],
      ['The waiting row', 'is orange in both. In B it stays where the tool is and grows by two lines: that it still asks, where the Yes is, and the shrimp\'s screen with the question.'],
    ]),
    section('2 · Headlines: a question, or the place\'s name', [
      cell(S.connections(false, { ask: true }), 'A · THE QUESTION', ['"What should it reach?"', 'the first pass: the name is in the byline, the headline asks. Friendly the first time']),
      cell(S.connections(false), 'B · THE NAME · RECOMMENDED', ['"Connections"', 'the home stack says Connections, and so does the place it opens; the question is the line under it']),
    ]),
    notes([
      ['Recommended: names for places, sentences for steps', 'a place you come back to is headed by the word you tapped to get there (Connections, Approvals, Shrimps, Apps, Settings). A step of a flow, which you pass once and which wants something from you, keeps its sentence: "Scan the code", "Type the code", "Sign in to Mail". The home stack\'s headline is the state ("All calm", "Needs you"), as a widget\'s headline is on the device.'],
      ['What the question was good for', 'is kept as one quiet line under the name where a place needs it ("What your shrimp may reach.").'],
    ]),
    `<div style="display:flex;flex-direction:column;gap:18px;flex:none"><div class="sec">3 · Space Grotesk at small sizes</div>
<div style="display:flex;gap:30px;padding:0 6px;align-items:flex-start"><div style="display:flex;flex-direction:column;gap:12px;width:390px"><div class="tag">THE DENSEST SCREEN, NOT SCALED DOWN (390 WIDE)</div>${S.approvals(false)}</div>
<div style="display:flex;flex-direction:column;gap:14px;width:270px;padding-top:28px"><p class="q"><b>Every size on it:</b> 44 the headline; 18 a tool's name; 17 the byline; 16 detail text; 15 the control, the chips and the byline's count; 12 in capitals, the pane's label.</p><p class="q"><b>This board is 720 wide,</b> so on a phone this frame is still about half its size. The screen alone, to open on a phone at its real size: <b>R6rTrueLight.png</b> and <b>R6rTrueDark.png</b>.</p><p class="q"><b>Measured:</b> the small letters of Space Grotesk are 0.50 of the type size high; Roboto's are 0.53, Inter's 0.55. At the same size it reads about one size smaller. It runs as wide as Inter and a twelfth wider than Roboto.</p></div></div>
<div class="spec"><i></i><i>SPACE GROTESK</i><i>A SYSTEM FONT (INTER STANDS IN)</i>${SPEC.map(([l, f, x, t]) => `<i>${l}</i><div style="${f} 'Space Grotesk',sans-serif;${x}">${t}</div><u style="${f} Inter,sans-serif;${x}">${t}</u>`).join('')}</div></div>`,
    notes([
      ['Judged honestly', 'it holds, with a floor. 16 and 17 for sentences read well. 15 at weight 600 for one or two words (Runs, Asks, All 8) is fine. 12 works only in capitals at weight 700, for a label of a few words. Mixed-case text below 15 does not: the first pass had 14 and 13 in pills and controls; they are gone.'],
      ['The floor', 'nothing in mixed case under 15, sentences at 16 or more, capitals at 12 only for labels. That is one size larger than a system font needs: a full line of detail at 16 holds about 46 characters, where a system font at 15 would hold about 50.'],
      ['The fallback, if a real phone says otherwise', 'keep Space Grotesk for everything at 17 and above (headlines, names, keys, digits) and set detail text and labels in the phone\'s own font (system-ui) at 15 and 12. Names and numbers carry the character; nobody reads a typeface in a line of grey detail. Text scaling (the phone\'s "larger text") must work in either case and is not drawn.'],
    ]),
  ]));

  write('R6rTrueLight', bare('Round 6 approvals at its real size, light', S.approvals(false), '#F4EFE8'));
  write('R6rTrueDark', bare('Round 6 approvals at its real size, dark', S.approvals(true), '#000'));
  console.log(written.length, 'boards written:', written.join(' '));
}

module.exports = { FRAMES };
