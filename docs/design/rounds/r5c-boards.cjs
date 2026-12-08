// Writes the boards of the small round after round 5 into boards/: R5c*.dc.html. Two things the
// user sent back from the refined direction: the multi-entity grid (three directions, G1 to G3)
// and the assistant's toast as an overlay (three directions, O1 to O3). See
// round-5-grid-overlay.md. Everything is built from the refined round's pieces (r5b-boards.cjs),
// so the boards sit in the same design. Usage: node r5c-boards.cjs
const fs = require('fs'), path = require('path');
const { W, K, O, DIM, GREY, dev, stack, board } = require('./r5-boards.cjs');
const B = require('./r5b-boards.cjs');
const { S, measure, cutTo, wrap, KIND, kicon, iconB, content, P, F, ARCS, star, CREW, apiFull, fw, docsAsk, askLong, pasta, mail, cellB, q } = B;
const OUT = path.join(__dirname, 'boards');
const QUIET = '#5A5652'; // the muted colour on black (the dimmed button of the base)

// The base renamed the old `device` icon to `battery` and drew a device (the Headline epic,
// glyphs.json `kindDevice`): the same shapes here, so the boards match what is being built.
KIND.battery = KIND.device;
KIND.device = (c, k) => `<rect x="6.2" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="10.4" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="14.6" y="1.2" width="3.2" height="2.6" rx="1" fill="${c}"/><rect x="2.4" y="4.6" width="19.2" height="18" rx="5" fill="${c}"/><rect x="6.2" y="8.4" width="11.6" height="10.4" rx="2.6" fill="${k}"/>`;

// ================================================================================================
// THE GRID
// ================================================================================================
// No tiles. An entity is the system's building block, a kind icon with a state badge, on the
// pane's black. The ink says how present it is: text colour = at work or on, muted = quiet or
// off, pale with the orange cross = failed, orange with a question = needs you.
S.gOn = S.calm;
S.gOff = { ...S.calm, fg: QUIET };
S.gAsk = { ...S.calm, fg: O };
const TONE = {
  working: { s: 'gOn' }, asks: { s: 'gAsk', mark: 'ask' }, done: { s: 'gOn', mark: 'check' }, failed: { s: 'calm', mark: 'cross' }, idle: { s: 'gOff' },
  on: { s: 'gOn' }, off: { s: 'gOff' }, warn: { s: 'gOn', mark: 'warn' },
};
const TIMES = ['2m', '4m', '40s', '7m', 'now', '1h', '3m', '12m', '5m', '2h', '9m', '20m'];
const AGENTS = CREW.map(([name, st, text], i) => ({ name, st, text, kind: 'agent', time: TIMES[i] }));
const HOME = [
  { name: 'Desk lamp', kind: 'light', st: 'on', text: 'On · 60%', time: '2h' },
  { name: 'Kitchen', kind: 'light', st: 'off', text: 'Off', time: '1h' },
  { name: 'Front door', kind: 'lock', st: 'warn', text: 'Unlocked since 22:10', time: '25m' },
  { name: 'Heating', kind: 'climate', st: 'on', text: 'Heating to 21°', time: '3h' },
  { name: 'Speaker', kind: 'music', st: 'off', text: 'Paused', time: '40m' },
  { name: 'Sensor', kind: 'battery', st: 'off', text: 'Battery 80%', time: '1d' },
];
const eicon = (e, size) => iconB(e.kind, size, TONE[e.st].s, TONE[e.st].mark);
// Who the grid speaks of when nobody chose: the one that needs you, else a failure or a warning,
// else the news, else the first. (On the device: whoever changed last; this is the same pick for
// the boards' fixed states.)
const lead = (list) => { for (const st of ['asks', 'failed', 'warn', 'done']) { const i = list.findIndex((e) => e.st === st); if (i >= 0) return i; } return 0; };
const fit = (t, w, size, weight, ls = 0) => (measure(t, size, weight, ls) > w ? cutTo(t, w, size, weight, ls) : t);
// The pointer: a short bar under the entity the caption speaks of. It is always laid out, so a
// row keeps its height.
const bar = (on) => `<div style="width:16px;height:3px;border-radius:2px;margin-top:6px;background:${on ? W : 'transparent'}"></div>`;
const cellOf = (inner, on) => `<div style="display:flex;flex-direction:column;align-items:center">${inner}${bar(on)}</div>`;
const lattice = (list, cols, colW, rowGap, draw, point, align = 'center') => `<div style="display:grid;grid-template-columns:repeat(${cols},${colW}px);row-gap:${rowGap}px;justify-items:${align}">${list.map((e, i) => cellOf(draw(e), i === point)).join('')}</div>`;

