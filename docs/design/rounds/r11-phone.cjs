// Round 11: the phone app's screens (the phone app becomes useful). Round 6's language (A · Ember
// refined, as built in packages/app) with its pieces restated here so that type can grow (the
// phone's larger text) and a screen can also be a column of a desktop window. r11-boards.cjs puts
// them on boards. Everything in them is invented. See round-11-phone.md.
const { O, W, K, ic, kicon, rising, mini, SCREEN, statusIOS, homeBar } = require('./r6-kit.cjs');

const OFF_O = '#C9502C';
const VARS = (dark) => (dark
  ? `--bg:${K};--bg2:#1A1816;--fg:${W};--dim:#8A8580;--off:#5A5652;--inv:${W};--oninv:${K}`
  : `--bg:${W};--bg2:#E9E3DA;--fg:${K};--dim:#5A5652;--off:#B4AEA6;--inv:${K};--oninv:${W}`);
const NEED = `--bg:${O};--bg2:${OFF_O};--fg:${K};--dim:${K};--off:${OFF_O};--inv:${K};--oninv:${O}`;
// Type: size / line height / weight / tracking, times --t (1, or 1.25 for the larger text).
const ty = (s, l, w, ls = 0) => `font-size:calc(var(--t)*${s}px);line-height:calc(var(--t)*${l}px);font-weight:${w};letter-spacing:${ls}em`;

const css = `
.ph{width:390px;height:844px;border-radius:50px;overflow:hidden;position:relative;flex:none;box-shadow:0 0 0 8px #0a0a0b,0 0 0 9px #bdbdbd;-webkit-font-smoothing:antialiased;text-align:left}
.ph *,.win *{box-sizing:border-box}
.s{--t:1;position:absolute;inset:0;font-family:'Space Grotesk',sans-serif;color:var(--fg);background:var(--bg);display:flex;flex-direction:column;overflow:hidden}
.s svg{flex:none}
.top{padding:66px 28px 0;flex:none}
.by{display:flex;align-items:center;gap:10px;min-height:26px}
.by b{${ty(17, 22, 600)};flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.by span{${ty(15, 22, 500)};color:var(--dim);white-space:nowrap}
.h{${ty(44, 46, 700, -0.035)};margin:14px 0 0;overflow-wrap:break-word}
.sub{${ty(17, 23, 500)};color:var(--dim);margin-top:8px}
.body{flex:1;display:flex;flex-direction:column;margin-top:22px;min-height:0;overflow:hidden}
.pane{--pb:var(--bg);position:relative;padding:14px 28px;display:flex;align-items:center;gap:16px;background:var(--pb);color:var(--fg);flex:none}
.pane.alt{--pb:var(--bg2)}
.pane.need{${NEED};--pb:${O}}
.pane.news{box-shadow:inset 0 2px 0 var(--fg),inset 0 -2px 0 var(--fg)}
.pane.open::before{content:'';position:absolute;left:0;top:0;bottom:0;width:6px;background:var(--fg)}
.c{flex:1;min-width:0}
.n{${ty(26, 30, 700, -0.025)};overflow-wrap:break-word}
.n2{${ty(22, 26, 700, -0.02)};overflow-wrap:break-word}
.d{${ty(16, 21, 500)};color:var(--dim)}
.d.f{color:var(--fg)}
.x{${ty(15, 20, 500)};color:var(--dim)}
.lab{${ty(12, 15, 700, 0.08)};color:var(--dim)}
.t{${ty(18, 24, 600, -0.01)}}
.p{${ty(17, 25, 500)}}
.strip{flex:none;display:flex;align-items:center;gap:10px;padding:12px 24px 30px;position:relative;z-index:2}
.key{min-height:56px;min-width:56px;border-radius:32px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;gap:8px;${ty(18, 24, 600)};white-space:nowrap;flex:none}
.key.fill{background:var(--inv);color:var(--oninv);border-color:var(--inv);padding:0 26px}
.key.line{padding:0 22px}
.key.dim{border-color:var(--off);color:var(--off);padding:0 22px}
.key.talk{flex:1;min-height:60px;min-width:0;padding:0 12px;gap:10px}
.sp{flex:1}
.chip{height:36px;border-radius:18px;border:2px solid var(--fg);padding:0 14px;display:flex;align-items:center;gap:7px;${ty(15, 20, 600)};white-space:nowrap;flex:none}
.by .chip{margin:-5px 0}
.chip.on{background:var(--inv);color:var(--oninv);border-color:var(--inv)}
.seg{display:flex;min-height:34px;border-radius:17px;border:2px solid var(--fg);padding:2px;flex:none;${ty(15, 20, 600)}}
.seg span{min-width:52px;padding:3px 8px;display:flex;align-items:center;justify-content:center;border-radius:13px}
.seg span.on{background:var(--inv);color:var(--oninv)}
.seg.w{min-height:44px;border-radius:22px;margin-top:10px}
.seg.w span{flex:1;border-radius:18px}
.row{display:flex;align-items:center;justify-content:space-between;min-height:44px;gap:12px}
.disc{width:40px;height:40px;border-radius:20px;border:2px solid var(--fg);display:flex;align-items:center;justify-content:center;flex:none}
.disc.fill{background:var(--inv);border-color:var(--inv)}
.stage{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;min-height:0}
.stage+.strip{background:var(--bg2)}
.said{align-self:stretch;padding:0 28px;flex:none}
.said .n2{margin-top:6px}
.hist{flex:1;min-height:0;align-self:stretch;overflow:hidden;padding:0 28px;display:flex;flex-direction:column;gap:12px}
.hist>*{flex:none}
.tm{${ty(15, 20, 500)};color:var(--dim);display:flex;align-items:center;gap:12px}
.tm::after{content:'';flex:1;height:2px;background:var(--bg2)}
*+.tm{margin-top:12px}
.me{align-self:flex-end;max-width:296px;background:var(--bg2);border-radius:22px;padding:11px 18px 12px;${ty(18, 24, 600, -0.01)}}
.it{align-self:flex-start;max-width:306px;${ty(18, 25, 600, -0.01)}}
.ev{${ty(15, 20, 500)};color:var(--dim);display:flex;align-items:center;gap:8px}
.hint{flex:1;text-align:center;${ty(17, 22, 600)};color:var(--dim);white-space:nowrap}
.float{position:absolute;z-index:5;left:0;right:0;display:flex;justify-content:center}
.bub{position:relative;flex:none;width:max-content;max-width:334px;background:var(--inv);color:var(--oninv);border-radius:30px;padding:17px 24px 19px;margin-bottom:22px;${ty(24, 29, 700, -0.02)}}
.bub::after{content:'';position:absolute;left:50%;bottom:-10px;margin-left:-11px;border:11px solid transparent;border-top-color:var(--inv);border-bottom:0}
.bub.quiet::after{display:none}
.waves{display:flex;align-items:center;gap:8px;height:58px}
.waves i{width:7px;border-radius:4px;background:var(--oninv)}
.dots{display:flex;gap:10px;height:24px;align-items:center}
.dots i{width:11px;height:11px;border-radius:6px;background:var(--oninv)}
.field{border-radius:22px;border:2px solid var(--fg);padding:12px 18px;${ty(18, 24, 600)};overflow-wrap:anywhere}
.field i{display:inline-block;width:2px;height:calc(var(--t)*22px);background:${O};vertical-align:text-bottom;margin-left:1px}
.warnl{display:flex;gap:10px;align-items:flex-start;${ty(16, 21, 600)}}
.md{padding:0 28px;display:flex;flex-direction:column;gap:14px}
.md h3{${ty(22, 26, 700, -0.02)};margin:8px 0 0}
.md ul{margin:0;padding:0 0 0 20px;${ty(17, 25, 500)}}
.scrim{position:absolute;inset:0;background:#000;opacity:.48;z-index:3}
.sheet{position:absolute;left:0;right:0;bottom:0;top:64px;border-radius:32px 32px 0 0;background:var(--bg);z-index:4;display:flex;flex-direction:column;overflow:hidden}
.sheet .top{padding-top:26px}
.undo{margin:0 16px;border-radius:30px;background:var(--inv);color:var(--oninv);min-height:56px;display:flex;align-items:center;gap:12px;padding:5px 6px 5px 22px;${ty(16, 21, 600)};flex:none}
.undo b{margin-left:auto;border:2px solid var(--oninv);border-radius:24px;padding:9px 18px;font-weight:600}
.win{width:1280px;height:800px;position:relative;overflow:hidden;background:var(--bg);display:flex;justify-content:center;-webkit-font-smoothing:antialiased;text-align:left}
.win .cl{position:relative;height:800px;flex:none}
.win .top{padding-top:12px}
.win .strip{padding-bottom:16px}
.win .sheet{left:50%;right:auto;top:50%;bottom:auto;width:520px;height:640px;margin:-320px 0 0 -260px;border-radius:32px}`;

