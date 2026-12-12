// Writes the boards of round 6 (the design language for mobile) into boards/: one overview per
// direction (R6aEmber, R6bGlass, R6cMaterial, R6dHybrid: every screen in light, the key ones in
// dark) and one comparison per screen (R6Screen1Pairing … R6Screen5Settings: the four directions
// side by side). The same phone frames appear on both, so they are generated. The directions
// live in r6-a-ember.cjs, r6-b-glass.cjs, r6-c-material.cjs and r6-d-hybrid.cjs, their shared
// pieces in r6-kit.cjs. See round-6-mobile.md.
// Usage: node r6-boards.cjs            (the boards)
//        node r6-boards.cjs --check D  (every frame of every direction, light and dark, as
//                                       plain pages of four phones into directory D, with a
//                                       shots.txt: for looking at each frame closely)
const fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, 'boards');
const DIRS = ['a-ember', 'b-glass', 'c-material', 'd-hybrid'].filter((n) => fs.existsSync(path.join(__dirname, `r6-${n}.cjs`))).map((n) => require(`./r6-${n}.cjs`));

// The frames, in the order of a walk through the app. `dark`: also drawn dark on the boards.
const FRAMES = [
  { key: 'qr', name: 'Pairing: the scan', screen: 1 },
  { key: 'code', name: 'Pairing: the typed code', screen: 1, dark: true },
  { key: 'connect', name: 'Connecting a server', screen: 2 },
  { key: 'login', name: 'The login step', screen: 2, dark: true },
  { key: 'approvals', name: 'Approvals per tool', screen: 3, dark: true },
  { key: 'devices', name: 'The shrimps', screen: 4, dark: true },
  { key: 'apps', name: 'The apps', screen: 4 },
  { key: 'settings', name: 'Settings', screen: 5, dark: true },
];
const SCREENS = [
  { n: 1, file: 'R6Screen1Pairing', name: 'Pairing a shrimp', what: 'The shrimp shows a QR code; the phone scans it. The fallback: the shrimp shows six digits and you type them (here: five of six typed).', look: 'which one makes it plainest where to look and what to do, and which camera view you would trust.' },
  { n: 2, file: 'R6Screen2Connect', name: 'Connecting a server', what: 'Choosing what the shrimp may reach (Calendar is connected already, Mail is next), then the step before the login at the mail provider.', look: 'does it work for someone who has never heard of MCP, and is it clear that the password goes to the provider, not to us?' },
  { n: 3, file: 'R6Screen3Approvals', name: 'Approvals per tool', what: 'Mail has eight tools. Five run without asking, two ask on the shrimp, and one was just changed from asking to running: that change waits for a Yes on the shrimp.', look: 'can you tell at a glance what asks, what runs and what is waiting for you?' },
  { n: 4, file: 'R6Screen4Lists', name: 'Shrimps and apps', what: 'Two shrimps (the one on the desk, and the simulator, which is asking something right now) and two apps (Reminders is on, Pomodoro is paused).', look: 'how much of the shrimp itself you want to see here, and how it reads when one of them asks.' },
  { n: 5, file: 'R6Screen5Settings', name: 'Settings', what: 'The brain per role (the assistant: Claude Code over ACP; the cheap model: a local model) and the secret store that protects the credentials.', look: 'is "two roles, each with a provider and a model" understood without a manual?' },
];

// ---- the boards --------------------------------------------------------------------------------
const CSS = `
body{margin:0}
.ph{width:390px;height:844px;border-radius:50px;overflow:hidden;position:relative;flex:none;box-shadow:0 0 0 8px #0a0a0b,0 0 0 9px #bdbdbd;-webkit-font-smoothing:antialiased;text-align:left}
.ph *{box-sizing:border-box}
.phz{zoom:.75;width:390px;height:844px}
.cell{display:flex;flex-direction:column;gap:16px;width:292.5px}
.cap{font:600 13px/18px Inter,sans-serif;color:#161616;height:54px;overflow:hidden}
.cap span{font-weight:400;color:#5a5a5a}
.tag{font:700 12px/16px Inter,sans-serif;letter-spacing:0.06em;color:#B23A0A}
.sec{font:600 22px/26px 'Space Grotesk',sans-serif;color:#111;height:26px;margin:0 6px}
.grid{display:grid;grid-template-columns:292.5px 292.5px;gap:40px 35px;padding:0 6px}
.q{font:400 14px/20px Inter,sans-serif;color:#3a3a3a;margin:0}
.q b{color:#111;font-weight:600}
${DIRS.map((d) => d.css).join('\n')}`;
const FONTS = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&amp;family=Space+Grotesk:wght@400;500;600;700&amp;family=Roboto+Flex:opsz,wght@8..144,400..800&amp;family=Roboto:wght@400;500;700&amp;family=Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,400,0..1,0&amp;display=block';