// State shrimps, without a tile: kept for one to three agents. The asking one thinks in orange.
const sshrimp = (state, size) => {
  const b = state === 'failed' ? DIM : state === 'idle' ? '#8A8580' : W, eye = K;
  const eyes = {
    working: `<circle cx="23" cy="37" r="4.2" fill="${eye}"/>`,
    asks: `<circle cx="23" cy="37" r="5" fill="${eye}"/>`,
    done: `<path d="M17.5 39.5q5.5-8 11 0" fill="none" stroke="${eye}" stroke-width="3.4" stroke-linecap="round"/>`,
    failed: `<path d="M19 33l8 8M27 33l-8 8" fill="none" stroke="${eye}" stroke-width="3" stroke-linecap="round"/>`,
    idle: `<path d="M18 38h10" fill="none" stroke="${eye}" stroke-width="3.2" stroke-linecap="round"/>`,
  }[state];
  const extra = {
    working: `<circle cx="88" cy="16" r="6.5" fill="${b}"/><circle cx="102" cy="0" r="4.5" fill="${b}"/><circle cx="79" cy="-3" r="3.2" fill="${b}"/>`,
    asks: `<circle cx="78" cy="22" r="3.6" fill="${O}"/><circle cx="96" cy="4" r="17" fill="${O}"/><g transform="translate(79.5 -12.5) scale(0.6875)"><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 37v.01" fill="none" stroke="${K}" stroke-width="5.6" stroke-linecap="round"/></g>`,
    done: `<path d="${star(92, 8, 15)}${star(108, 30, 8)}${star(74, -6, 7)}" fill="${b}"/>`,
    failed: `<path d="M90 -8C99 5 99 14 90 17C81 14 81 5 90 -8Z" fill="${O}"/>`,
    idle: `<path d="M80 2h12l-12 13h12M99 -13h8l-8 9h8" fill="none" stroke="${b}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  }[state];
  return `<svg viewBox="0 -18 118 118" width="${size}" height="${size}" fill="none" stroke="${b}" style="flex:none;display:block" role="img" aria-label="Shrimp, ${state}">
${ARCS.map(([sw, len, rot]) => `<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="${sw}" stroke-dasharray="${len} ${360 - len}" transform="rotate(${rot} 50 50)"/>`).join('')}
<path d="M50 71L33 64L37 76L32 88L50 81Z" fill="${b}" stroke="none"/>
<path d="M15 50C4 56 2 70 8 82M18 52C10 62 10 74 16 84" stroke-width="4" stroke-linecap="round"/>${eyes}${extra}</svg>`;
};
// One to three entities: an icon with its name and its headline beside it. The same in every
// direction. Agents get the state shrimp; other kinds their kind icon with the badge.
const big = (e, size) => (e.kind === 'agent' ? sshrimp(e.st, size) : `<div style="width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;flex:none">${eicon(e, Math.round(size * 0.62))}</div>`);
const rows = (list) => {
  const n = list.length;
  if (n === 1) { const e = list[0], f = wrap(e.text, 17, 180, 2, 500, 0); return `${big(e, 104)}<div class="gn" style="font-size:28px;line-height:30px;margin-top:6px">${fit(e.name, 180, 28, 700, -0.02)}</div><div class="gt" style="font-size:17px;line-height:22px;color:${DIM};margin-top:2px">${f.lines.join('<br>')}</div>`; }
  if (n === 2) return list.map((e) => { const f = wrap(e.text, 15, 106, 2, 500, 0); return `<div style="display:flex;align-items:center;gap:10px">${big(e, 64)}<div><div class="gn" style="font-size:20px;line-height:23px">${fit(e.name, 106, 20, 700, -0.02)}</div><div class="gt" style="font-size:15px;line-height:19px;color:${DIM}">${f.lines.join('<br>')}</div></div></div>`; }).join('<div style="height:20px"></div>');
  return list.map((e) => `<div style="display:flex;align-items:center;gap:10px">${big(e, 48)}<div><div class="gn" style="font-size:17px;line-height:20px">${fit(e.name, 122, 17, 700, -0.02)}</div><div class="gt" style="font-size:14px;line-height:18px;color:${DIM}">${fit(e.text, 122, 14, 500)}</div></div></div>`).join('<div style="height:12px"></div>');
};
const named = (e, size, draw) => `${draw(e, size)}<div class="nm" style="font-size:14px;line-height:18px;margin-top:7px;color:${e.st === 'idle' || e.st === 'off' ? DIM : W}">${fit(e.name, 86, 14, 600)}</div>`;
// The caption: the pointed entity's name and time, and its headline. `lines` 2 = name over
// headline (17); 1 = name, then the headline as far as it fits (15).
const caption = (e, lines) => (lines === 2
  ? `<div style="display:flex;justify-content:space-between;align-items:baseline"><div class="nm">${fit(e.name, 130, 15, 600)}</div><div class="tm" style="color:${DIM}">${e.time}</div></div><div class="v" style="font-size:17px;line-height:21px;letter-spacing:-0.01em;white-space:nowrap">${fit(e.text, 180, 17, 700, -0.01)}</div>`
  : `<div style="display:flex;align-items:baseline;gap:8px;white-space:nowrap"><div class="nm">${e.name}</div><div class="gt" style="font-size:15px;line-height:19px;color:${DIM}">${fit(e.text, 180 - 8 - measure(e.name, 15, 600), 15, 500)}</div></div>`);

// ---- G1 · the badge grid: the grid is the picture, one caption names one entity ---------------
const g1 = {
  key: 'G1', name: 'Badge grid', file: 'R5cGrid1Badges',
  full: (list, point = lead(list)) => {
    const n = list.length;
    if (n <= 3) return rows(list);
    if (n === 4) return lattice(list, 2, 90, 6, (e) => named(e, 44, eicon), point < 0 ? -1 : -1);
    if (n <= 6) return `${lattice(list, 3, 60, 10, (e) => eicon(e, 40), point)}<div style="height:12px"></div>${caption(list[point], 2)}`;
    if (n <= 9) return `${lattice(list, 3, 60, 8, (e) => eicon(e, 34), point)}<div style="height:10px"></div>${caption(list[point], 1)}`;
    return `${lattice(list, 4, 45, 8, (e) => eicon(e, 30), point)}<div style="height:10px"></div>${caption(list[point], 1)}`;
  },
  half: (list, point = lead(list)) => (list.length <= 6
    ? `${lattice(list, 6, 30, 0, (e) => eicon(e, 24), point)}<div style="height:6px"></div>${caption(list[point], 2)}`
    : `${lattice(list, 6, 30, 3, (e) => eicon(e, 22), point)}<div style="height:4px"></div>${caption(list[point], 1)}`),
};

// ---- G2 · hero and roster: one entity is a headline widget, the rest a row of byline icons ----
const asWidget = (e) => ({ s: TONE[e.st].s, kind: e.kind, mark: TONE[e.st].mark, name: e.name, time: [e.time], head: e.text });
const roster = (list, point) => lattice(list, 6, 30, 5, (e) => eicon(e, 22), point);
const g2 = {
  key: 'G2', name: 'Hero and roster', file: 'R5cGrid2Hero',
  full: (list, point = lead(list)) => {
    if (list.length <= 3) return rows(list);
    return `${content(asWidget(list[point]), 'half', 87).html}<div style="height:16px"></div>${roster(list, point)}`;
  },
  half: (list, point = lead(list)) => {
    const w = asWidget(list[point]);
    if (list.length <= 6) return `${content(w, 'third', 58).html}<div style="height:9px"></div>${roster(list, point)}`;
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px">${content(w, 'strip', 26).html}</div><div style="height:9px"></div>${roster(list, point)}`;
  },
};