// ---- small pieces -------------------------------------------------------------------------------
const FG = 'var(--fg)', PB = 'var(--pb,var(--bg))', INV = 'var(--inv)', ON = 'var(--oninv)', DIMC = 'var(--dim)';
const MIC = (s, c) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" aria-label="microphone"><rect x="8.4" y="2.6" width="7.2" height="12" rx="3.6" fill="${c}" stroke="none"/><path d="M4.8 11.4a7.2 7.2 0 0 0 14.4 0M12 18.6v3"/></svg>`;
const WARN = (s, c, k) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-label="warning"><path d="M12 2.6l10 17.6a1 1 0 0 1-.9 1.5H2.9a1 1 0 0 1-.9-1.5z" fill="${c}" stroke="${c}" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 9v5.4M12 17.8v.01" stroke="${k}" stroke-width="2.4" stroke-linecap="round"/></svg>`;
const SHEET = (s, c, k) => `<svg viewBox="0 0 24 24" width="${s}" height="${s}" aria-label="a page"><path d="M4 4.4A2.8 2.8 0 0 1 6.8 1.6h7.4L20 7.4v12.2a2.8 2.8 0 0 1-2.8 2.8H6.8A2.8 2.8 0 0 1 4 19.6z" fill="${c}"/><path d="M8 11.4h8M8 16h5" stroke="${k}" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const icon = (kind, size = 34, c = FG, k = PB) => (kind === 'sheet' ? SHEET(size, c, k) : kind === 'mic' ? MIC(size, c) : kind === 'stack' ? ic('stack', size, c, 2.4) : kicon(kind, size, c, k));
const col = (...inner) => `<div class="c">${inner.join('')}</div>`;
const chev = ic('chev', 24, DIMC, 2.6);
const pane = (cls, inner, style = '') => `<div class="pane ${cls}"${style ? ` style="${style}"` : ''}>${inner}</div>`;
const nav = (cls, kind, name, detail, right = chev) => pane(cls, `${icon(kind)}${col(`<div class="n">${name}</div>`, `<div class="d">${detail}</div>`)}${right}`, 'min-height:84px');
const seg = (a, b, first = true) => `<div class="seg"><span class="${first ? 'on' : ''}">${a}</span><span class="${first ? '' : 'on'}">${b}</span></div>`;
const seg3 = (list, on) => `<div class="seg w">${list.map((t, i) => `<span class="${i === on ? 'on' : ''}">${t}</span>`).join('')}</div>`;
const tick = (on) => `<div class="disc${on ? ' fill' : ''}">${on ? ic('check', 22, ON, 3) : ''}</div>`;
const plus = `<div class="disc">${ic('plus', 22, FG, 2.6)}</div>`;
const opt = (lab, name, detail, right = chev) => `${col(`<div class="lab">${lab}</div>`, `<div class="n2" style="margin-top:4px">${name}</div>`, detail ? `<div class="d">${detail}</div>` : '')}${right}`;
const lock = ic('lock', 22, DIMC, 2.4);
const thumb = (px, name) => { const [html, bg] = (MY[name] || SCREEN[name])(); return mini(px, bg === O ? `<div style="color:#000">${html}</div>` : html, bg); };
// The shrimp's own screens this round adds.
const dfull = (inner) => `<div style="position:absolute;inset:0;box-sizing:border-box;padding:0 30px;display:flex;flex-direction:column;justify-content:center">${inner}</div>`;
const dby = (kind, name, c, k, right = '') => `<div style="display:flex;align-items:center;gap:8px;height:22px;margin-bottom:8px">${kicon(kind, 22, c, k)}<div style="font-size:15px;line-height:19px;font-weight:600;flex:1;white-space:nowrap">${name}</div><div style="font-size:14px;font-weight:500;opacity:.6">${right}</div></div>`;
const MY = {
  pasta: () => SCREEN.pasta().map((x) => x.replace('18:52', '9:53')), // 12:40 left at the phones' 9:41
  robin: () => [dfull(`${dby('reminder', 'Reminders', W, K, 'now')}<div style="font-size:30px;line-height:33px;font-weight:700;letter-spacing:-0.03em">Leave for dinner</div><div style="font-size:16px;line-height:22px;font-weight:500;color:#8A8580;margin-top:6px">Friday at 18:00</div>`), K],
};

// ---- strips -------------------------------------------------------------------------------------
const back = `<div class="key">${ic('back', 24, FG, 2.6)}</div>`;
const close = `<div class="key">${ic('close', 24, FG, 2.6)}</div>`;
const board = `<div class="key">${ic('keyboard', 26, FG, 2.2)}</div>`;
// The key shows the shrimp; a tap makes it rise and become the pill (R11Morph).
const talkKey = (text = 'Talk', cls = 'fill') => `<div class="key talk ${cls}">${icon('agent', 28, cls === 'fill' ? ON : 'currentColor', cls === 'fill' ? INV : PB)}${text}</div>`;
const hint = (text) => `<div class="hint">${text}</div>`;
const act = (text, cls = 'fill') => `<div class="key ${cls}">${text}</div>`;
const strip = (...keys) => `<div class="strip">${keys.join('')}</div>`;
const acts = (...keys) => strip(back, '<div class="sp"></div>', ...keys);
const boardOff = board.replace('class="key"', 'class="key dim" style="padding:0"').replaceAll(FG, 'var(--off)');
// While the shrimp is up its key is gone from the strip: a word says what a tap does.
const stageStrip = (text, cls) => strip(close, text === undefined ? talkKey() : hint(text), cls === 'dim' ? boardOff : board);

// ---- the frame ----------------------------------------------------------------------------------
// o: {kind, name, right, head, sub, body, strip, need, big (larger text), kb (keyboard up),
// over (a sheet over it)}. `screen` is the content alone: a phone or a column of a window.
const inner = (dark, o) => `<div class="s" style="${o.need ? NEED : VARS(dark)}${o.big ? ';--t:1.25' : ''}${o.kb ? ';bottom:302px' : ''}">
<div class="top"><div class="by">${icon(o.kind, 24, FG, 'var(--bg)')}<b>${o.name}</b>${o.chip ? `<div class="chip">${o.chip}</div>` : `<span>${o.right ?? ''}</span>`}</div>${o.head ? `<div class="h">${o.head}</div>` : ''}${o.sub ? `<div class="sub">${o.sub}</div>` : ''}</div>
${o.stage ? `${o.stage}` : `<div class="body"${o.faintBody ? ` style="opacity:${o.faintBody}"` : ''}>${o.body ?? ''}</div>`}${o.undo ?? ''}${o.strip ?? ''}${o.float ?? ''}</div>`;
const sheetOf = (dark, o) => `<div class="scrim"></div><div class="sheet" style="${VARS(dark)};--t:1;color:var(--fg);font-family:'Space Grotesk',sans-serif">
<div class="top"><div class="by">${icon(o.kind, 24, FG, 'var(--bg)')}<b>${o.name}</b><span>${o.right ?? ''}</span></div><div class="h">${o.head}</div>${o.sub ? `<div class="sub">${o.sub}</div>` : ''}</div><div class="body">${o.body}</div>${o.strip}</div>`;
// The system's letters, drawn roughly: they belong to the phone.
const letters = (dark) => {
  const bg = dark ? '#2B2B2D' : '#D3D5DB', kc = dark ? '#6D6D70' : '#FFFFFF', kd = dark ? '#47474A' : '#ABB0BA', fg = dark ? '#fff' : '#000';
  const k = (c, w = 'flex:1', b = kc) => `<div style="${w};height:43px;border-radius:6px;background:${b};box-shadow:0 1px 0 rgba(0,0,0,.3);display:flex;align-items:center;justify-content:center;font-size:${c.length > 1 ? 16 : 23}px;color:${fg}">${c}</div>`;
  const r = (s, pad = 0) => `<div style="display:flex;gap:6px;padding:0 ${pad}px">${s}</div>`;
  return `<div style="position:absolute;left:0;right:0;bottom:0;height:302px;background:${bg};padding:10px 4px 0;font-family:Inter,sans-serif;display:flex;flex-direction:column;gap:11px;z-index:9">${r([...'qwertyuiop'].map((c) => k(c)).join(''))}${r([...'asdfghjkl'].map((c) => k(c)).join(''), 18)}${r(k('', 'width:42px', kd) + '<div style="width:6px"></div>' + [...'zxcvbnm'].map((c) => k(c)).join('') + '<div style="width:6px"></div>' + k('', 'width:42px', kd))}${r(k('123', 'width:88px', kd) + k('space') + k('return', 'width:88px', kd))}</div>`;
};
const phone = (dark, o, over) => {
  const light = o.need ? K : dark ? W : K;
  return `<div class="ph" style="background:${o.need ? O : dark ? K : W}">${statusIOS(over && !o.sheetKb ? W : light)}${inner(dark, o)}${over ? sheetOf(dark, over) : ''}${o.kb || o.sheetKb ? letters(dark) : ''}${homeBar(o.kb || o.sheetKb || !o.need ? (dark ? W : K) : K)}</div>`;
};
// A desktop window: the place beside the place back goes to (packages/app/src/nav/layout.ts).
const win = (dark, left, right, over) => `<div class="win" style="${VARS(dark)}"><div class="cl" style="width:440px">${inner(dark, left)}</div><div class="cl" style="width:720px">${inner(dark, right)}</div>${over ? sheetOf(dark, over) : ''}</div>`;

// ---- home ---------------------------------------------------------------------------------------
const HUB = 'Home hub', REPORT = 'Quiet fans for the bedroom';
const askPane = (o = {}) => pane(`need${o.open ? ' open' : ''}`, `${col(`<div style="display:flex;align-items:center;gap:8px">${icon('mail', 22)}<div class="x" style="font-weight:600;color:#000">Mail</div></div>`, '<div class="n" style="margin-top:8px">Send mail to Robin?</div>', `<div class="d" style="margin-top:4px">${o.where ?? 'Also on Desk · just now'}</div>`)}<div class="disc fill" style="width:48px;height:48px;border-radius:24px">${ic('arrow', 24, O, 2.6)}</div>`, 'min-height:136px');
const shrimpPane = (o = {}) => pane('alt', `${thumb(116, o.shows ?? 'pasta')}${col(`<div class="n" style="font-size:calc(var(--t)*30px);line-height:calc(var(--t)*34px)">${o.shrimp ?? 'Desk'}</div>`, `<div class="d" style="margin-top:2px">${o.where ?? 'On your desk · 83%'}</div>`, `<div class="t" style="font-size:calc(var(--t)*17px);line-height:calc(var(--t)*22px);margin-top:8px">${o.showing ?? 'Pasta timer, 12:40 left'}</div>`)}`, 'min-height:156px');
const sentPane = (o = {}) => (o.news
  ? pane(`news${o.open === 'sent' ? ' open' : ''}`, `${icon('sheet')}${col('<div class="lab">SENT TO YOU · 1 NEW</div>', `<div class="n2" style="margin-top:4px">${o.title ?? REPORT}</div>`, '<div class="d">From your assistant · 2 min ago</div>')}${chev}`, 'min-height:108px')
  : nav(o.open === 'sent' ? 'open' : '', 'sheet', 'Sent to you', o.sent ?? '2 from this week'));
const stack = (o = {}) => `${o.ask ? askPane(o.ask) : ''}${shrimpPane(o)}${sentPane(o)}${nav(`alt${o.open === 'apps' ? ' open' : ''}`, 'app', 'Apps', '3 on · 1 paused')}${nav(o.open === 'connections' ? 'open' : '', 'plug', 'Connections', 'Mail, Calendar')}${nav('alt', 'settings', 'Settings', 'Claude Code · Sonnet')}`;
const home = (o = {}) => ({ kind: 'home', name: o.hub ?? HUB, right: o.link ?? 'Connected', head: o.head ?? (o.ask ? 'Needs you' : o.news ? 'News for you' : 'All calm'), body: stack(o), strip: strip(talkKey(o.key, o.keyCls)), big: o.big });

// ---- talking ------------------------------------------------------------------------------------
const BARS = [12, 26, 44, 30, 54, 40, 58, 34, 46, 22, 14];
const waves = `<div class="waves">${BARS.map((h) => `<i style="height:${h}px"></i>`).join('')}</div>`;
const dots = '<div class="dots"><i></i><i style="opacity:.55"></i><i style="opacity:.3"></i></div>';
const shr = (size = 190, show = 0.56) => rising(size, O, K, show);
const micPill = `<div style="height:58px;width:92px;display:flex;align-items:center;justify-content:center">${MIC(46, ON)}</div>`;
// The history: a time before each exchange, your words tinted on the right, the shrimp's plain.
const tm = (t, where) => `<div class="tm">${t}${where ? ` · ${where}` : ''}</div>`;
const me = (t) => `<div class="me">${t}</div>`, it = (t) => `<div class="it">${t}</div>`;
const ev = (t) => `<div class="ev">${ic('check', 18, DIMC, 3)}${t}</div>`;
const said = (text, ...more) => `${tm('9:41')}${me(text)}${more.join('')}`;
// The stage: what was said on top, the shrimp and its bubble at the bottom, behind the strip.
const talk = (o = {}) => ({
  kind: 'agent', name: o.name ?? 'Your shrimp', right: o.right ?? '', chip: o.chip, big: o.big, kb: o.kb,
  stage: `<div class="stage"><div style="height:22px;flex:none"></div><div class="hist"${o.faint ? ` style="opacity:${o.faint}"` : ''}>${o.said ?? ''}</div><div style="height:14px;flex:none"></div>${o.under ?? ''}${o.bub === undefined ? '' : `<div class="bub${o.quiet ? ' quiet' : ''}">${o.bub}</div>`}${o.after ?? ''}${o.noShrimp ? '' : shr(o.size, o.show)}</div>`,
  strip: o.strip ?? stageStrip(o.noShrimp ? undefined : (o.key ?? 'Tap to talk'), o.keyCls), float: o.float,
});
const err = (text) => `<div style="display:flex;gap:14px;align-items:center">${WARN(30, ON, INV)}<div>${text}</div></div>`;
const Q1 = 'Is Friday evening free?', Q2 = 'Write Robin that seven works.';
const fieldRow = (lab, text) => `<div style="display:flex;gap:14px;align-items:baseline;min-height:28px"><div class="lab" style="width:72px;flex:none">${lab}</div><div class="t c" style="font-size:calc(var(--t)*17px);line-height:calc(var(--t)*22px)">${text}</div></div>`;
const askScreen = (dark, o = {}) => ({
  need: true, kind: 'mail', name: 'Mail · send mail', right: o.answered ? 'answered' : 'now', head: 'Send mail<br>to Robin?',
  body: `<div style="${VARS(dark)};background:var(--bg);color:var(--fg);padding:20px 28px 22px;flex:none">${fieldRow('TO', 'robin@example.com')}${fieldRow('SUBJECT', 'Dinner on Friday')}<div class="d f" style="margin-top:12px">Hi Robin, Friday at seven works. See you there.</div><div class="d" style="margin-top:10px">Written by your assistant</div></div><div class="d" style="padding:20px 28px 0">${o.answered ? 'Back to the conversation in a second.' : `You asked for this here, so only this ${o.device ?? 'phone'} asks. Close the app and Desk asks instead.`}</div>`,
  strip: o.answered ? strip('<div class="sp"></div>', act('No', 'dim'), act(`${ic('check', 22, O, 3)}Yes`)) : acts(act('No', 'line'), act('Yes')),
});

// ---- a thing that was sent ----------------------------------------------------------------------
const chart = () => `<svg viewBox="0 0 334 170" width="100%" style="display:block;border-radius:18px;background:#DCE6E8" role="img" aria-label="A drawing of three fans and how loud they are">${[[62, 22, 'Ceiling'], [167, 28, 'Tower'], [272, 34, 'Table']].map(([x, db, name]) => `<g><rect x="${x - 26}" y="${128 - db * 2.6}" width="52" height="${db * 2.6}" rx="8" fill="#2F5D66"/><text x="${x}" y="${118 - db * 2.6}" text-anchor="middle" font-family="Inter,sans-serif" font-size="17" font-weight="700" fill="#17343A">${db} dB</text><text x="${x}" y="150" text-anchor="middle" font-family="Inter,sans-serif" font-size="14" font-weight="500" fill="#17343A">${name}</text></g>`).join('')}</svg>`;
const link = (title, host) => `<div style="display:flex;align-items:center;gap:14px;border-radius:18px;border:2px solid var(--fg);padding:12px 16px">${ic('globe', 24, FG, 2.2)}${col(`<div class="t" style="font-size:calc(var(--t)*17px);line-height:calc(var(--t)*22px)">${title}</div>`, `<div class="x">${host} · opens your browser</div>`)}${ic('arrow', 20, DIMC, 2.4)}</div>`;
const reportTop = '<div class="md"><div class="p"><b>Take a tower fan.</b> It is quiet enough to sleep next to, and it moves the air across the whole bed.</div><h3>What I looked at</h3><ul><li>Three kinds, five tests from this year</li><li>How loud each is on its lowest step</li><li>What it costs to run every night</li></ul><h3>How loud they are</h3>';
const reportPic = `<div>${chart()}<div class="x" style="margin-top:8px">On the lowest step, one metre away</div></div>`;
const reportEnd = `<div class="p">A ceiling fan is quieter still, but someone has to mount it. Table fans hum.</div><h3>Read more</h3>${link('Fan test 2026: the quiet ones', 'tests.example.com')}</div>`;
const keepPane = (kept = false) => pane('alt', `${col('<div class="lab">HOW LONG IT STAYS</div>', `<div class="d f" style="margin-top:4px">${kept ? 'Until you let it go.' : 'It goes on Wednesday, 23 December.'}</div>`)}${seg('7 days', 'Keep', !kept)}`);
const report = (o = {}) => ({
  kind: 'sheet', name: 'From your assistant', right: o.right ?? 'Today, 9:38', head: o.down ? '' : REPORT, big: o.big,
  body: o.down ? `<div style="margin-top:-14px"></div><div class="md"><h3>How loud they are</h3>${reportPic}${reportEnd}<div style="height:22px;flex:none"></div>${keepPane(o.kept)}` : `${reportTop}${reportPic}${o.full ? reportEnd : '</div>'}${o.full ? `<div style="height:18px;flex:none"></div>${keepPane()}` : ''}`,
  strip: strip(back, talkKey('Ask about it')),
});
const sentRow = (cls, lab, title, detail, right = chev) => pane(cls, `${col(`<div class="lab">${lab}</div>`, `<div class="n2" style="margin-top:4px">${title}</div>`, `<div class="d">${detail}</div>`)}${right}`, 'min-height:96px');
const sent = (o = {}) => ({
  kind: 'sheet', name: HUB, right: o.empty ? '' : '3', head: 'Sent to you', sub: o.empty ? '' : 'Seven days after you read it, a thing goes.',
  body: o.empty
    ? `${pane('alt', col('<div class="n2">Nothing now</div>', '<div class="d f" style="margin-top:6px">Ask for something longer, and it comes here: “Look into quiet fans and send me a report.”</div>'))}`
    : `${sentRow(`news${o.open ? ' open' : ''}`, 'NEW · 9:38', REPORT, 'A report · 1 picture, 1 link')}${sentRow('alt', 'READ MONDAY', 'What the plumber’s offer leaves out, and three questions to ask', 'Goes on Monday')}${sentRow('', 'KEPT', 'Packing list for the mountains', 'Stays until you let it go')}${pane('alt', col('<div class="lab">COMING</div>', '<div class="row"><div class="t">Weekend plan</div><div class="d">Fridays, 17:00</div></div>', '<div class="d">From the app “Weekend”. Each new one replaces the last.</div>'))}`,
  strip: acts(),
});

// ---- the lock screen ------------------------------------------------------------------------------
const lockScreen = (title, text) => `<div class="ph" style="background:linear-gradient(165deg,#26343b,#11181c 60%,#0b0f12)">${statusIOS(W)}<div style="position:absolute;left:0;right:0;top:92px;text-align:center;color:#fff;font-family:Inter,sans-serif"><div style="font-size:21px;font-weight:600;opacity:.85">Wednesday 16 December</div><div style="font-size:92px;line-height:100px;font-weight:600;letter-spacing:-.03em">9:41</div></div>
<div style="position:absolute;left:14px;right:14px;bottom:120px;border-radius:24px;background:rgba(235,235,238,.88);padding:14px 16px;display:flex;gap:12px;align-items:center;font-family:Inter,sans-serif;color:#000"><div style="width:42px;height:42px;border-radius:11px;background:#000;overflow:hidden;flex:none;display:flex;align-items:center;justify-content:center">${kicon('agent', 30, O, K)}</div><div style="flex:1;min-width:0"><div style="display:flex;font-size:15px;line-height:20px;font-weight:600"><span style="flex:1">${title}</span><span style="font-weight:400;opacity:.55;font-size:14px">now</span></div><div style="font-size:15px;line-height:20px">${text}</div></div></div>${homeBar(W)}</div>`;

// ---- settings -----------------------------------------------------------------------------------
const CATS = [
  ['assistant', 'agent', 'Assistant', 'Claude Code · Sonnet · medium'],
  ['voice', 'mic', 'Voice', 'German and English'],
  ['agents', 'list', 'Agents', 'Short headlines, in your words'],
  ['notifications', 'reminder', 'Notifications', 'Questions on this phone'],
  ['phones', 'key', 'Phones', 'This phone, 1 browser'],
  ['updates', 'spark', 'Updates', '0.4.0 · up to date'],
  ['hub', 'home', 'This hub', 'Name, secrets, what leaves'],
];
const lineIcon = (k) => (k === 'key' ? ic('key', 34, FG, 2.6) : k === 'list' ? kicon('list', 34, FG, PB) : icon(k));
const settings = (o = {}) => ({
  kind: 'settings', name: o.hub ?? HUB, head: 'Settings', big: o.big,
  body: CATS.map(([id, k, n, d], i) => pane(`${i % 2 ? '' : 'alt'}${o.open === id ? ' open' : ''}`, `${lineIcon(k)}${col(`<div class="n2">${n}</div>`, `<div class="d">${d}</div>`)}${chev}`, 'min-height:76px')).join(''), strip: acts(),
});
const model = (cls, n, d, on) => pane(cls, `${col(`<div class="n2">${n}</div>`, `<div class="d">${d}</div>`)}${tick(on)}`, 'min-height:72px');
const assistant = (o = {}) => ({
  kind: 'settings', name: 'Settings', head: 'Assistant', sub: 'The one you talk to.',
  body: `${model('alt', 'Sonnet', 'Claude Code', true)}${model('', 'Opus', 'Claude Code', false)}${model('alt', 'Haiku', 'Claude Code', false)}
