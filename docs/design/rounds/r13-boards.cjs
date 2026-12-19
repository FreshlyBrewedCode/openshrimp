// Round 13 · page kit (#331). All examples are invented.
// Run node r13-boards.cjs, then flatten.cjs and Chromium as in round-13-page-kit.md.
const fs = require('node:fs');
const path = require('node:path');
const { VARS, icon, ic, strip, back, seg, link, K, W } = require('./r11-phone.cjs');
const { statusIOS, homeBar } = require('./r6-kit.cjs');

const fonts = [500, 600, 700].map(weight => `@font-face{font-family:"Space Grotesk";font-weight:${weight};src:url(../../../../packages/lab/fonts/space-grotesk-latin-${weight}-normal.woff2)}`).join('\n');
const css = `${fonts}
*{box-sizing:border-box}
body,h1,h2,p,figure,ul{margin:0}
body{background:#e8e8e6;font:500 17px/1.45 'Space Grotesk',sans-serif;color:#111}
main{width:max-content;padding:40px}
.tag{color:#ac390c;font-size:14px;letter-spacing:.07em;text-transform:uppercase;font-weight:700}
main>h1{font-size:42px;line-height:1.1;letter-spacing:-.04em;margin:5px 0 8px}
main>p{font-size:19px;color:#444;max-width:980px;text-wrap:pretty}
.grid{display:grid;grid-template-columns:repeat(3,auto);column-gap:32px;margin-top:30px}
.sample{grid-row:span 3;display:grid;grid-template-rows:subgrid;align-items:start}
.sample>h2{font-size:25px;line-height:1.1;letter-spacing:-.03em}
.sample>p{margin:6px 0 22px;font-size:17px;color:#444;text-wrap:pretty}
.sample>h2 b{color:#ac390c;margin-right:8px}
.frame{display:flex;flex-direction:column;position:relative;width:100%;isolation:isolate;overflow:hidden;
 background:var(--bg);color:var(--fg);font-weight:500;line-height:1.46;overflow-wrap:anywhere;--pad:28px;--rule:color-mix(in srgb,var(--fg) 17%,transparent)}
main .frame{border-radius:44px;box-shadow:0 0 0 6px #101010,0 0 0 7px #bbb}
.screen{height:844px;width:390px}
.screen .scroll{overflow:auto;scrollbar-width:none}
.screen .strip{background:var(--bg)}
.scroll{padding-top:12px}
.system{position:relative;height:54px;flex:none}
.system>div{font-family:'Space Grotesk',sans-serif!important}
header,section,.source{padding-inline:var(--pad)}
.by,.strip,.key,.seg,.seg span,.expiry,.destination,.clock,.inventory,.item{display:flex;align-items:center}
.by{gap:10px;min-height:26px;font-size:1.0625em;line-height:1.3}
.by b{font-weight:600;flex:1}
.by span{color:var(--dim);font-size:.88236em}
.frame svg{flex:none}
.frame h1{font-size:2.75em;line-height:1.0455;letter-spacing:-.035em;margin-top:14px;text-wrap:balance}
.frame h2{font-size:1.375em;line-height:1.19;letter-spacing:-.02em;text-wrap:balance;margin-bottom:12px}
.frame p,.frame li{font-size:1.0625em;line-height:1.47;text-wrap:pretty}
.lead{margin-top:18px}
section,.source{margin-top:26px}
ul{padding-left:1.1em}
li+li{margin-top:5px}
figcaption,.x,.note{font-size:.9375em;line-height:1.35;color:var(--dim);text-wrap:pretty}
figcaption{margin-top:8px}
.source .c{min-width:0;flex:1}
.source .t{font-weight:600;line-height:1.3}
.source .x{margin-top:3px}
.destination{gap:14px}
.expiry{gap:12px;padding:18px var(--pad);background:var(--bg2);font-size:1em;line-height:1.3;margin-top:28px}
.expiry small{display:block;color:var(--dim);font-weight:700;font-size:.75em;letter-spacing:.08em;margin-bottom:4px}
.seg{padding:2px;flex:none;border:2px solid;border-radius:2em;font-size:.9375em;font-weight:600}
.seg span{padding:5px 10px;justify-content:center;min-width:54px}
.seg .on{background:var(--fg);color:var(--bg);border-radius:2em}
.strip{flex:none;gap:10px;padding:12px 24px 30px}
.key{border-radius:50%;width:56px;height:56px;justify-content:center;border:2px solid}
.plot{background:#dce6e8;color:#17343a;--bar:#2f5d66;border-radius:18px;padding:16px;font-variant-numeric:tabular-nums}
.plot ol{list-style:none;padding:0;margin:0}
.plot li{font-size:1em;line-height:1.25;margin:0}
.plot i{display:block;background:var(--bar)}
.columns{display:flex;justify-content:space-around;align-items:flex-end;text-align:center}
.columns li{display:flex;flex-direction:column-reverse;align-items:center;flex:1;gap:5px}
.columns i{height:calc(var(--n) * 96px);width:56px;border-radius:9px 9px 3px 3px}
.columns strong{font-size:1.25em;letter-spacing:-.025em}
.A .columns strong,.B .columns strong{order:1}
.A .trend figcaption{margin-top:12px}
.trend .columns i{height:calc(var(--n) * 64px);width:27px;border-radius:6px 6px 2px 2px}
.trend .columns strong{font-size:1.125em}
.rows li{display:grid;align-items:baseline;grid-template-columns:1fr auto;column-gap:12px;row-gap:6px}
.rows li+li{margin-top:14px}
.rows i{grid-column:1/-1;width:calc(var(--n) * 100%);height:8px;border-radius:4px}
.rows strong{font-size:1.25em}
.map{display:block;width:100%;border-radius:18px}
.B .lead{margin:16px 0 24px}
.B .lead b{display:block;font-size:1.42em;line-height:1.15;letter-spacing:-.025em;margin-bottom:6px}
.B section{margin:0;padding-block:20px}
.B section:nth-of-type(odd){background:var(--bg2)}
.B h2{font-size:1.625em;margin-bottom:12px}
.B .comparison{background:#dce6e8!important;color:#17343a;--dim:#2f5d66}
.B .plot{padding:0}
.B .comparison figcaption{margin-top:16px}
.B .rows strong{font-size:1.625em;line-height:1}
.B .rows i{height:12px;border-radius:6px}
.B .rows li+li{margin-top:12px}
.B .trend .plot{padding:12px 16px}
.B .columns i{height:calc(var(--n) * 48px)}
.B ul,.C ul{list-style:none;padding:0}
.B ul li+li{margin:12px 0 0;border-top:1px solid var(--rule);padding-top:12px}
.B .source{margin:0;padding-block:22px}
.B .expiry{margin:0}
.B .destination .t{font-size:1.125em}
.C .lead{margin-top:14px}
.C section,.C .source{padding:14px 0 0;margin:20px var(--pad) 0;border-top:2px solid}
.C h2{margin-bottom:10px;font-size:1.125em;letter-spacing:-.01em}
.C .plot{background:none;color:var(--fg);--bar:var(--fg);padding:0}
.C .rows li{grid-template-columns:3.25em 1fr 2em;align-items:center;gap:12px}
.C .rows strong{grid-column:3;text-align:right}
.C .rows i{grid-column:2;grid-row:1;height:10px;border-radius:0 6px 6px 0}
.C .rows li+li{margin-top:7px}
.C .columns{justify-content:space-between}
.C .columns li{gap:3px}
.C .columns i{width:14px;height:calc(var(--n)*46px);border-radius:7px 7px 1px 1px}
.C ul li{display:grid;grid-template-columns:3.3em 1fr;gap:10px}
.C ul li+li{border-top:1px solid var(--rule);padding-top:8px;margin-top:8px}
.C .destination .t{text-decoration:underline;text-underline-offset:3px}
.narrow{--pad:20px}
.narrow .by{flex-wrap:wrap;row-gap:2px}
.narrow .by span{width:100%;padding-left:34px}
.narrow .expiry{align-items:flex-start;flex-direction:column}
.narrow .destination{gap:8px}
.narrow .rows li{display:flex;flex-direction:column;align-items:flex-start;gap:6px}
.narrow .rows strong{font-size:1em}
.narrow .rows li+li{margin-top:18px}
.narrow .rows i{height:9px}
.narrow .rows .missing{font-size:.94em;font-weight:500}
.narrow .strip{padding-bottom:20px}
.narrow .scroll{padding-top:26px}
.narrow .source svg:first-child{display:none!important}
.clock{margin-top:24px;padding:18px var(--pad);gap:10px;background:var(--bg2);flex-wrap:wrap}
.clock b,.inventory h2{flex:1;font-size:1.375em;letter-spacing:-.02em;margin:0}
.clock strong{font-size:2.25em;letter-spacing:-.04em;line-height:1.1;font-variant-numeric:tabular-nums}
.clock .note{width:100%}
.inventory{justify-content:space-between;margin-bottom:10px}
.item{gap:12px;min-height:50px;font-weight:600;font-size:1.125em}
.item+.item{border-top:1px solid var(--rule)}
.circle{width:25px;height:25px;border:2px solid var(--fg);border-radius:50%;display:grid;place-items:center}
.done{color:var(--dim)}
.done .circle{background:var(--fg)}
.stale .circle{border-style:dashed}
.reconnect{margin-left:auto;background:var(--bg2);border-radius:24px;padding:10px 16px;font-weight:600}
`;

