// Writes the round-5 boards (information hierarchy) into boards/: one overview per direction
// (R5Today, R5Name, R5Rail, R5Headline, R5Crew) and one comparison per screen (R5Screen1..5).
// The same device frames appear on both, so they are generated. Usage: node r5-boards.cjs
const fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, 'boards');

// ---- tokens ----------------------------------------------------------------------------------
const W = '#F4EFE8', K = '#000', O = '{{accent}}', DIM = '#8A8580', GREY = '#2A2826', CALM2 = '#1A1816', DIMW = '#5A5652';
const S = {
  calm: { bg: K, fg: W, dim: DIM },
  calm2: { bg: CALM2, fg: W, dim: DIM },
  work: { bg: GREY, fg: W, dim: '#A39E98' },
  note: { bg: W, fg: K, dim: DIMW },
  need: { bg: O, fg: K, dim: K },
};

// ---- glyphs ----------------------------------------------------------------------------------
// The shrimp of glyphs.json. `small` is the proposed tiny form: heavier antennae, a larger eye.
const shrimp = (size, body, eye, small) => `<svg viewBox="0 0 100 100" width="${size}" height="${size}" fill="none" stroke="${body}" style="flex:none;display:block" role="img" aria-label="Shrimp">
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="22" stroke-dasharray="58 302" transform="rotate(174 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="20" stroke-dasharray="${small ? 36 : 34} 326" transform="rotate(236 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="19" stroke-dasharray="${small ? 36 : 34} 326" transform="rotate(274 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="17" stroke-dasharray="${small ? 36 : 34} 326" transform="rotate(312 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="15" stroke-dasharray="${small ? 34 : 32} 328" transform="rotate(350 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="13" stroke-dasharray="30 330" transform="rotate(26 50 50)"/>
<circle cx="50" cy="50" r="26" pathLength="360" stroke-width="11" stroke-dasharray="26 334" transform="rotate(60 50 50)"/>
<path d="M50 71L33 64L37 76L32 88L50 81Z" fill="${body}" stroke="none"/>
<path d="M15 50C4 56 2 70 8 82M18 52C10 62 10 74 16 84" stroke-width="${small ? 5 : 2.5}" stroke-linecap="round"/>
<circle cx="23" cy="37" r="${small ? 5 : 3.2}" fill="${eye}" stroke="none"/></svg>`;

const ICON = {
  timer: '<circle cx="12" cy="13.5" r="7.5"/><path d="M12 9.5v4l2.6 1.8M9.5 3h5"/>',
  bell: '<path d="M6.5 16.5v-5a5.5 5.5 0 0 1 11 0v5l1.8 2.2H4.7zM10.3 21.6h3.4"/>',
  mail: '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M3.8 7.6l8.2 6 8.2-6"/>',
  battery: '<rect x="2.5" y="7.5" width="16.5" height="9" rx="2.5"/><path d="M21.8 10.5v3M6.2 10.8v2.4"/>',
  check: '<path d="M4 13l5 5 11-12"/>',
  cross: '<path d="M5 5l14 14M19 5l-14 14"/>',
};
const icon = (name, size, color, sw = 2.4) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" style="flex:none;display:block" role="img" aria-label="${name}">${ICON[name]}</svg>`;
const mark = (name, size, color) => icon(name, size, color, 3.4);
// Result discs. The two new ones: a warning is a triangle, an info a ring; shape, not colour.
const disc = (kind, size, fill, ink, ring) => {
  const r = ring ? ` stroke="${ring}" stroke-width="5"` : '';
  const vb = ring ? '-5 -5 58 58' : '0 0 48 48';
  const body = {
    check: `<circle cx="24" cy="24" r="24" fill="${fill}"${r}/><path d="M14 25l7 7 13-15" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`,
    cross: `<circle cx="24" cy="24" r="24" fill="${fill}"${r}/><path d="M16 16l16 16M32 16l-16 16" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`,
    warn: `<path d="M24 6L44 41H4Z" fill="${fill}" stroke="${fill}" stroke-width="8" stroke-linejoin="round"/><path d="M24 17v12M24 36v.01" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`,
    info: `<circle cx="24" cy="24" r="21.5" fill="none" stroke="${fill}" stroke-width="5"/><path d="M24 22v12M24 14v.01" fill="none" stroke="${fill}" stroke-width="5" stroke-linecap="round"/>`,
    ask: `<circle cx="24" cy="24" r="24" fill="${fill}"${r}/><path d="M17.5 19a6.5 6.5 0 1 1 10 5.6c-2.3 1.4-3.5 2.6-3.5 5.2M24 36.5v.01" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`,
  }[kind];
  return `<svg viewBox="${vb}" width="${size}" height="${size}" style="flex:none;display:block" role="img" aria-label="${kind}">${body}</svg>`;
};
// Direction B: an icon with a badge at its lower right, ringed in the surface colour.
const badged = (glyph, size, badge) => `<div style="position:relative;width:${size}px;height:${size}px;flex:none">${glyph}${badge ? `<div style="position:absolute;right:${-Math.round(size * 0.1)}px;bottom:${-Math.round(size * 0.08)}px">${badge}</div>` : ''}</div>`;
// Direction D: a tile in a status colour holding a glyph.
const tile = (size, bg, glyph) => `<div style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.3)}px;background:${bg};display:flex;align-items:center;justify-content:center;flex:none">${glyph}</div>`;