// ---- G3 · state marks: the kind is said once, each entity is the mark of its state ------------
const smark = (st, size) => {
  const body = {
    working: `<circle cx="24" cy="24" r="24" fill="${GREY}"/><circle cx="13" cy="24" r="3.6" fill="${W}"/><circle cx="24" cy="24" r="3.6" fill="${W}"/><circle cx="35" cy="24" r="3.6" fill="${W}"/>`,
    idle: `<circle cx="24" cy="24" r="7" fill="${QUIET}"/>`,
    done: `<circle cx="24" cy="24" r="24" fill="${W}"/><path d="M14 25l7 7 13-15" fill="none" stroke="${K}" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>`,
    asks: `<circle cx="24" cy="24" r="24" fill="${O}"/><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 37v.01" fill="none" stroke="${K}" stroke-width="5.5" stroke-linecap="round"/>`,
    failed: `<circle cx="24" cy="24" r="21.5" fill="none" stroke="${QUIET}" stroke-width="5"/><path d="M16 16l16 16M32 16l-16 16" fill="none" stroke="${O}" stroke-width="5.5" stroke-linecap="round"/>`,
  }[st];
  return `<svg viewBox="0 0 48 48" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="${st}">${body}</svg>`;
};
// Entities of one kind show their state mark; entities of several kinds (the home) cannot give
// up their icon, so there the mark-only form falls back to the kind icon with its badge.
const oneKind = (list) => list.every((e) => e.kind === list[0].kind);
const kindLine = (list, label) => `<div style="display:flex;align-items:center;gap:9px;height:22px">${kicon(oneKind(list) ? list[0].kind : 'home', 22, W, K)}<div class="nm" style="flex:1">${label}</div><div class="tm" style="color:${DIM}">${list.length}</div></div>`;
const g3 = {
  key: 'G3', name: 'State marks', file: 'R5cGrid3Marks',
  full: (list, point = lead(list), label = 'Agents') => {
    const n = list.length, draw = (size) => (e) => (oneKind(list) ? smark(e.st, size) : eicon(e, size));
    if (n <= 3) return rows(list);
    const top = `${kindLine(list, label)}<div style="height:12px"></div>`;
    if (n === 4) return `${top}${lattice(list, 2, 90, 2, (e) => named(e, 36, (x, s) => draw(s)(x)), -1)}`;
    if (n <= 6) return `${top}${lattice(list, 3, 60, 6, draw(38), point)}<div style="height:8px"></div>${caption(list[point], 1)}`;
    if (n <= 9) return `${top}${lattice(list, 3, 60, 4, draw(30), point)}<div style="height:6px"></div>${caption(list[point], 1)}`;
    return `${top}${lattice(list, 4, 45, 4, draw(28), point)}<div style="height:6px"></div>${caption(list[point], 1)}`;
  },
  half: (list, point = lead(list), label = 'Agents') => {
    const draw = (size) => (e) => (oneKind(list) ? smark(e.st, size) : eicon(e, size));
    if (list.length <= 6) return `${kindLine(list, label)}<div style="height:6px"></div>${lattice(list, 6, 30, 0, draw(24), point)}<div style="height:3px"></div>${caption(list[point], 1)}`;
    return `${kindLine(list, label)}<div style="height:7px"></div>${lattice(list, 6, 30, 1, draw(22), point)}`;
  },
};
const GRIDS = [g1, g2, g3];