// The five daily counts give the middle bar of the comparison. The two vertical
// charts in A use 4 px per swimmer. Every other chart fills its own measure.
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
const daily = [11, 8, 16, 15, 10];
const mean = daily.reduce((sum, n) => sum + n, 0) / daily.length;
const hourly = [24, mean, 18];
const list = entries => `<ul>${entries.map(([key, text]) => `<li><b>${key}</b> <span>${text}</span></li>`).join('')}</ul>`;
const section = (title, body, cls = '') => `<section class="${cls}"><h2>${title}</h2>${body}</section>`;
function chart(direction, kind, title, caption, labels, values, narrow = false) {
  const horizontal = narrow || (kind === 'comparison' && direction !== 'A');
  const top = Math.max(...values.filter(v => v !== null), 1);
  const items = labels.map((label, index) => {
    const n = values[index];
    const value = n === null ? '<strong class="missing">No count</strong>' :
      `<strong>${n}</strong><i aria-hidden="true" style="--n:${n / top}"></i>`;
    return `<li><span>${label}</span>${value}</li>`;
  }).join('');
  return section(title, `<figure><div class="plot"><ol class="${horizontal ? 'rows' : 'columns'}" aria-label="Swimmers">${items}</ol></div><figcaption>${caption}</figcaption></figure>`, kind);
}
function source(direction, title, host = 'pool.example') {
  const body = direction === 'A' ? link(title, host) :
    `<div class="destination">${direction === 'B' ? ic('globe', 26, 'currentColor', 2.2) : ''}<div class="c"><div class="t">${title}</div><div class="x">${host} · opens your browser</div></div>${ic('arrow', 23, 'currentColor', 2.4)}</div>`;
  return `<div class="source">${body}</div>`;
}
const keep = (date = 'Thursday, 24 December') => `<div class="expiry"><div><small>HOW LONG IT STAYS</small>It goes on ${date}.</div>${seg('7 days', 'Keep')}</div>`;
const header = (title, first, rest, time = '9:38') => `<header>
  <div class="by">${icon('sheet', 24)}<b>From your assistant</b><span>Today, ${time}</span></div>
  <h1>${title}</h1><p class="lead"><b>${first}</b> ${rest}</p></header>`;