// ---- layout helpers --------------------------------------------------------------------------
const sty = (s, extra = '') => `background:${S[s].bg};color:${S[s].fg};${extra}`;
const dev = (inner, s = 'calm') => `<div class="dev" style="${sty(s)}">${inner}</div>`;
const full = (inner, extra = '') => `<div class="full" style="${extra}">${inner}</div>`;
const stack = (...panes) => `<div class="stack">${panes.join('')}</div>`;
const pane = (s, h, inner, extra = '') => `<div class="pane" style="${sty(s, `height:${h}px;${extra}`)}">${inner}</div>`;
const row = (s, h, inner, extra = '') => `<div class="r" style="${sty(s, `height:${h}px;${extra}`)}">${inner}</div>`;
const T = (cls, text, extra = '') => `<div class="${cls}" style="${extra}">${text}</div>`;
const btns = (a, b, s) => {
  const fg = S[s].fg, bg = S[s].bg;
  const fill = s === 'calm' ? `background:${O};border-color:${O};color:${K}` : `background:${fg};color:${bg}`;
  return `<div class="btns"><div class="btn" style="border-color:${fg}">${a}</div><div class="btn" style="border-color:${fg};${fill}">${b}</div></div>`;
};
const TOP = 'padding-top:8px;', BOT = 'padding-bottom:8px;';
const edge = (frac) => `<div style="position:absolute;left:0;bottom:0;height:3px;width:${frac * 100}%;background:${W}"></div>`;

// ---- content shared by every direction -------------------------------------------------------
const QUESTION = 'Delete the dist folder?';
const ask = (s) => btns('Keep', 'Delete', s);

// ---- 0 · Today -------------------------------------------------------------------------------
const today = {
  key: 'Today', letter: '0', name: 'Today', file: 'R5Today',
  idea: 'The baseline, as the hub draws it now. The hero of an agent is a state word; the name is a label; the shrimp shows where it happens to fit.',
  answers: [
    ['Hierarchy', 'state word › name › shrimp › detail. The surface says the state a second time.'],
    ['Fixed, prioritised, may drop', 'the Value never drops; everything else follows the keep-order and the room left, so the shrimp comes and goes with the length of the name.'],
    ['Freedom', 'any element with any status; nothing stops an orange pane with a check.'],
    ['Icons and words', 'words. One shrimp with four states (below a third it drops). Two marks: check, cross.'],
  ],
  frames: {
    s1: [dev(full(`${shrimp(76, W, K)}${T('k', 'api · fix-auth', `color:${S.work.dim};font-size:16px;margin-top:4px`)}${T('v', 'Working', 'font-size:44px;line-height:48px')}${T('det', 'bun test · 2m 14s', `color:${S.work.dim}`)}`), 'work'), 'One agent', 'the state word is the hero'],
    s2: [dev(stack(
      pane('work', 119, `<div style="display:flex;align-items:center;justify-content:space-between"><div>${T('k', 'api · fix-auth', `color:${S.work.dim}`)}${T('v', 'Working', 'font-size:32px;line-height:36px')}</div>${shrimp(54, W, K)}</div>`, 'padding-top:10px'),
      pane('note', 119, `${T('k', 'shrimp-firmware · main', `color:${DIMW}`)}${T('v', 'Done', 'font-size:48px;line-height:50px')}`, 'padding-bottom:10px'))), 'Two agents', 'the longer name loses its shrimp'],
    s3: [dev(stack(
      row('work', 34, `${T('k', 'api · fix-auth', `color:${S.work.dim};font-size:14px`)}${T('v', 'Working', 'font-size:15px')}`, TOP),
      pane('need', 168, `${T('lab', 'DOCS ASKS')}${T('v', QUESTION, 'font-size:28px;line-height:30px;margin-top:2px')}<div style="height:14px"></div>${ask('need')}`),
      row('calm', 34, `${T('k', 'Trash out', `color:${DIM};font-size:14px`)}${T('v', '19:00', 'font-size:15px')}`, BOT))), 'Three panes', 'the ask opens, the others fold'],
    s4: [dev(stack(
      row('work', 34, `${T('k', 'api · fix-auth', `color:${S.work.dim};font-size:14px`)}${T('v', 'Working', 'font-size:15px')}`, TOP),
      row('note', 34, `${T('k', 'shrimp-firmware', 'font-size:14px')}${T('v', 'Done', 'font-size:15px')}`),
      row('need', 34, `${T('k', 'docs', 'font-size:14px')}${T('v', 'asks', 'font-size:15px')}`),
      row('calm', 60, `${T('k', 'Pasta', `color:${DIM}`)}${T('v', '12:40', 'font-size:24px')}${edge(0.38)}`, 'position:relative'),
      row('calm2', 34, `${T('k', 'Trash out', `color:${DIM};font-size:14px`)}${T('v', '19:00', 'font-size:15px')}`),
      row('calm', 34, `${T('k', 'Mail', `color:${DIM};font-size:14px`)}${T('v', '3', 'font-size:15px')}`, BOT))), 'Accordion of six', 'six rows of label and word'],
    s5a: [dev(full(`${disc('check', 52, K, W)}${T('v', 'Done', 'font-size:60px;line-height:64px;margin-top:10px')}${T('det', 'api · 12 files changed', `color:${DIMW}`)}`), 'note'), 'Done', 'check in a disc, a word'],
    s5b: [dev(full(`${disc('cross', 52, O, K)}${T('v', 'Failed', 'font-size:60px;line-height:64px;margin-top:10px')}${T('det', 'api · 3 tests failing', `color:${DIM}`)}`)), 'Failed', 'the cross is the only orange'],
    s5c: [dev(full(`${T('k', 'Battery', `color:${DIMW};font-size:16px`)}${T('v', '12<span style="font-size:36px">%</span>', 'font-size:96px;line-height:98px')}${T('det', 'Plug me in', `color:${DIMW}`)}`), 'note'), 'Warning', 'no mark today: a white notice'],
    s5d: [dev(full(`${T('k', 'ShrimpOS 0.3', `color:${DIMW};font-size:16px`)}${T('v', 'Update ready', 'font-size:44px;line-height:46px')}${T('det', 'Installs tonight', `color:${DIMW}`)}`), 'note'), 'Info', 'no mark today: the same white notice'],
  },
};