const PAD = 44, HEAD = 74, GAP = 40, ROW = 633 + 16 + 54, TAGH = 16 + 10;
// A board in the pattern of the earlier rounds (flatten.cjs reads the helmet and the props).
const board = (title, h, over, h1, sub, subLines, body) => `<!doctype html>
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
</style>
</helmet>
<div style="width: 720px; height: ${h}px; box-sizing: border-box; padding: ${PAD}px; background: #E8E8E6; font-family: Inter, sans-serif; display: flex; flex-direction: column; gap: ${GAP}px">
<div style="display: flex; flex-direction: column; gap: 6px; height: ${HEAD + subLines * 22}px; flex: none">
<div style="font-size: 13px; font-weight: 600; letter-spacing: 0.08em; color: #B23A0A">${over}</div>
<h1 style="margin: 0; font-family: 'Space Grotesk', sans-serif; font-weight: 600; font-size: 40px; line-height: 44px; color: #111">${h1}</h1>
<p style="margin: 0; font-size: 16px; line-height: 22px; color: #4a4a4a">${sub}</p>
</div>
${body}
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"accent":{"editor":"color","default":"#FF6A3D","options":["#FF6A3D"]},"$preview":{"width":720,"height":${h}}}'>
class Component extends DCLogic {
renderVals() {
return { accent: this.props.accent ?? '#FF6A3D' };
}
}
</script>
</body>
</html>
`;
const cell = (d, f, dark, tag, cap) => `<div class="cell"><div class="tag">${tag}</div><div class="phz">${d.screens[f.key](dark)}</div><div class="cap">${cap[0]} <span>· ${cap[1]}</span></div></div>`;
// A titled block of phones, two to a row; returns its html and its height.
const section = (title, cells) => {
  const rows = Math.ceil(cells.length / 2);
  return { html: `<div style="display:flex;flex-direction:column;gap:18px;flex:none"><div class="sec">${title}</div><div class="grid">${cells.join('\n')}</div></div>`, h: 26 + 18 + rows * (ROW + TAGH) + (rows - 1) * 40 };
};
// Heights are fixed (a board is a fixed canvas), so the lines a text takes are estimated from
// its length, generously.
const linesOf = (text, perLine) => Math.ceil(text.replace(/<[^>]+>/g, '').length / perLine);
const notes = (list) => { const lines = list.reduce((s, [q, a]) => s + linesOf(`${q}: ${a}`, 86), 0), h = lines * 20 + (list.length - 1) * 10; return { html: `<div style="display:flex;flex-direction:column;gap:10px;flex:none;height:${h}px">${list.map(([q, a]) => `<p class="q"><b>${q}:</b> ${a}</p>`).join('')}</div>`, h }; };
const height = (subLines, blocks) => PAD * 2 + HEAD + subLines * 22 + blocks.reduce((s, b) => s + GAP + b.h, 0);

const label = (d) => `${d.key} · ${d.short.toUpperCase()}`;

if (require.main === module) {
  const check = process.argv.indexOf('--check');
  if (check > 0) {
    const dir = process.argv[check + 1];
    fs.mkdirSync(dir, { recursive: true });
    const shots = [];
    for (const d of DIRS) for (const dark of [false, true]) for (let i = 0; i < FRAMES.length; i += 4) {
      const name = `check-${d.key}-${dark ? 'dark' : 'light'}-${i / 4 + 1}`;
      const cells = FRAMES.slice(i, i + 4).map((f) => d.screens[f.key](dark)).join('');
      fs.writeFileSync(path.join(dir, `${name}.html`), `<!doctype html><html><head><meta charset="utf-8"><link href="${FONTS.split('&amp;').join('&')}" rel="stylesheet"><style>${CSS}</style></head><body style="background:#E8E8E6"><div style="display:flex;gap:30px;padding:20px">${cells}</div></body></html>`);
      shots.push(`${name} ${4 * 390 + 3 * 30 + 40} ${844 + 40}`);
    }
    fs.writeFileSync(path.join(dir, 'shots.txt'), shots.join('\n') + '\n');
    console.log(shots.length, 'check pages written to', dir);
    process.exit(0);
  }

  const written = [];
  const write = (file, html) => { fs.writeFileSync(path.join(OUT, `${file}.dc.html`), html); written.push(file); };

  // One overview per direction: every frame in light, the key ones in dark.
  for (const d of DIRS) {
    const light = section('Light', FRAMES.map((f) => cell(d, f, false, f.name.toUpperCase(), d.caps[f.key])));
    const dark = section('Dark: the key screens', FRAMES.filter((f) => f.dark && f.key !== 'login').map((f) => cell(d, f, true, f.name.toUpperCase(), d.caps[f.key])));
    const ans = notes(d.answers), il = linesOf(d.idea, 76);
    write(d.file, board(`Round 6 ${d.name}`, height(il, [light, dark, ans]), `ROUND 6 · MOBILE · DIRECTION ${d.key}`, `${d.key} · ${d.name}`, d.idea, il, [light, dark, ans].map((b) => b.html).join('\n')));
  }
  // One comparison per screen: the four directions, each frame in light, one of them in dark.
  for (const s of SCREENS) {
    const frames = FRAMES.filter((f) => f.screen === s.n);
    const blocks = frames.map((f) => section(`${f.name}, light`, DIRS.map((d) => cell(d, f, false, label(d), d.caps[f.key]))));
    const fd = frames.filter((f) => f.dark).pop();
    blocks.push(section(`${fd.name}, dark`, DIRS.map((d) => cell(d, fd, true, label(d), d.caps[fd.key]))));
    const look = notes([['Look for', s.look]]), wl = linesOf(s.what, 76);
    write(s.file, board(`Round 6 screen ${s.n}`, height(wl, [...blocks, look]), `ROUND 6 · MOBILE · SCREEN ${s.n} OF 5`, s.name, s.what, wl, [...blocks, look].map((b) => b.html).join('\n')));
  }
  console.log(written.length, 'boards written:', written.join(' '));
}

module.exports = { DIRS, FRAMES, SCREENS, CSS, FONTS, board, linesOf };