function report(d) {
  return header('A quieter swim', 'Go at 8:00.', 'Last week, Riverside Pool was half as busy at eight as it was at seven.') +
    chart(d, 'comparison', 'Swimmers by time', 'Weekday averages, 7–11 December.', ['7:00', '8:00', '9:00'], hourly) +
    chart(d, 'trend', 'Swimmers at 8:00', 'Even on the busiest day, 16 swimmers shared eight lanes.', days, daily) +
    section('Before you go', list([['Use', 'the river gate before 9:00.'], ['Bring', 'a €1 coin for the locker.']])) +
    source(d, 'Pool hours and lane counts') + keep();
}

// A static illustration for a possible hub-held picture. The SVG is board artwork only.
const trees = [[18,24,13],[37,13,9],[60,37,8],[40,48,13],[15,63,8],[286,7,10],[315,22,12],[299,38,7],[263,59,9],[311,74,14],[317,103,7],[149,58,8],[141,26,12],[119,12,8],[129,82,6]];
const map = `<figure>
<svg class="map" viewBox="0 0 334 166" role="img" aria-label="Cross the footbridge and turn right along the river. The entrance is on the left, just beyond the trees.">
  <rect width="334" height="166" fill="#dce6e8"/>
  <path d="M88 -8V127M-5 109Q88 91 172 114T343 97M128 -8L82 57M285 -5V76L246 119" stroke="#fffaf2" fill="none" stroke-width="14"/>
  <path d="M-5 124 Q86 105 170 128 T340 111 V170 H-5" fill="#6897a0"/>
  <path d="M-5 139 Q86 120 170 143 T340 126M-5 152 Q86 133 170 156 T340 139" stroke="#dce6e8" stroke-dasharray="14 8 42 13" stroke-width="2" fill="none"/>
  ${trees.map(([x, y, r]) => `<circle cx="${x+2}" cy="${y+3}" r="${r}" fill="#9ababc"/><circle cx="${x}" cy="${y}" r="${r}" fill="#538088"/>`).join('')}
  <rect x="163" y="12" width="86" height="73" rx="6" fill="#fffaf2"/>
  <rect x="169" y="18" width="74" height="61" rx="2" fill="#2f5d66"/>
  <path d="M175 25h62m-62 8h62m-62 8h62m-62 8h62m-62 8h62m-62 8h62m-62 8h62" stroke="#b1d3d9" stroke-width="3"/>
  <path d="M88 173V119" stroke="#17343a" stroke-width="26"/><path d="M88 173V117" stroke="#fffaf2" stroke-width="18"/>
  <path d="M88 166V111 Q88 100 101 103 Q134 104 172 114 T206 99 V90" stroke="black" stroke-width="5" stroke-dasharray="1 9" stroke-linecap="round" fill="none"/>
  <circle cx="206" cy="90" r="11" fill="black"/><circle cx="206" cy="90" r="5" fill="#fffaf2"/>
  <path d="M81 148l7-7 7 7" fill="none" stroke="black" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg><figcaption>Cross the footbridge and turn right. The river gate is just past the trees on your left.</figcaption></figure>`;