// ---- A · Name first --------------------------------------------------------------------------
const nameFirst = {
  key: 'A', letter: 'A', name: 'Name first', file: 'R5Name',
  idea: 'The surface already says the state, so no word repeats it. The hero is the thing\'s own name or number; the line under it is what is new. No new icons.',
  answers: [
    ['Hierarchy', 'state = the surface › name or number (hero) › what is new (one line) › where it comes from (an overline).'],
    ['Fixed, prioritised, may drop', 'surface and hero are fixed. The news line stays down to the strip, as the right-hand value. The overline shows at full and half only.'],
    ['Freedom', 'a widget may not write a state word as its Value. A mark needs a matching status: check with calm or notice, cross with notice or needs-you. Orange with a check is rejected.'],
    ['Icons and words', 'words only. The shrimp greets at full screen and never sits in a pane, so two agents always look alike. Marks stay check and cross; a warning or an info is a white notice in words.'],
    ['What changes', 'agent widget: Value = project, Label = branch, Detail = tool · elapsed, a Result when done or failed. Drop table: Shrimp shows at full only. Catalog: no new element, one prompt rule.'],
  ],
  frames: {
    s1: [dev(full(`<div style="display:flex;align-items:center;justify-content:space-between">${T('lab', 'AGENT · FIX-AUTH', `color:${S.work.dim}`)}${shrimp(36, W, K)}</div>${T('v', 'api', 'font-size:96px;line-height:92px;margin-top:-4px')}${T('det', 'bun test', `color:${W};margin-top:8px`)}${T('det', '2m 14s', `color:${S.work.dim}`)}`), 'work'), 'One agent', 'the name is the hero, grey says working'],
    s2: [dev(stack(
      pane('work', 119, `${T('lab', 'FIX-AUTH', `color:${S.work.dim}`)}${T('v', 'api', 'font-size:60px;line-height:54px;margin-top:-4px')}${T('k', 'bun test · 2m', `color:${S.work.dim};margin-top:4px`)}`, 'padding-top:10px'),
      pane('note', 119, `${T('lab', 'MAIN', `color:${DIMW}`)}${T('v', 'shrimp-firmware', 'font-size:22px;line-height:28px;white-space:nowrap')}<div class="m" style="margin-top:6px">${mark('check', 16, K)}${T('k', '12 files · tests pass', `color:${DIMW}`)}</div>`, 'padding-bottom:10px'))), 'Two agents', 'same layout; a long name is a small hero'],
    s3: [dev(stack(
      row('work', 34, `${T('k', 'api', 'font-size:15px;font-weight:700')}${T('k', 'bun test · 2m', `color:${S.work.dim};font-size:14px`)}`, TOP),
      pane('need', 168, `${T('lab', 'DOCS · MAIN')}${T('v', QUESTION, 'font-size:28px;line-height:30px;margin-top:2px')}<div style="height:14px"></div>${ask('need')}`),
      row('calm', 34, `${T('k', 'Trash out', 'font-size:15px;font-weight:700')}${T('k', '19:00', `color:${DIM};font-size:14px`)}`, BOT))), 'Three panes', 'orange is the ask; no "asks"'],
    s4: [dev(stack(
      row('work', 34, `${T('k', 'api', 'font-size:15px;font-weight:700')}${T('k', 'bun test · 2m', `color:${S.work.dim};font-size:14px`)}`, TOP),
      row('note', 34, `${T('k', 'shrimp-firmware', 'font-size:15px;font-weight:700')}<div class="m">${mark('check', 14, K)}${T('k', '12 files', `color:${DIMW};font-size:14px`)}</div>`),
      row('need', 34, `${T('k', 'docs', 'font-size:15px;font-weight:700')}${T('k', 'Delete dist?', 'font-size:14px')}`),
      row('calm', 60, `${T('k', 'Pasta', `color:${DIM}`)}${T('v', '12:40', 'font-size:24px')}${edge(0.38)}`, 'position:relative'),
      row('calm2', 34, `${T('k', 'Trash out', 'font-size:15px;font-weight:700')}${T('k', '19:00', `color:${DIM};font-size:14px`)}`),
      row('calm', 34, `${T('k', 'Mail', 'font-size:15px;font-weight:700')}${T('k', '3 unread', `color:${DIM};font-size:14px`)}`, BOT))), 'Accordion of six', 'names bold left, news right; kinds only by their words'],
    s5a: [dev(full(`${disc('check', 52, K, W)}${T('v', 'api', 'font-size:72px;line-height:70px;margin-top:6px')}${T('det', '12 files changed', `color:${K};margin-top:6px`)}${T('det', 'Tests pass · 3m 12s', `color:${DIMW}`)}`), 'note'), 'Done', 'white and a check say done'],
    s5b: [dev(full(`${disc('cross', 52, O, K)}${T('v', 'api', 'font-size:72px;line-height:70px;margin-top:6px')}${T('det', '3 tests failing', `color:${W};margin-top:6px`)}${T('det', 'bun test · auth.test.ts', `color:${DIM}`)}`)), 'Failed', 'the cross says failed'],
    s5c: [dev(full(`${T('lab', 'BATTERY', `color:${DIMW}`)}${T('v', '12<span style="font-size:36px">%</span>', 'font-size:96px;line-height:98px')}${T('det', 'Plug me in', `color:${DIMW}`)}`), 'note'), 'Warning', 'no new mark: white, and the number says it'],
    s5d: [dev(full(`${T('lab', 'SHRIMPOS 0.3', `color:${DIMW}`)}${T('v', 'Update ready', 'font-size:44px;line-height:46px;margin-top:2px')}${T('det', 'Installs tonight', `color:${DIMW};margin-top:4px`)}`), 'note'), 'Info', 'no new mark: looks like the warning'],
  },
};