${pane('', col('<div class="lab">HOW HARD IT THINKS</div>', seg3(['Low', 'Medium', 'High'], o.high ? 2 : 1), `<div class="d" style="margin-top:8px">${o.high ? 'High: better with hard questions, and you wait longer for an answer.' : 'Medium: a good middle for talking.'}</div>`))}
${pane('alt', opt('FOR SMALL JOBS', 'Haiku', 'Headlines and short rewrites'))}${o.rest ? pane('', opt('ITS OWN TOOLS', 'All but 12', 'Set at the hub’s computer', lock)) : ''}`,
  undo: o.high ? '<div class="undo">Thinks high from now on.<b>Undo</b></div>' : '', strip: acts(),
});
const agents = () => ({
  kind: 'settings', name: 'Settings', head: 'Agents', sub: 'The sessions your shrimp watches.',
  body: `${pane('alt', `${col('<div class="n2">Short headlines</div>', '<div class="d">A small model sums up what each agent is at.</div>')}${seg('On', 'Off')}`)}
${pane('', col('<div class="lab">WRITTEN FROM</div>', seg3(['All you typed', 'First line'], 0), '<div class="d" style="margin-top:8px">All you typed goes to the small model once and is not kept.</div>'))}
${pane('alt', opt('IN YOUR WORDS', '“Start with Build, Fix or Look into.”', '35 of 300 characters'))}
${pane('', col('<div class="lab">ON THE SHRIMP</div>', seg3(['One grid', 'One each'], 0)))}${pane('alt', `${col('<div class="n2">Who needs you first</div>')}${seg('On', 'Off')}`)}`, strip: acts(),
});
const style = () => ({
  kb: true, kind: 'settings', name: 'Agents', right: '35 of 300', head: 'In your words',
  body: `<div style="padding:0 28px"><div class="field" style="min-height:74px">Start with Build, Fix or Look into.<i></i></div></div>${pane('alt', col('<div class="lab">THE LAST HEADLINE, THIS WAY</div>', '<div class="t" style="margin-top:4px">Fix the stalled download</div>', '<div class="d">Before: Download stalls at 80 %</div>'), 'margin-top:16px')}`,
  strip: `<div class="strip" style="padding-bottom:12px">${back}<div class="sp"></div>${act('Try it', 'line')}${act('Save')}</div>`,
});
const hubPage = (o = {}) => ({
  kind: 'home', name: 'Settings', head: 'This hub', body: `${pane('alt', opt('ITS NAME', o.hub ?? HUB, ''))}${pane('', opt('TIME ZONE', 'As on its computer', 'It is 9:41 there', lock))}${pane('alt', opt('SECRETS ARE KEPT BY', 'systemd-creds', 'Strongest on this hub'))}${pane('', opt('WHERE IT LISTENS', 'This computer, your network', 'Set at the hub’s computer', lock))}${pane('alt', opt('HARNESSES', 'Claude Code, 1 more', 'Added at the hub’s computer', lock))}${pane('', col('<div class="lab">WHAT LEAVES THE HUB</div>', '<div class="d f" style="margin-top:5px">What you say goes to Claude Code, as text. Sound never leaves.</div>'))}`, strip: acts(),
});
const rename = (o = {}) => ({
  kb: true, kind: o.hub ? 'home' : 'device', name: o.hub ? 'This hub' : 'Desk', right: o.count ?? '4 of 24', head: o.hub ? 'Name the hub' : 'Name this<br>shrimp',
  body: `<div style="padding:0 28px"><div class="field">${o.text ?? 'Desk'}<i></i></div>${o.bad ? `<div class="warnl" style="margin-top:14px">${WARN(22, FG, 'var(--bg)')}<div>${o.bad}</div></div>` : `<div class="d" style="margin-top:12px">${o.hub ? 'Your phones and shrimps show it. Nothing has to be paired again.' : 'You can say it too: “Put it on the kitchen shelf.”'}</div>`}</div>`,
  strip: `<div class="strip" style="padding-bottom:12px">${back}<div class="sp"></div>${act('Save', o.bad ? 'dim' : 'fill')}</div>`,
});
const shrimpPage = () => ({
  kind: 'device', name: 'Shrimps', right: 'Connected', head: 'Desk',
  body: `${pane('alt', `${thumb(84, 'pasta')}${col('<div class="t">Pasta timer, 12:40 left</div>', '<div class="d">On your desk · 83% · 0.4.0</div>')}`)}${pane('', opt('ITS NAME', 'Desk', ''))}${pane('alt', col('<div class="lab">HOW IT MOVES</div>', seg3(['Calm', 'Normal', 'Snappy'], 1)))}${pane('', col('<div class="lab">BRIGHTNESS</div>', seg3(['25', '50', '75', '100 %'], 3)))}${pane('alt', opt('GOES DARK AFTER', '10 minutes', 'Dims after 2'))}${pane('', opt('THIS SHRIMP', 'Forget it', 'It needs pairing again then'))}`, strip: acts(),
});
const voice = () => ({
  kind: 'mic', name: 'Settings', head: 'Voice', sub: 'Your hub turns speech into text itself.',
  body: `${pane('alt', `${col('<div class="lab">YOU SPEAK</div>', '<div class="n2" style="margin-top:4px">German and English</div>', '<div class="d">Getting it ready: 310 of 911 MB</div>', '<div style="height:8px;border-radius:4px;background:var(--off);margin-top:10px;overflow:hidden"><div style="width:34%;height:8px;background:var(--fg);border-radius:4px"></div></div>', '<div class="d" style="margin-top:8px">Until then it hears as before.</div>')}`)}${pane('', opt('WORDS IT SHOULD KNOW', 'Robin, Wasserzähler', 'And 4 more'))}${pane('alt', col('<div class="lab">HOW LONG AN ANSWER STAYS ON THE SHRIMP</div>', seg3(['Shorter', 'Normal', 'Longer'], 1)))}`, strip: acts(),
});
const notifications = () => ({
  kind: 'settings', name: 'Settings', head: 'Notifications', sub: 'While the app is closed, on this phone.',
  body: `${pane('alt', `${col('<div class="n2">Questions</div>', '<div class="d">Something asks you, and nobody answered it at the desk.</div>')}${seg('On', 'Off')}`)}${pane('', `${col('<div class="n2">Sent to you</div>', '<div class="d">A report you asked for, or one that is due. Off, it still waits in the app.</div>')}${seg('On', 'Off')}`)}${pane('alt', `${col('<div class="n2">Show the text</div>', '<div class="d">Off: “Your assistant sent you something.” A locked phone shows it to anyone.</div>')}${seg('On', 'Off', false)}`)}`, strip: acts(act('Send a test', 'line')),
});

// ---- connections --------------------------------------------------------------------------------
const connections = (o = {}) => ({
  kind: 'plug', name: HUB, right: '2 connected', head: 'Connections', sub: 'What your shrimp may reach.',
  body: `${nav(`alt${o.open === 'mail' ? ' open' : ''}`, 'mail', 'Mail', 'Connected · 8 tools', tick(true))}${o.expired ? pane('need', `${icon('calendar')}${col('<div class="n">Calendar</div>', '<div class="d">Sign in again</div>')}${ic('chev', 24, K, 2.6)}`, 'min-height:84px') : nav('', 'calendar', 'Calendar', 'Connected · 6 tools', tick(true))}${o.expired ? nav('', 'plug', 'Recipes', 'Connected · 9 tools', tick(true)) : ''}${nav(`alt${o.open === 'add' ? ' open' : ''}`, 'plug', 'Add one', 'You need its address', plus)}`, strip: acts(),
});
const address = (o = {}) => ({
  kb: !o.nokb, kind: 'plug', name: 'Add a connection', right: '1 of 3', head: 'Where is it?',
  body: `<div style="padding:0 28px"><div class="field">${o.text ?? 'recipes.example.com/mcp'}${o.nokb ? '' : '<i></i>'}</div>${o.bad ? `<div class="warnl" style="margin-top:16px">${WARN(22, FG, 'var(--bg)')}<div>${o.bad}</div></div>${o.more ? `<div class="d" style="margin-top:8px">${o.more}</div>` : ''}` : '<div class="d" style="margin-top:12px">The address of an MCP server. The service’s help page has it.</div>'}</div>${o.body ?? ''}`,
  strip: `<div class="strip"${o.nokb ? '' : ' style="padding-bottom:12px"'}>${back}<div class="sp"></div>${o.keys ?? act('Look')}</div>`,
});
const found = () => ({
  kind: 'plug', name: 'recipes.example.com', right: '2 of 3', head: 'Recipes',
  sub: 'This is what the server says of itself.',
  body: `${pane('alt', `${ic('eye', 32, FG, 2.4)}${col('<div class="t">5 tools only read</div>', '<div class="d">Find a recipe, read my week plan. They run by themselves.</div>')}`)}${pane('', `${ic('pen', 32, FG, 2.4)}${col('<div class="t">4 tools change things</div>', '<div class="d">Add to the shopping list, delete a plan. They ask you first.</div>')}`)}${pane('alt', `${ic('globe', 32, FG, 2.4)}${col('<div class="t">You sign in there</div>', '<div class="d">On login.example.com. Your password never comes here.</div>')}`)}${pane('', opt('CALL IT', 'Recipes', ''))}`, strip: acts(act('Sign in')),
});
const provider = () => `<div class="ph" style="background:#fff">${statusIOS(K)}<div style="position:absolute;inset:54px 0 0;font-family:Inter,sans-serif;color:#1c1c1e"><div style="height:46px;margin:6px 14px 0;border-radius:12px;background:#ededf0;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16px;font-weight:500">${ic('lock', 16, '#1c1c1e', 2.4)}login.example.com</div><div style="padding:64px 34px 0"><div style="width:52px;height:52px;border-radius:14px;background:#5b6f8f"></div><div style="font-size:26px;line-height:32px;font-weight:700;margin-top:22px">Let “Home hub” use your recipes?</div><div style="font-size:16px;line-height:24px;color:#555;margin-top:14px">It can read your recipes and your week plan, and change your shopping list.</div><div style="margin-top:30px;height:50px;border-radius:12px;background:#3b5b8c;color:#fff;display:flex;align-items:center;justify-content:center;font-size:17px;font-weight:600">Allow</div><div style="margin-top:12px;height:50px;border-radius:12px;border:1px solid #bbb;display:flex;align-items:center;justify-content:center;font-size:17px">Cancel</div></div></div>${homeBar(K)}</div>`;
const tool = (n, runs) => `<div class="row"><div class="t">${n}</div>${seg('Runs', 'Asks', runs)}</div>`;
const connected = (o = {}) => ({
  kind: 'plug', name: 'Recipes', right: '9 tools', head: o.fresh === false ? 'Approvals' : 'Connected',
  sub: o.readonly ? '' : 'Try it: “What can I cook with leeks?”',
  body: `${o.readonly ? pane('need', col('<div class="t">You allowed reading only</div>', '<div class="d">The 4 tools that change things will not work. Sign in again to allow them.</div>')) : ''}${pane('alt', col('<div class="lab">ONLY READS · 5</div>', tool('Find a recipe', true), tool('Read a recipe', true), tool('Read my week plan', true), tool('List my lists', true), tool('Read a list', true)))}${pane('', col('<div class="lab">CHANGES THINGS · 4</div>', tool('Add to a list', false), tool('Change the week plan', false), tool('Save a recipe', false), tool('Delete a plan', false)))}`, strip: acts(o.readonly ? act('Sign in again') : act('Done')),
});
const apiKey = () => ({
  kb: true, kind: 'plug', name: 'Recipes', right: '2 of 3', head: 'It wants a key', sub: 'You make one on recipes.example.com, under your account.',
  body: '<div style="padding:0 28px"><div class="field">••••••••••••••••<i></i></div><div class="d" style="margin-top:12px">It goes to your hub and stays there. Nobody can read it back, not even this phone.</div></div>',
  strip: `<div class="strip" style="padding-bottom:12px">${back}<div class="sp"></div>${act('Connect')}</div>`,
});
const ownClient = () => ({
  kind: 'mail', name: 'Mail', right: '2 of 3', head: 'Register your hub first', sub: 'This provider only lets in apps it knows. It takes about ten minutes, best at a computer.',
  body: `${pane('alt', opt('1', 'Make an app there', 'Their page, step by step', ic('globe', 24, FG, 2.2)))}${pane('', opt('2', 'Give it this address', 'hub.example/oauth/callback', act('Copy', 'line')))}${pane('alt', opt('3', 'Its id and its secret', 'Two fields, kept by your hub'))}`, strip: acts(act('Sign in', 'dim')),
});
const program = () => ({
  kind: 'plug', name: 'Add a connection', right: '1 of 3', head: 'That is a program',
  body: `${pane('alt', col('<div class="p">“uvx some-mail-mcp” is not an address but a program. A phone cannot start programs on your hub.</div>'))}${pane('', col('<div class="lab">AT THE HUB’S COMPUTER</div>', '<div class="t" style="margin-top:6px;font-family:\'Roboto Mono\',monospace;font-size:16px;font-weight:500">openshrimp connection add mail<br>--command uvx -- some-mail-mcp</div>', '<div class="d" style="margin-top:8px">After that it shows up here like any other.</div>'))}`, strip: acts(act('Copy it', 'line')),
});
const signInStopped = () => ({
  kind: 'plug', name: 'Recipes', right: '3 of 3', head: 'Not signed in', sub: 'login.example.com says you stopped it.',
  body: `${pane('alt', col('<div class="p">Nothing was saved there. Recipes waits under Connections until you sign in or remove it.</div>'))}`, strip: acts(act('Remove', 'line'), act('Sign in')),
});
const paste = () => ({
  kb: true, kind: 'plug', name: 'Recipes', right: '3 of 3', head: 'One more step',
  body: '<div style="padding:0 28px"><div class="d f">The last page did not load? That is expected here. Copy its address and paste it:</div><div class="field" style="margin-top:14px;color:var(--dim)">http://127.0.0.1:…<i></i></div></div>',
  strip: `<div class="strip" style="padding-bottom:12px">${back}<div class="sp"></div>${act('Finish')}</div>`,
});

// ---- apps and lately -----------------------------------------------------------------------------
const appRow = (cls, k, n, d, on, by) => pane(cls, `${icon(k, 38)}${col(`<div style="display:flex;align-items:center;gap:12px"><div class="n c">${n}</div>${on === null ? '' : seg('On', 'Off', on)}</div>`, `<div class="d" style="margin-top:4px">${d}</div>`, by ? `<div class="d">${by}</div>` : '')}`, 'min-height:104px');
const apps = (o = {}) => ({ kind: 'app', name: HUB, right: '4', head: 'Apps', body: `${appRow('alt', 'reminder', 'Reminders', '2 today · next at 19:00', true, 'Built in')}${appRow(o.open ? 'open' : '', 'calendar', 'Weekend', 'Fridays at 17:00', true, 'Made by your assistant')}${appRow('alt', 'list', 'Meter readings and water bill helper', 'First of the month', true, 'Made by your assistant')}${appRow('', 'timer', 'Pomodoro', 'Paused', false, 'Made by your assistant')}`, strip: acts() });
const app = (o = {}) => ({
  kind: 'calendar', name: 'Apps', right: 'Made 3 December', head: 'Weekend',
  body: `${o.broken ? pane('news', `${WARN(30, FG, PB)}${col('<div class="t">It stopped on Friday</div>', '<div class="d">Calendar was signed out. It tries again next Friday.</div>')}`) : ''}${pane('alt', `${col('<div class="p">Looks at your calendar and the weather, and sends you a plan for Saturday and Sunday.</div>')}`)}${pane('', opt('WHEN IT RUNS', 'Fridays at 17:00', 'Next: in 2 days', seg('On', 'Off')))}${pane('alt', opt('WHAT IT MAY REACH', 'Calendar, weather', 'Reads both. Changes nothing.'))}${pane('', opt('WHAT IT MADE LATELY', o.broken ? 'Plan for 5 and 6 December' : 'Plan for 12 and 13 December', o.broken ? 'Sent to you on 4 December' : 'Sent to you on Friday'))}${pane('alt', opt('THIS APP', 'Remove it', 'Its plans stay'))}`, strip: strip(back, talkKey('Change it')),
});
const lrow = (cls, k, n, d, right) => pane(cls, `${icon(k)}${col(`<div class="n2">${n}</div>`, `<div class="d">${d}</div>`)}${right ?? ''}`, 'min-height:76px');
const lately = (o = {}) => ({
  kind: 'device', name: 'Shrimps', head: 'Lately', sub: o.empty ? '' : 'What your shrimps showed since this morning.',
  body: o.empty ? pane('alt', col('<div class="n2">Nothing yet today</div>', '<div class="d f" style="margin-top:6px">What leaves the screen waits here until the night.</div>'))
    : `${pane('alt', col('<div class="lab">ON THE SHELF · 2</div>', `<div class="row" style="min-height:58px">${icon('timer', 30)}${col('<div class="t">Laundry</div>', '<div class="d">Until 11:05</div>')}<div class="chip" style="height:44px;border-radius:22px;padding:0 18px">Show</div></div>`, `<div class="row" style="min-height:58px">${icon('agent', 30)}${col('<div class="t">3 agents at work</div>', '<div class="d">Since 9:20</div>')}<div class="chip" style="height:44px;border-radius:22px;padding:0 18px">Show</div></div>`))}<div class="pane" style="padding-bottom:0"><div class="lab">GONE</div></div>${lrow('', 'mail', 'Sent to Robin', '9:31 · you said Yes', chev)}${lrow('alt', 'calendar', 'Dentist at 15:00', '9:02 · you put it away', chev)}${lrow('', 'spark', 'Rain from four, take the train', '8:15 · left by itself', chev)}`, strip: acts(),
});
const shrimps = () => ({
  kind: 'device', name: HUB, right: '2', head: 'Shrimps',
  body: `${shrimpPane()}${pane('', `${thumb(116, 'reminders')}${col('<div class="n" style="font-size:30px;line-height:34px">Upstairs reading corner</div>', '<div class="d" style="margin-top:2px">On the shelf · on power</div>')}`, 'min-height:156px')}${nav('alt', 'stack', 'Lately', '2 on the shelf · 3 gone today')}`, strip: acts(act('Pair')),
});

module.exports = { css, VARS, O, W, K, ic, icon, WARN, MY, phone, win, inner, strip, stageStrip, acts, act, back, close, board, talkKey, hint, micPill, tm, me, it, ev, talk, said, err, waves, dots, shr, home, askPane, askScreen, report, sent, lockScreen, settings, assistant, agents, style, hubPage, rename, shrimpPage, voice, notifications, connections, address, found, provider, connected, apiKey, ownClient, program, signInStopped, paste, apps, app, lately, shrimps, pane, col, nav, chev, seg, link, Q1, Q2, HUB, REPORT, mini, SCREEN, thumb };