const start = time => header('Friday’s swim', 'Leave at 7:35.', 'It’s a 15-minute walk to the pool. That gives you ten minutes to change.', time);
const swim = () => section('In the water', list([
  ['8:00', 'Swim four easy lengths to warm up.'],
  ['8:05', 'Do four sets of eight lengths. Rest a minute between sets.'],
  ['8:30', 'Finish with four easy lengths.'],
]));
function plan(d) {
  return start() + section('Pack tonight', '<p>Goggles, a towel and a €1 locker coin. Wear your suit under your clothes.</p>') +
    section('The early entrance', map) + swim() +
    section('Back by 9:00', '<p>That’s <b>1,000 metres</b> in a 25-metre pool. Get out at 8:35, change and walk home.</p>') +
    source(d, 'Friday lane timetable') + keep();
}
function stress(d) {
  return header('An evening swim', 'Try the school pool.', 'It was open and empty at six yesterday.') +
    chart(d, 'comparison', 'Swimmers at 18:00', 'Two pools reported on Wednesday. The north pool didn’t send a count.',
      ['West park outdoor pool', 'School training pool', 'North recreation centre, upper floor'], [14, 0, null], true) +
    chart(d, 'trend', 'West pool at 18:00', 'Swimmers this week. Tuesday’s count is missing.',
      ['Monday', 'Tuesday', 'Wednesday'], [21, null, 14], true) +
    source(d, 'Evening swim times and holiday closures', 'recreation-centre.example') + keep();
}
function later(state) {
  const away = state === 'away', gone = state === 'gone';
  const timer = `<div class="clock">${icon('timer', 24, 'var(--fg)', 'var(--bg2)')}<b>Leave in</b><strong>${away ? '11:47' : '12:00'}</strong>
    ${away ? '<div class="note">Counting from the last time the hub sent.</div>' : ''}</div>`;
  const items = ['Goggles', 'Towel', '€1 locker coin'].map((name, i) =>
    `<div class="item ${i ? '' : 'done'} ${away ? 'stale' : ''}"><span class="circle">${i ? '' : ic('check', 17, 'var(--bg)', 3)}</span>${name}</div>`).join('');
  const pack = `<section><div class="inventory"><h2>Pool bag</h2><span class="note">1 of 3 packed</span></div>
    ${away ? '<p class="note">Last known list. You can tick it again when the hub is back.</p>' : ''}${items}</section>`;
  return start('7:10') +
    (gone ? section('Time to leave', '<p>The countdown is gone.</p>') + section('Pool bag', '<p>This list is no longer available.</p>') : timer + pack) + swim() + keep('Friday, 25 December');
}