// ---- B · Icon rail ---------------------------------------------------------------------------
const railRow = (s, glyph, name, right, extra = '', big) => row(s, big ? 60 : 34, `<div class="m" style="gap:${big ? 10 : 9}px;min-width:0">${glyph}${T('k', name, big ? '' : 'font-size:15px')}</div>${right}`, extra);
const rail = {
  key: 'B', letter: 'B', name: 'Icon rail', file: 'R5Rail',
  idea: 'Every widget wears a kind icon in the same place at every size, and an outcome is a badge on it. Colour says how urgent, the icon says what, words only name it.',
  answers: [
    ['Hierarchy', 'state = the surface › kind icon with its badge › name › one value (a time, a count) › detail.'],
    ['Fixed, prioritised, may drop', 'the icon slot is fixed: same place, one size per pane step, never dropped, never moved by a long name. The name wraps or is cut instead. Detail shows at full and half.'],
    ['Freedom', 'a widget picks its kind from a short list and at most one badge; the OS draws both. Allowed: check with calm or notice; cross and warning with notice or needs-you; info with calm or notice; the question mark only with needs-you.'],
    ['Icons and words', 'icons first. The shrimp is every agent: one glyph in the text colour, no states (a heavier cut below 24). About ten kind icons. Five marks: check, cross, warning, info, question.'],
    ['What changes', 'catalog: Widget gets kind; Shrimp becomes the kind icon (only Celebrate keeps a face); Result gets warning and info. Drop table: the icon shows at every size (76, 54, 22, 22, 18). Agent widget: Label = project, Value = elapsed or nothing, Detail = tool.'],
  ],
  frames: {
    s1: [dev(full(`${shrimp(76, W, K)}${T('v', 'api', 'font-size:60px;line-height:60px;margin-top:6px')}${T('det', 'fix-auth', `color:${S.work.dim}`)}${T('det', 'bun test · 2m 14s', `color:${S.work.dim}`)}`), 'work'), 'One agent', 'shrimp = agent, in the text colour'],
    s2: [dev(stack(
      pane('work', 119, `<div class="m" style="gap:12px">${shrimp(54, W, K)}<div>${T('v', 'api', 'font-size:22px;line-height:25px')}${T('k', 'bun test · 2m', `color:${S.work.dim};margin-top:2px`)}</div></div>`, 'padding:10px 24px 0'),
      pane('note', 119, `<div class="m" style="gap:12px">${badged(shrimp(54, K, W), 54, disc('check', 24, K, W, W))}<div>${T('v', 'shrimp-<br>firmware', 'font-size:22px;line-height:24px')}${T('k', '12 files', `color:${DIMW};margin-top:2px`)}</div></div>`, 'padding:0 24px 10px'))), 'Two agents', 'both keep the shrimp; the long name wraps'],
    s3: [dev(stack(
      railRow('work', shrimp(18, W, K, true), 'api', T('v', '2m', `font-size:15px;color:${S.work.dim}`), TOP),
      pane('need', 168, `<div class="m" style="gap:10px">${badged(shrimp(34, K, O, true), 34, disc('ask', 17, K, O, O))}${T('lab', 'DOCS')}</div>${T('v', QUESTION, 'font-size:28px;line-height:30px;margin-top:6px')}<div style="height:12px"></div>${ask('need')}`),
      railRow('calm', icon('bell', 18, W), 'Trash out', T('v', '19:00', 'font-size:15px'), BOT))), 'Three panes', 'shrimp, shrimp, bell: three kinds at a glance'],
    s4: [dev(stack(
      railRow('work', shrimp(18, W, K, true), 'api', T('v', '2m', `font-size:15px;color:${S.work.dim}`), TOP),
      railRow('note', shrimp(18, K, W, true), 'shrimp-firmware', mark('check', 16, K)),
      railRow('need', shrimp(18, K, O, true), 'docs', disc('ask', 18, K, O)),
      railRow('calm', icon('timer', 22, W), 'Pasta', `${T('v', '12:40', 'font-size:24px')}${edge(0.38)}`, 'position:relative', true),
      railRow('calm2', icon('bell', 18, W), 'Trash out', T('v', '19:00', 'font-size:15px')),
      railRow('calm', icon('mail', 18, W), 'Mail', T('v', '3', 'font-size:15px'), BOT))), 'Accordion of six', 'a column of icons; marks instead of words'],
    s5a: [dev(full(`${badged(shrimp(76, K, W), 76, disc('check', 34, K, W, W))}${T('v', 'api', 'font-size:60px;line-height:60px;margin-top:6px')}${T('det', '12 files changed', `color:${DIMW}`)}`), 'note'), 'Done', 'a check badge on the agent'],
    s5b: [dev(full(`${badged(shrimp(76, DIM, K), 76, disc('cross', 34, O, K, K))}${T('v', 'api', 'font-size:60px;line-height:60px;margin-top:6px')}${T('det', '3 tests failing', `color:${DIM}`)}`)), 'Failed', 'the shrimp pales, the cross is orange'],
    s5c: [dev(full(`${badged(icon('battery', 76, K, 2), 76, disc('warn', 36, K, W))}${T('v', '12<span style="font-size:28px">%</span>', 'font-size:60px;line-height:60px;margin-top:6px')}${T('det', 'Battery · plug me in', `color:${DIMW}`)}`), 'note'), 'Warning', 'new mark: a triangle badge'],
    s5d: [dev(full(`${badged(shrimp(76, K, W), 76, `<div style="background:${W};border-radius:50%;padding:2px">${disc('info', 30, K, W)}</div>`)}${T('v', 'Update ready', 'font-size:36px;line-height:38px;margin-top:10px')}${T('det', 'ShrimpOS 0.3 · tonight', `color:${DIMW}`)}`), 'note'), 'Info', 'new mark: a ring with an i'],
  },
};