const G = (d, list, point, label) => dev(`<div class="full">${d.full(list, point, label)}</div>`, 'calm');
const GH = (d, list, other, label) => dev(stack(`<div class="pane" style="background:#000;color:${W};height:119px;padding-top:8px">${d.half(list, undefined, label)}</div>`, other));
const web = { s: 'work', kind: 'agent', name: 'web', time: ['7m'], head: 'Updating the dependencies', detail: 'Bash · bun update' };
const GRID_NOTE = {
  G1: {
    idea: 'The system\'s building block, repeated: every entity is its kind icon with its state badge, on the pane\'s black, at one size. The ink says how present it is (at work, quiet, failed, needs you). One caption under the grid names one entity: the one that changed last, or the one you stepped to.',
    n: { 1: 'the playful shrimp, name 28, headline 17', 2: 'rows: shrimp 64, name 20, headline 15 on two lines', 3: 'rows: shrimp 48, name 17, headline 14 on one line', 4: 'the breakpoint: 2 × 2, plain icons of 44 with a 19 badge, names 14; no caption', 6: '3 × 2, icon 40, badge 18; the caption names the one with the bar', 9: '3 × 3, icon 34, badge 15; the caption is one line', 12: '4 × 3, icon 30, badge 12; up to 16 as 4 × 4 at 28' },
    hero: 'the grid as a whole is the picture; the one orange icon is the hero when there is one, and the caption says its name.',
    half: ['one row of six at 24 with the two-line caption: the grid is still a grid', 'two rows of six at 22, a one-line caption: readable, but the smallest this direction gets'],
  },
  G2: {
    idea: 'One entity is the hero and gets the ordinary headline widget (byline and headline, as in a half pane). All entities sit under it as a roster of byline icons: 22 units with the 12 badge, six to a row. From four agents on, the layout never changes; only the roster grows.',
    n: { 1: 'the same rows as G1', 2: 'the same rows as G1', 3: 'the same rows as G1', 4: 'the breakpoint: byline, headline 28, a roster of four', 6: 'the same layout, a roster of six', 9: 'the same layout, a second roster row', 12: 'the same layout; 18 fit in three rows with the headline at 22' },
    hero: 'the headline of one entity, as on every other screen. The roster is the detail.',
    half: ['byline, the headline on one line (cut) and the roster: a third\'s content plus one row', 'two roster rows; the headline gives way and the byline\'s badge says the state'],
  },
  G3: {
    idea: 'The kind is said once, in a line at the top; each entity is then only the mark of its state, the badge shapes at the size of an icon: three dots on grey works, a check on white is done, a question on orange asks, an orange cross in a ring failed, a dot is quiet. The calmest of the three, and the furthest from "an icon per entity".',
    n: { 1: 'the same rows as G1', 2: 'the same rows as G1', 3: 'the same rows as G1', 4: 'the breakpoint: the kind line, 2 × 2 marks of 36 with names', 6: '3 × 2, marks of 38, a one-line caption', 9: '3 × 3, marks of 30', 12: '4 × 3, marks of 28' },
    hero: 'the one orange mark; with none, the kind line and its count.',
    half: ['the kind line, one row of marks at 24 and the caption', 'the kind line and two rows of marks at 22; no room for the caption'],
  },
};
const gridBoards = [];
for (const d of GRIDS) {
  const note = GRID_NOTE[d.key], six = AGENTS.slice(0, 6), twelve = AGENTS;
  const homeNote = d.key === 'G3' ? 'devices are of several kinds, so the mark-only form does not hold: this direction falls back to G1\'s icons under its kind line' : d.key === 'G2' ? 'the door is the hero with its warning; the roster is six different icons, lit or muted' : 'the kind icon is what differs here; lit is on, muted is off, the triangle wants a look';
  gridBoards.push({ file: d.file, title: `${d.key} ${d.name}`, w: 720, over: `ROUND 5 · THE GRID · DIRECTION ${d.key}`, h1: `${d.key} · ${d.name}`, sub: note.idea, body: `<div class="grid">
${[1, 2, 3, 4, 6, 9, 12].map((n) => cellB(G(d, AGENTS.slice(0, n)), `${n} ${n === 1 ? 'agent' : 'agents'}`, note.n[n], n === 1 ? 'ONE TO THREE: WITH TEXT' : n === 4 ? 'FOUR: THE BREAKPOINT' : n === 6 ? 'FIVE AND MORE: ICONS' : '')).join('\n')}
${cellB(G(d, twelve, 4), 'Right, twice', 'left and right step through the entities; the bar and the name follow. Past the first or the last one the press goes on to the previous or next widget', 'BUTTONS')}
${cellB(F(web), 'Middle opens it', 'the entity full screen as the ordinary single-agent widget; middle again goes back to the grid', 'BUTTONS')}
${cellB(GH(d, six, P(docsAsk, 119, 'bottom')), 'Six in a half, beside the ask', `${note.half[0]}. The question is its own pane, as always`, 'IN A HALF PANE')}
${cellB(GH(d, twelve, P(pasta('calm2'), 119, 'bottom')), 'Twelve in a half', note.half[1], 'IN A HALF PANE')}
${cellB(G(d, HOME, undefined, 'Home'), 'Six devices, full screen', homeNote, 'A SECOND KIND: THE HOME')}
${cellB(GH(d, HOME, P(mail('calm2'), 119, 'bottom'), 'Home'), 'Six devices in a half', 'the same widget with another kind of entity', 'A SECOND KIND: THE HOME')}
</div>
<div class="rules">
${q('The hero:', note.hero)}
${q('Finding a name:', 'the caption speaks of one entity, marked by the short bar under it. It follows whoever changed last, and your steps with the buttons. Up to four entities every name is on screen.')}
${q('One to three', 'is the same in every direction: an icon with the name and the headline beside it. This is the only place the state shrimps stay (bubbles: at work; a thought: asks; sparkles: done; pale with a drop: failed; asleep: quiet), without a tile.')}
${q('Calm:', 'the pane is always black. No tile, no fill behind an icon. Orange appears only for an entity that needs you or failed. Text is never below 14 units; the badge is the system\'s 12.')}
</div>` });
}
gridBoards.unshift({ file: 'R5cGrid0Compare', title: 'The grid: three directions', w: 920, over: 'ROUND 5 · THE GRID · COMPARISON', h1: 'The grid, three ways', sub: 'The same agents in the three directions: four (the breakpoint), six and twelve at full screen, then six in a half pane beside the question of one of them. No tiles anywhere; one to three agents look the same in all three (an icon with text).', body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${[4, 6, 12].map((n) => GRIDS.map((d) => cellB(G(d, AGENTS.slice(0, n)), `${d.key} · ${n} agents`, GRID_NOTE[d.key].n[n], n === 4 ? `${d.key} · ${d.name.toUpperCase()}` : '')).join('\n')).join('\n')}
${GRIDS.map((d) => cellB(GH(d, AGENTS.slice(0, 6), P(docsAsk, 119, 'bottom')), `${d.key} · six in a half`, GRID_NOTE[d.key].half[0])).join('\n')}
${GRIDS.map((d) => cellB(G(d, HOME, undefined, 'Home'), `${d.key} · six devices`, d.key === 'G3' ? 'several kinds: falls back to icons' : 'the same widget, another kind')).join('\n')}
</div>
<div class="rules">
${q('G1 · Badge grid:', 'every entity is a kind icon with a state badge; the grid is the picture and a caption names one entity.')}
${q('G2 · Hero and roster:', 'one entity gets the ordinary headline; all of them sit below as a row of byline icons.')}
${q('G3 · State marks:', 'the kind is said once; each entity is only the mark of its state.')}
</div>` });

// ================================================================================================
// THE OVERLAY
// ================================================================================================
// The dim: the scene is drawn once more with every colour of the tokens at 50 % (a second
// palette, opaque), not under a translucent layer. Here: every colour in the frame's HTML.
const KEEP = 0.5;
const dimHex = (h) => `#${[1, 3, 5].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * KEEP).toString(16).padStart(2, '0')).join('')}`;
const dimmed = (html) => html.replace(/#[0-9A-Fa-f]{6}\b/g, dimHex).split('{{accent}}').join(dimHex('#FF6A3D'));
const over = (scene, layers, dim = true) => (dim ? dimmed(scene) : scene).replace(/<\/div>$/, `${layers}</div>`);

// The assistant's shrimp: orange, only here and in the celebration.
const ashrimp = (mode, size) => {
  const eye = { talk: `<circle cx="23" cy="37" r="4.4" fill="${K}"/>`, listen: `<circle cx="23" cy="37" r="5.6" fill="${K}"/>`, think: `<circle cx="23" cy="36" r="4.2" fill="${K}"/>` }[mode];
  const extra = mode === 'think' ? `<circle cx="88" cy="16" r="6.5" fill="${O}"/><circle cx="102" cy="0" r="4.5" fill="${O}"/><circle cx="79" cy="-3" r="3.2" fill="${O}"/>` : '';
  return `<svg viewBox="0 -18 118 118" width="${size}" height="${size}" fill="none" stroke="${O}" style="display:block" role="img" aria-label="The assistant's shrimp">
${ARCS.map(([sw, len, rot]) => `<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="${sw}" stroke-dasharray="${len} ${360 - len}" transform="rotate(${rot} 50 50)"/>`).join('')}
<path d="M50 71L33 64L37 76L32 88L50 81Z" fill="${O}" stroke="none"/>
<path d="M15 50C4 56 2 70 8 82M18 52C10 62 10 74 16 84" stroke-width="4" stroke-linecap="round"/>${eye}${extra}</svg>`;
};
const at = (style, inner) => `<div style="position:absolute;${style}">${inner}</div>`;
// What a bubble can hold: up to three lines of 17, a level (listening), three dots (thinking).
const say = (text, width) => { const f = wrap(text, 17, width, 3, 600, 0); return { html: f.lines.join('<br>'), w: Math.max(...f.lines.map((l) => measure(l, 17, 600))), h: f.lines.length * 21 }; };
const LEVEL = [8, 16, 28, 14, 34, 22, 30, 12, 20, 8];
const level = { html: `<svg viewBox="0 0 ${LEVEL.length * 11 - 5} 36" width="${LEVEL.length * 11 - 5}" height="36" style="display:block">${LEVEL.map((h, i) => `<rect x="${i * 11}" y="${(36 - h) / 2}" width="6" height="${h}" rx="3" fill="${K}"/>`).join('')}</svg>`, w: LEVEL.length * 11 - 5, h: 36 };
const dots = { html: `<svg viewBox="0 0 46 12" width="46" height="12" style="display:block"><circle cx="6" cy="6" r="5" fill="${K}"/><circle cx="23" cy="6" r="5" fill="${K}"/><circle cx="40" cy="6" r="5" fill="${K}"/></svg>`, w: 46, h: 12 };
const TEXT1 = 'Trash goes out at 7.', TEXT3 = 'Trash goes out at 7. I set a reminder for a quarter to.', ANSWER = 'Pasta timer set: 12 minutes.';
// A speech bubble: warm white, opaque, with a 3-unit black ring so it separates on any surface.
// `tail` is the x of the tail on the bubble's bottom edge and where its tip leans.
const bubble = (c, bottom, tail, centre = 120) => {
  const w = Math.round(c.w) + 32, h = c.h + 22, left = Math.round(centre - w / 2);
  const tx = Math.max(14, Math.min(w - 38, tail.x - left)), d = `M2 0H22L${tail.tip} 16Z`;
  return at(`left:${left}px;bottom:${bottom}px;width:${w}px;height:${h}px`, `<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}" fill="${W}" stroke="#000" stroke-width="6" stroke-linejoin="round"/></svg>
<div style="position:absolute;inset:0;background:${W};color:#000;border-radius:${Math.min(20, h / 2)}px;box-shadow:0 0 0 3px #000;display:flex;align-items:center;justify-content:center;font:600 17px/21px 'Space Grotesk',sans-serif;white-space:nowrap">${c.html}</div>
<svg viewBox="0 0 24 20" width="24" height="20" style="position:absolute;left:${tx}px;bottom:-17px;overflow:visible"><path d="${d}V-4H2Z" fill="${W}"/></svg>`);
};

const calm = F({ s: 'calm', kind: 'timer', name: 'Pasta', value: '12:40', detail: 'Ends at 18:52' });
const split = dev(stack(P(apiFull, 119, 'top'), P(fw, 119, 'bottom')));
const asking = F(askLong);
const peeked = calm.replace(/<\/div>$/, `${at('left:0;right:0;bottom:0', P(docsAsk, 34, 'bottom'))}</div>`);

// ---- O1 · as described: the shrimp at the lower right, the bubble centred above it ------------
const o1 = {
  key: 'O1', name: 'As described', file: 'R5cOver1Described', dim: true,
  shrimp: (mode, rise = 1) => at(`right:4px;bottom:${Math.round(-78 * (1 - rise))}px`, ashrimp(mode, 78)),
  show: (scene, c, mode = 'talk') => over(scene, `${o1.shrimp(mode)}${bubble(c, 74, { x: 162, tip: 24 })}`),
  width: 168,
};
// ---- O2 · the sheet: no dim at all; a white sheet docks to the bottom, the shrimp looks over --
const sheet = (c, mode, rise = 1) => {
  const h = c.h + 30, drop = Math.round((h + 40) * (1 - rise));
  return `${at(`right:26px;bottom:${6 + h - 9 - drop}px`, ashrimp(mode, 62))}${at(`left:6px;right:6px;bottom:${6 - drop}px;height:${h}px;box-sizing:border-box;background:${W};color:#000;border-radius:20px 20px 40px 40px;box-shadow:0 0 0 4px #000;padding:13px 18px 0;font:600 17px/21px 'Space Grotesk',sans-serif;white-space:nowrap`, c.html)}`;
};
const o2 = {
  key: 'O2', name: 'The sheet', file: 'R5cOver2Sheet', dim: false,
  show: (scene, c, mode = 'talk') => over(scene, sheet(c, mode), false),
  width: 190,
};
// ---- O3 · the stage: the shrimp large in the middle of the bottom edge, the bubble over it ----
const o3 = {
  key: 'O3', name: 'The stage', file: 'R5cOver3Stage', dim: true,
  shrimp: (mode, rise = 1) => at(`left:70px;bottom:${Math.round(-24 - 96 * (1 - rise))}px`, ashrimp(mode, 112)),
  show: (scene, c, mode = 'talk') => over(scene, `${o3.shrimp(mode)}${bubble(c, 84, { x: 108, tip: 12 })}`),
  width: 176,
};
const OVERS = [o1, o2, o3];
const OVER_NOTE = {
  O1: {
    idea: 'The user\'s description, exactly: the scene stays where it is and is drawn once more in dimmed colours; the assistant\'s shrimp rises from the bottom edge and sits at the right; a white speech bubble, centred, sits just above it.',
    arrive: [['The scene', 'nothing has moved yet'], ['Dimmed, the shrimp rising', 'one redraw of the whole scene with the dimmed palette (about 24 ms), then only the shrimp\'s 78-unit box is redrawn per frame'], ['The shrimp sits', 'after 640 ms; lower right, looking into the screen'], ['The bubble', 'cut in, not animated: one opaque rounded rectangle with a 3-unit black ring']],
    cost: 'Two full redraws (dim in, dim out) with a second, dimmed palette of the tokens: no blending. While the shrimp moves, a 78 × 78 box (11 % of the screen) is redrawn: the dimmed scene clipped to it, then the shrimp. The bubble is one opaque rectangle, at most 200 × 85. A translucent full-screen layer would cost about 46 ms on every frame; this costs 24 ms twice.',
    buttons: 'Any button or a touch sends it away at once; the press is used up, so nothing underneath moves by accident. Holding the talk button replies: the same overlay turns to listening.',
    ask: ['An ask arrives', 'the toast leaves at once (the bubble cuts, the scene returns to full colours, the shrimp sinks) and the ask peeks as always: needing you beats talking'],
    voice: 'the same three parts: the shrimp listens with a wide eye, the bubble holds the level',
  },
  O2: {
    idea: 'No dim at all. A white sheet with a black ring docks to the bottom edge, over the layout, and the shrimp looks over its rim at the right. The sheet is the bubble. It moves like the peek the device already has; the layout above stays lit and live.',
    arrive: [['The scene', 'nothing has moved yet'], ['The sheet rising', 'the shrimp comes up with it; only the rows the sheet crosses are redrawn'], ['Settled', 'after 640 ms; the screen above is untouched and at full colour'], ['Three lines', 'the sheet grows upwards with the text: 51, 72 or 93 units']],
    cost: 'The cheapest: no full redraw at all and no second palette. Per frame the bottom band the sheet has reached is redrawn (at most 240 × 115 units, under half the screen, opaque). The price is on the design side: it covers the bottom of the layout, which is where an ask has its buttons.',
    buttons: 'The middle button or a touch on the sheet sends it away. Left and right keep working on the layout above, which is still lit.',
    ask: ['An ask arrives', 'the sheet sinks and the ask peeks in its place: the bottom edge belongs to the peek. Over an ask that already shows, the sheet hides the buttons; the device buttons still answer'],
    voice: 'the sheet holds the level, left-aligned; the shrimp looks over the rim',
  },
  O3: {
    idea: 'The loud one. The scene dims as in O1, the shrimp comes up large in the middle of the bottom edge and stays half out of it; the bubble is centred over it with its tail pointing straight down. More character, more of the screen taken.',
    arrive: [['The scene', 'nothing has moved yet'], ['Dimmed, the shrimp rising', 'one redraw with the dimmed palette, then the shrimp\'s box per frame'], ['The shrimp stays half up', 'after 640 ms; 112 units, a quarter of it below the edge'], ['The bubble', 'cut in above it, tail straight down']],
    cost: 'As O1 (two full redraws, a dimmed palette), with a larger moving box: 112 × 96 units, 19 % of the screen per frame while it rises. The middle of the screen is covered at three lines.',
    buttons: 'Any button or a touch sends it away at once; the press is used up. Holding the talk button replies.',
    ask: ['An ask arrives while you talk', 'a voice moment is not cut off: the scene changes underneath, drawn in the dimmed palette (the dimmed orange strip), and the ask is waiting when the overlay leaves. A toast, in contrast, leaves at once as in O1'],
    voice: 'the shrimp is big enough to be the character of the voice moment',
  },
};
const overBoards = [];
for (const d of OVERS) {
  const n = OVER_NOTE[d.key], c1 = say(TEXT1, d.width), c3 = say(TEXT3, d.width), ans = say(ANSWER, d.width);
  const frames = d.key === 'O2'
    ? [calm, over(calm, sheet(c1, 'talk', 0.5), false), d.show(calm, c1), d.show(calm, c3)]
    : [calm, over(calm, d.shrimp('talk', 0.45)), over(calm, d.shrimp('talk')), d.show(calm, c1)];
  const leaving = d.key === 'O2' ? over(calm, sheet(c1, 'talk', 0.35), false) : over(calm, d.shrimp('talk', 0.55));
  const askFrame = d.key === 'O3' ? over(peeked, `${d.shrimp('listen')}${bubble(level, 84, { x: 108, tip: 12 })}`) : peeked;
  overBoards.push({ file: d.file, title: `${d.key} ${d.name}`, w: 720, over: `ROUND 5 · THE OVERLAY · DIRECTION ${d.key}`, h1: `${d.key} · ${d.name}`, sub: n.idea, body: `<div class="grid">
${frames.map((f, i) => cellB(f, n.arrive[i][0], n.arrive[i][1], `ARRIVING · ${i + 1} OF 4`)).join('\n')}
${d.key === 'O2' ? cellB(d.show(calm, say('Done.', d.width)), 'A short one', 'the sheet is always full width, however short the text', 'MESSAGES') : cellB(d.show(calm, c3), 'Three lines', 'the longest message: three lines of 17, about 60 characters; the bubble grows upwards', 'MESSAGES')}
${cellB(leaving, 'Leaving', d.dim ? 'after 4 s for one line and 1.5 s more for each further line: the bubble cuts, the shrimp sinks (640 ms), then the scene is redrawn at full colours' : 'after 4 s for one line and 1.5 s more for each further line: the sheet sinks with the shrimp (640 ms)', 'LEAVING')}
${cellB(d.show(split, c1), 'Over a split with a white notice', d.dim ? 'white dims to a mid grey; the bubble is still the brightest thing' : 'white on white: only the black ring separates the sheet from the notice', 'OVER OTHER SCREENS')}
${cellB(d.show(asking, c1), 'Over an orange ask', d.dim ? 'the ask dims to a dark orange and cannot be answered until the toast is gone: one press sends it away' : 'the ask stays lit, but its buttons are under the sheet', 'OVER OTHER SCREENS')}
${cellB(askFrame, n.ask[0], n.ask[1], 'AN ASK DURING IT')}
${cellB(d.key === 'O2' ? over(calm, sheet(level, 'listen'), false) : over(calm, `${d.shrimp('listen')}${bubble(level, d.key === 'O1' ? 74 : 84, d.key === 'O1' ? { x: 162, tip: 24 } : { x: 108, tip: 12 })}`), 'Listening', `while the talk button is held; ${n.voice}. The level is redrawn alone, about ten times a second`, 'THE SAME OVERLAY AS A VOICE MOMENT')}
${cellB(d.key === 'O2' ? over(calm, sheet({ ...dots, h: 21, html: `<div style="height:21px;display:flex;align-items:center">${dots.html}</div>` }, 'think'), false) : over(calm, `${d.shrimp('think')}${bubble(dots, d.key === 'O1' ? 74 : 84, d.key === 'O1' ? { x: 162, tip: 24 } : { x: 108, tip: 12 }, d.key === 'O1' ? 150 : 120)}`), 'Thinking', 'the button is released: three dots, the shrimp blows bubbles', 'VOICE')}
${cellB(d.show(calm, ans), 'A short answer', 'in words, for as long as a toast; the real answer is the widget that arrives underneath', 'VOICE')}
</div>
<div class="rules">
${q('What it costs to draw:', n.cost)}
${q('Buttons:', n.buttons)}
${q('It never asks.', 'A toast has no buttons of its own and carries no action: something that needs an answer is an ask, with its orange pane. A message is at most three lines; longer text belongs on the phone.')}
</div>` });
}
{
  const row = (tag, f, cap) => OVERS.map((d) => cellB(f(d), d.key, cap(d), tag(d))).join('\n');
  overBoards.unshift({ file: 'R5cOver0Compare', title: 'The overlay: three directions', w: 920, over: 'ROUND 5 · THE OVERLAY · COMPARISON', h1: 'The assistant speaks, three ways', sub: 'The same message over the same screens. O1 is the user\'s description (dim, the shrimp at the right, the bubble centred above it); O2 does not dim and docks a sheet to the bottom; O3 dims and puts a large shrimp in the middle.', body: `<div class="wide" style="grid-template-columns:repeat(3,240px);justify-content:space-between;padding:0 20px">
${row((d) => `${d.key} · ${d.name.toUpperCase()}`, (d) => d.show(calm, say(TEXT1, d.width)), () => 'one line, over a calm screen')}
${row(() => '', (d) => d.show(split, say(TEXT3, d.width)), () => 'three lines, over a split with a white notice')}
${row(() => '', (d) => d.show(asking, say(TEXT1, d.width)), () => 'over an orange ask')}
${row(() => '', (d) => (d.key === 'O2' ? over(calm, sheet(level, 'listen'), false) : over(calm, `${d.shrimp('listen')}${bubble(level, d.key === 'O1' ? 74 : 84, d.key === 'O1' ? { x: 162, tip: 24 } : { x: 108, tip: 12 })}`)), () => 'listening (voice)')}
</div>
<div class="rules">
${q('O1 · As described:', 'the scene is redrawn once in dimmed colours; a small shrimp at the lower right; a centred bubble. Two full redraws, then small boxes.')}
${q('O2 · The sheet:', 'no dim; a white sheet over the bottom edge with the shrimp looking over it. The cheapest to draw; it covers the place where an ask has its buttons.')}
${q('O3 · The stage:', 'dimmed as O1; a large shrimp in the middle. The most character, the most screen.')}
${q('The dim', 'is a second palette, not a layer: every colour of the tokens at half its value, opaque. The scene keeps running underneath in those colours (a timer still counts).')}
</div>` });
}

// ---- write -----------------------------------------------------------------------------------
// Heights are measured from the rendered pages (R5C_HEIGHTS overrides them while measuring); a
// board that grows needs its height here and in boards/canvas.json.
const HEIGHTS = { R5cGrid0Compare: 2164, R5cGrid1Badges: 3366, R5cGrid2Hero: 3328, R5cGrid3Marks: 3350, R5cOver0Compare: 1802, R5cOver1Described: 3092, R5cOver2Sheet: 2946, R5cOver3Stage: 3016 };
if (process.env.R5C_HEIGHTS) Object.assign(HEIGHTS, JSON.parse(process.env.R5C_HEIGHTS));
const all = [...gridBoards, ...overBoards];
if (require.main === module) {
  for (const b of all) {
    const html = board(b.title, b.w, HEIGHTS[b.file], b.over, b.h1, b.sub, b.body).replace(B.CSS0, B.CSS);
    fs.writeFileSync(path.join(OUT, `${b.file}.dc.html`), html);
  }
  console.log(all.length, 'boards written:', all.map((b) => b.file).join(' '));
}

// The pieces the next pass builds on (r5d-boards.cjs).
module.exports = { QUIET, TONE, AGENTS, HOME, eicon, lead, fit, bar, cellOf, lattice, rows, caption, asWidget, roster, g2, G, GH, dimHex, dimmed, over, ashrimp, at, say, level, dots, TEXT1, TEXT3, ANSWER, bubble, calm, split, asking, peeked, o3 };