const directions = ['A', 'B', 'C'];
const names = ['The letter', 'The panes', 'The notebook'];
function phone(d, content, options = {}) {
  const { dark, narrow, compact, away, mono, now = '9:41' } = options;
  const ink = dark ? W : K;
  const style = `${VARS(dark)};--t:${narrow ? 1.375 : 1};font-size:${narrow ? 22 : 16}px;${mono ? 'filter:grayscale(1)' : ''}`;
  return `<article class="frame ${d}${compact ? ' screen' : ''}${narrow ? ' narrow' : ''}" style="${style}">
${narrow ? '' : `<div class="system">${statusIOS(ink).replace('9:41', now)}</div>`}
    <div class="scroll">${content}</div>
    ${strip(back, away ? '<div class="reconnect">Reconnecting…</div>' : '')}
${narrow ? '' : homeBar(ink)}
  </article>`;
}
function write(file, title, width, height, body, extraCss = '') {
  const props = { accent: { editor:'color', default:'#FF6A3D', options:['#FF6A3D'] }, $preview:{ width, height } };
  fs.writeFileSync(path.join(__dirname, 'boards', file + '.dc.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Round 13 · ${title}</title><script src="./support.js"></script></head>
<body>
<x-dc>
<helmet>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${css}${extraCss}</style>
</helmet>
${body}
</x-dc>
<script type="text/x-dc" data-dc-script data-props='${JSON.stringify(props)}'>
class Component extends DCLogic {
  renderVals() { return { accent: this.props.accent ?? '#FF6A3D' }; }
}
</script>
</body></html>
`);
}
function board(file, id, height, title, text, captions, screen, labels = names, width = 390) {
  const cells = directions.map((d, i) => `<div class="sample" style="width:${width}px">
    <h2><b>${file === 'R13Later' ? '0' + (i + 1) : d}</b>${labels[i]}</h2><p>${captions[i]}</p>
    ${screen(d, i)}
  </div>`).join('\n');
  write(file, title, width * 3 + 144, height, `<main><div class="tag">Round 13 · Pages on the phone &nbsp; / &nbsp; 0${id}</div>
    <h1>${title}</h1><p>${text}</p>
    <div class="grid">${cells}</div></main>`);
}

board('R13Report', 1, 1580, 'When is the pool quiet?', 'One report, three ways to read it. Each phone is unrolled to show the whole page, down to Keep.', [
  'Follow the answer down the page. A caption below each figure tells you what to take away.',
  'Find a section by its surface. Times, bars and headcounts share a single wide pane.',
  'Scan one column of figures. Ink rules separate sections and a line marks the link.',
], d => phone(d, report(d)));
board('R13Plan', 2, 1710, 'A plan for Friday morning', 'The same plan in dark mode. A sketch of the route shows where a picture could go after review.', [
  'Read it like a note. The directions work on their own if the picture is missing.',
  'Two charcoal panes set off the packing list and the swim itself.',
  'Look up a time in the left margin. Even a long instruction keeps that edge clear.',
], d => phone(d, plan(d), { dark: true }));
board('R13Edge', 3, 2250, 'When the labels need more room', '320 px wide, type at 138%. Every count gets a line. Zero is a reading. A missing count has no mark.', [
  'Names wrap and the time moves below the sender.',
  'Read the counts in order, even where a day is missing. No gap is filled in.',
  'With all colour removed, the labels and counts still tell the whole story.',
], (d, i) => phone(d, stress(d), { narrow: true, dark: i === 1, mono: i === 2 }), names, 320);
board('R13Later', 4, 1390, 'Later, a bag to pack and a clock to beat', 'A future version of the plan at 7:23 on Friday. The list and the countdown can both outlive the page.', [
  'Tick the towel here and the list on the shrimp changes too. The clock counts down to 7:35.',
  'The clock keeps going. You can tick again once the phone has a fresh copy.',
  'The old items and countdown disappear. You can still read the plan and keep it.',
], (_, i) => phone('A', later(['here', 'away', 'gone'][i]), { dark: true, away: i === 1, now: '7:23' }), ['Packing the bag', 'Hub out of reach', 'Both sources gone']);
for (const d of directions) write('R13True' + d, d + ' · A quieter swim', 390, 844, phone(d, report(d), { compact: true }));

// Compare two refinements of the same letter. Keep the first pass intact.
const refinement = `
.tag,.sample>h2 b{color:#5a5652}
.grid{grid-template-columns:repeat(2,390px)}
.sample{grid-row:span 4}
.sample>.night{margin-top:36px}
.sample>p{margin-bottom:26px}
.A section{position:relative;margin-top:30px}
.A section::before{content:'';position:absolute;top:-15px;left:var(--pad);right:var(--pad);height:1px;background:var(--rule)}
.A .plot{color:var(--fg);background:var(--bg2);--bar:#5a5652}
.night .plot{--bar:#b4aea6}
.butter section::before{width:44px;height:2px;background:var(--off)}
.butter .plot{background:#f8eab9;--bar:#6b5425}
.butter.night .plot{background:#292419;--bar:#e5cc83}
`;
const refined = (tone, dark) => phone(`A ${tone}${dark ? ' night' : ''}`, report('A'), { compact: true, dark });
const options = [
  ['stone', 'Warm grey', 'A fine line spans the text. The chart sits on the app’s second calm surface.'],
  ['butter', 'Pale yellow', 'A short line marks each new section. The yellow moves to the bars after dark.'],
];
write('R13Letter', 'Two ways to set the letter', 892, 2050, `<main>
  <div class="tag">Round 13 · Pages on the phone &nbsp; / &nbsp; 05</div>
  <h1>Two ways to set the letter</h1>
  <p>Same report, same scale. Look for the change from hours to days in light and dark.</p>
  <div class="grid">${options.map(([tone, name, note], i) => `<div class="sample">
    <h2><b>A${i + 1}</b>${name}</h2><p>${note}</p>
    ${refined(tone, false)}
    ${refined(tone, true)}
  </div>`).join('\n')}</div>
</main>`, refinement);
write('R13TrueLetter', 'A2 · A quieter swim', 390, 844, refined('butter', false), refinement);