// ---- C · Headline ----------------------------------------------------------------------------
const byline = (s, glyph, who, when, extra = '') => `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;${extra}"><div class="m" style="gap:6px;min-width:0">${glyph}${T('lab el', who, `color:${S[s].dim};white-space:nowrap`)}</div>${when ? T('lab', when, `color:${S[s].dim};white-space:nowrap;letter-spacing:0.02em`) : ''}</div>`;
const newsRow = (s, glyph, name, right, extra = '', strong) => row(s, 34, `<div class="m" style="gap:7px;min-width:0">${glyph}${T('k el', name, strong ? 'font-size:15px;font-weight:700' : `color:${S[s].dim};font-size:14px`)}</div>${right}`, extra);
const headline = {
  key: 'C', letter: 'C', name: 'Headline', file: 'R5Headline',
  idea: 'Each pane is a small news item: a byline the OS draws (who made it, since when) and a headline the widget writes in plain words. Words carry it; icons only sign it.',
  answers: [
    ['Hierarchy', 'state = the surface › the headline (what is happening, or what it needs) › the byline: kind icon, name, time › detail.'],
    ['Fixed, prioritised, may drop', 'the byline is fixed and drawn by the OS, so every source is signed the same way; in a strip it is the left half. The headline never drops; it takes a short form. Detail shows at full only.'],
    ['Freedom', 'the widget owns the words of the headline and nothing else. Marks ride with the headline and are checked against the status, as in B.'],
    ['Icons and words', 'words first. Kind icons are small (14 to 16) and only in the byline. Four marks as discs: check, cross, warning (a triangle), info (a ring).'],
    ['What changes', 'catalog: Widget gets source (kind, name) and since; Value may be a short sentence and needs a short form; Result gets warning and info. Drop table: a Byline row at every size; Shrimp leaves the panes. Agent widget: the hub turns the last tool into a phrase ("Running tests"); name and elapsed move into the byline.'],
  ],
  frames: {
    s1: [dev(full(`${byline('work', shrimp(16, S.work.dim, GREY, true), 'API · FIX-AUTH', '2m 14s')}${T('v', 'Running tests', 'font-size:44px;line-height:46px;margin-top:10px')}${T('det', 'bun test · 14 calls', `color:${S.work.dim};margin-top:10px`)}`), 'work'), 'One agent', 'what it is doing is the hero'],
    s2: [dev(stack(
      pane('work', 119, `${byline('work', shrimp(16, S.work.dim, GREY, true), 'API · FIX-AUTH', '2m')}${T('v', 'Running tests', 'font-size:32px;line-height:33px;margin-top:5px')}`, 'padding-top:10px'),
      pane('note', 119, `${byline('note', shrimp(16, DIMW, W, true), 'SHRIMP-FIRMWARE', '4m')}<div class="m" style="gap:10px;margin-top:8px">${disc('check', 34, K, W)}${T('v', 'Tests pass', 'font-size:28px;white-space:nowrap')}</div>`, 'padding-bottom:10px'))), 'Two agents', 'name length no longer matters; the branch gives way'],
    s3: [dev(stack(
      newsRow('work', shrimp(15, S.work.dim, GREY, true), 'api', T('v', 'Running tests', 'font-size:15px'), TOP),
      pane('need', 168, `${byline('need', shrimp(16, K, O, true), 'DOCS · MAIN', '40s')}${T('v', QUESTION, 'font-size:28px;line-height:30px;margin-top:6px')}<div style="height:14px"></div>${ask('need')}`),
      newsRow('calm', icon('bell', 15, DIM), 'Trash out', T('v', '19:00', 'font-size:15px'), BOT, true))), 'Three panes', 'every pane is signed; in a strip the icon signs for the app'],
    s4: [dev(stack(
      newsRow('work', shrimp(15, S.work.dim, GREY, true), 'api', T('v', 'Running tests', 'font-size:15px'), TOP),
      newsRow('note', shrimp(15, DIMW, W, true), 'shrimp-firmware', `<div class="m" style="gap:5px">${mark('check', 14, K)}${T('v', 'pass', 'font-size:15px')}</div>`),
      newsRow('need', shrimp(15, K, O, true), 'docs', T('v', 'Delete dist?', 'font-size:15px')),
      row('calm', 60, `<div class="m" style="gap:7px">${icon('timer', 15, DIM)}${T('k', 'Pasta', `color:${DIM}`)}</div>${T('v', '12:40', 'font-size:24px')}${edge(0.38)}`, 'position:relative'),
      newsRow('calm2', icon('bell', 15, DIM), 'Trash out', T('v', '19:00', 'font-size:15px'), '', true),
      newsRow('calm', icon('mail', 15, DIM), 'Mail', T('v', '3 unread', 'font-size:15px'), BOT))), 'Accordion of six', 'the most to read; headlines shorten, a long name is cut'],
    s5a: [dev(full(`${byline('note', shrimp(16, DIMW, W, true), 'API · FIX-AUTH', 'now')}<div style="height:12px"></div>${disc('check', 44, K, W)}${T('v', 'Tests pass', 'font-size:44px;line-height:46px;margin-top:8px')}${T('det', '12 files changed', `color:${DIMW}`)}`), 'note'), 'Done', 'the news, not "Done"'],
    s5b: [dev(full(`${byline('calm', shrimp(16, DIM, K, true), 'API · FIX-AUTH', 'now')}<div style="height:12px"></div>${disc('cross', 44, O, K)}${T('v', '3 tests fail', 'font-size:36px;line-height:38px;margin-top:8px;white-space:nowrap')}${T('det', 'auth.test.ts', `color:${DIM}`)}`)), 'Failed', 'what failed, in words'],
    s5c: [dev(full(`${byline('note', icon('battery', 16, DIMW), 'DEVICE', 'now')}<div style="height:12px"></div>${disc('warn', 44, K, W)}${T('v', 'Battery 12%', 'font-size:36px;line-height:38px;margin-top:8px;white-space:nowrap')}${T('det', 'Plug me in', `color:${DIMW}`)}`), 'note'), 'Warning', 'new mark: a triangle'],
    s5d: [dev(full(`${byline('note', shrimp(16, DIMW, W, true), 'SHRIMP', 'now')}<div style="height:12px"></div>${disc('info', 44, K, W)}${T('v', 'Update ready', 'font-size:44px;line-height:46px;margin-top:8px')}${T('det', 'ShrimpOS 0.3 · tonight', `color:${DIMW}`)}`), 'note'), 'Info', 'new mark: a ring with an i'],
  },
};

// ---- D · Crew --------------------------------------------------------------------------------
const member = (bg, glyph, name, detail, dim) => `<div class="m" style="gap:12px">${tile(52, bg, glyph)}<div style="min-width:0">${T('v', name, 'font-size:22px;line-height:24px')}${T('k', detail, `color:${dim};margin-top:1px;white-space:nowrap`)}</div></div>`;
const crew = {
  key: 'D', letter: 'D', name: 'Crew', file: 'R5Crew',
  idea: 'Widgets of one kind share a pane. Your agents become a crew: each one a tile in its status colour. A name shows when there is room; whoever has news or a question steps out into a pane of its own.',
  answers: [
    ['Hierarchy', 'on the screen first: kinds › each member\'s state (the colour of its tile) › the one with news (its own pane: name and hero) › names › detail.'],
    ['Fixed, prioritised, may drop', 'tiles are fixed and never drop. Names show for up to two members, details at full. An ask always gets a pane.'],
    ['Freedom', 'the least: an agent cannot claim a pane while it only works. Marks sit inside the tile, checked against the status as in B.'],
    ['Icons and words', 'the shrimp tile is an agent and its colour is the state: grey works, white is done, orange asks. The four surface colours read when tiny; eyes do not have to. Four marks, drawn in the tile.'],
    ['What changes', 'the most. Scene policy: group panes (an ADR; bends "one widget, one pane" and "the surface travels with the widget", which holds only for a pane of one). Catalog: Widget gets kind. Drop table: a tile form at every size. Agent widget: Label = project, a status, Detail; the hub no longer writes a Value.'],
  ],
  frames: {
    s1: [dev(full(`${tile(64, W, shrimp(46, K, W))}${T('v', 'api', 'font-size:72px;line-height:70px;margin-top:8px')}${T('det', 'fix-auth', `color:${S.work.dim};margin-top:2px`)}${T('det', 'bun test · 2m 14s', `color:${S.work.dim}`)}`), 'work'), 'One agent', 'a pane of one keeps its surface'],
    s2: [dev(full(`${T('lab', 'AGENTS · 2', `color:${DIM}`)}<div style="height:14px"></div>${member(GREY, shrimp(38, W, GREY), 'api', 'bun test · 2m', DIM)}<div style="height:14px"></div>${member(W, shrimp(38, K, W), 'shrimp-<br>firmware', '12 files', DIM)}`, 'padding:0 24px')), 'Two agents', 'one crew pane instead of a split'],
    s3: [dev(stack(
      row('calm', 34, `<div class="m" style="gap:9px">${tile(22, GREY, shrimp(16, W, GREY, true))}${T('k', 'api', 'font-size:15px')}</div>${T('v', '2m', `font-size:15px;color:${DIM}`)}`, TOP),
      pane('need', 168, `<div class="m" style="gap:10px">${tile(32, K, shrimp(23, O, K, true))}${T('lab', 'DOCS ASKS')}</div>${T('v', QUESTION, 'font-size:28px;line-height:30px;margin-top:6px')}<div style="height:12px"></div>${ask('need')}`),
      row('calm', 34, `<div class="m" style="gap:9px">${icon('bell', 18, W)}${T('k', 'Trash out', 'font-size:15px')}</div>${T('v', '19:00', 'font-size:15px')}`, BOT))), 'Three panes', 'the ask steps out of the crew'],
    s4: [dev(stack(
      row('calm', 58.5, `${T('k', 'Agents', `color:${DIM}`)}<div class="m" style="gap:6px">${tile(34, GREY, shrimp(25, W, GREY, true))}${tile(34, W, shrimp(25, K, W, true))}${tile(34, O, shrimp(25, K, O, true))}</div>`, 'padding-top:8px'),
      row('calm2', 58.5, `<div class="m" style="gap:10px">${icon('timer', 22, W)}${T('k', 'Pasta', `color:${DIM}`)}</div>${T('v', '12:40', 'font-size:24px')}${edge(0.38)}`, 'position:relative'),
      row('calm', 58.5, `<div class="m" style="gap:10px">${icon('bell', 22, W)}${T('k', 'Trash out', `color:${DIM}`)}</div>${T('v', '19:00', 'font-size:24px')}`),
      row('calm2', 58.5, `<div class="m" style="gap:10px">${icon('mail', 22, W)}${T('k', 'Mail', `color:${DIM}`)}</div>${T('v', '3', 'font-size:24px')}`, 'padding-bottom:8px'))), 'Six widgets, four panes', 'no accordion; three agents are three tiles, no names'],
    s5a: [dev(full(`${tile(56, K, mark('check', 32, W))}${T('v', 'api', 'font-size:72px;line-height:70px;margin-top:8px')}${T('det', '12 files changed', `color:${DIMW};margin-top:2px`)}`), 'note'), 'Done', 'it steps out, white, the mark in its tile'],
    s5b: [dev(full(`${tile(56, O, mark('cross', 32, K))}${T('v', 'api', 'font-size:72px;line-height:70px;margin-top:8px')}${T('det', '3 tests failing', `color:${DIM};margin-top:2px`)}`)), 'Failed', 'an orange tile on black'],
    s5c: [dev(full(`${tile(56, K, `<div style="font:700 36px/1 'Space Grotesk',sans-serif;color:${W}">!</div>`)}${T('v', '12<span style="font-size:28px">%</span>', 'font-size:72px;line-height:70px;margin-top:8px')}${T('det', 'Battery · plug me in', `color:${DIMW};margin-top:2px`)}`), 'note'), 'Warning', 'new mark: ! in the tile'],
    s5d: [dev(full(`${tile(56, K, `<div style="font:700 36px/1 'Space Grotesk',sans-serif;color:${W}">i</div>`)}${T('v', 'Update ready', 'font-size:36px;line-height:38px;margin-top:10px')}${T('det', 'ShrimpOS 0.3 · tonight', `color:${DIMW};margin-top:2px`)}`), 'note'), 'Info', 'new mark: i in the tile'],
  },
};

const DIRS = [today, nameFirst, rail, headline, crew];
const SCREENS = [
  ['s1', 'One agent, full screen', 'Working on api · fix-auth, running bun test for 2m 14s.', 'What is the biggest thing on the screen, and is it something the grey surface does not already say?'],
  ['s2', 'Two agents, split', 'api · fix-auth is working; shrimp-firmware · main is done.', 'Do the two halves look like the same kind of thing, although one name is five times as long?'],
  ['s3', 'Three panes', 'An agent working, an agent that asks (two choices), a reminder from the Reminders app.', 'Can you tell which pane is an agent and which is a reminder, and who is asking?'],
  ['s4', 'Six widgets', 'Three agents (working, done, asks), a timer (open), a reminder, unread mail.', 'Strips are 34 units high. How much can you read at arm\'s length, and what tells the six apart?'],
];

// ---- boards ----------------------------------------------------------------------------------
const CSS = `body{margin:0}
.cell{display:flex;flex-direction:column;gap:22px;width:240px}
.dev{width:240px;height:240px;border-radius:46px;overflow:hidden;position:relative;background:#000;color:#F4EFE8;box-shadow:0 0 0 9px #0a0a0b,0 0 0 13px #fbfbfb,0 0 0 14px #bdbdbd;font-family:'Space Grotesk',sans-serif}
.full{position:absolute;inset:0;box-sizing:border-box;padding:0 30px;display:flex;flex-direction:column;justify-content:center}
.stack{position:absolute;inset:0;display:flex;flex-direction:column;gap:2px;background:#000}
.pane{box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;padding:0 30px;flex:none}
.r{box-sizing:border-box;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 30px;flex:none}
.k{font-size:15px;font-weight:600;line-height:1.25}
.v{font-weight:700;letter-spacing:-0.03em}
.lab{font-size:12px;line-height:15px;font-weight:700;letter-spacing:0.08em}
.det{font-size:16px;line-height:22px;font-weight:500}
.m{display:flex;align-items:center;gap:7px}
.r .k,.r .v{white-space:nowrap}
.el{overflow:hidden;text-overflow:ellipsis;min-width:0}
.btns{display:flex;gap:10px}
.btn{flex:1;height:46px;box-sizing:border-box;border-radius:23px;border:2px solid;display:flex;align-items:center;justify-content:center;font-weight:600;font-size:17px}
.cap{font:600 13px/18px Inter,sans-serif;color:#161616}
.cap span{font-weight:400;color:#5a5a5a}
.tag{font:700 12px/16px Inter,sans-serif;letter-spacing:0.06em;color:#B23A0A}
.grid{display:grid;grid-template-columns:240px 240px;gap:52px 88px;padding:0 20px}
.q{font:400 14px/20px Inter,sans-serif;color:#3a3a3a;margin:0}
.q b{color:#111;font-weight:600}`;

const board = (title, w, h, over, h1, sub, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=Space+Grotesk:wght@400;500;600;700&amp;display=swap" rel="stylesheet">
<style>
${CSS}
</style>
</helmet>
<div style="width: ${w}px; height: ${h}px; box-sizing: border-box; padding: 56px; background: #E8E8E6; font-family: Inter, sans-serif; display: flex; flex-direction: column; gap: 40px">
<div style="display: flex; flex-direction: column; gap: 6px">
<div style="font-size: 13px; font-weight: 600; letter-spacing: 0.08em; color: #B23A0A">${over}</div>
<h1 style="margin: 0; font-family: 'Space Grotesk', sans-serif; font-weight: 600; font-size: 40px; line-height: 44px; color: #111">${h1}</h1>
<p style="margin: 0; font-size: 16px; line-height: 22px; color: #4a4a4a">${sub}</p>
</div>
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"accent":{"editor":"color","default":"#FF6A3D","options":["#FF6A3D","#FF8FA3","#FFD23F","#7CE0C3"]},"$preview":{"width":${w},"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return { accent: this.props.accent ?? '#FF6A3D' };
}
}
</script>
</body>
</html>
`;

const cell = ([html, bold, rest], tag) => `<div class="cell">${tag ? `<div class="tag">${tag}</div>` : ''}${html}<div class="cap">${bold} <span>· ${rest}</span></div></div>`;
const label = (d) => (d.letter === '0' ? 'TODAY' : `${d.letter} · ${d.name.toUpperCase()}`);
const ORDER = ['s1', 's2', 's3', 's4', 's5a', 's5b', 's5c', 's5d'];
const NUM = { s1: '1', s2: '2', s3: '3', s4: '4', s5a: '5', s5b: '5', s5c: '5', s5d: '5' };
const HEIGHT = { R5Today: 1900, R5Name: 2050, R5Rail: 2080, R5Headline: 2080, R5Crew: 2120, s1: 1420, s2: 1420, s3: 1420, s4: 1420, s5: 3700 };

if (require.main === module) {
const written = [];
const write = (file, html) => { fs.writeFileSync(path.join(OUT, `${file}.dc.html`), html); written.push(file); };

for (const d of DIRS) {
  const grid = `<div class="grid">${ORDER.map((k) => cell(d.frames[k], `SCREEN ${NUM[k]}`)).join('\n')}</div>`;
  const answers = `<div style="display:flex;flex-direction:column;gap:10px">${d.answers.map(([q, a]) => `<p class="q"><b>${q}:</b> ${a}</p>`).join('')}</div>`;
  const h1 = d.letter === '0' ? 'Today' : `${d.letter} · ${d.name}`;
  write(d.file, board(`Round 5 ${d.name}`, 720, HEIGHT[d.file], d.letter === '0' ? 'ROUND 5 · HIERARCHY · BASELINE' : `ROUND 5 · HIERARCHY · DIRECTION ${d.letter}`, h1, d.idea, `${grid}\n${answers}`));
}
SCREENS.forEach(([k, name, what, look], i) => {
  const cells = DIRS.map((d) => cell(d.frames[k], label(d)));
  const note = `<div class="cell" style="justify-content:center"><p class="q"><b>Look for:</b> ${look}</p></div>`;
  write(`R5Screen${i + 1}`, board(`Round 5 screen ${i + 1}`, 720, HEIGHT[k], `ROUND 5 · HIERARCHY · SCREEN ${i + 1} OF 5`, name, what, `<div class="grid">${cells.join('\n')}\n${note}</div>`));
});
{
  const blocks = DIRS.map((d) => `<div style="display:flex;flex-direction:column;gap:22px"><div class="tag" style="font-size:14px;padding:0 20px">${label(d)}</div><div class="grid">${['s5a', 's5b', 's5c', 's5d'].map((k) => cell(d.frames[k])).join('\n')}</div></div>`);
  write('R5Screen5', board('Round 5 screen 5', 720, HEIGHT.s5, 'ROUND 5 · HIERARCHY · SCREEN 5 OF 5', 'Outcomes and marks', 'Done, failed, and what a warning and an info would look like. Look for: can you tell the four apart without reading?', blocks.join('\n')));
}
console.log(written.length, 'boards written:', written.join(' '));
}

module.exports = { W, K, O, DIM, GREY, CALM2, DIMW, S, shrimp, icon, mark, disc, dev, full, stack, T, edge, CSS, board, cell, today };
