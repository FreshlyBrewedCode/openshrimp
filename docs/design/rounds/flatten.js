// Turns each .dc.html board into plain standalone HTML (no support.js needed).
// Animated boards also get one paused, seeked page per phase, so frames render deterministically.
const fs = require('fs'), path = require('path');
const [src, out] = process.argv.slice(2);
const FRAMES = { R2Motion: [.06, .24, .42, .60, .78], R3Motion: [.05, .22, .40, .58, .76], R4Motion: [.10, .35, .60, .85] };
const shots = [];
for (const f of fs.readdirSync(src).filter(f => f.endsWith('.dc.html')).sort()) {
  const t = fs.readFileSync(path.join(src, f), 'utf8');
  const body = t.match(/<x-dc>([\s\S]*)<\/x-dc>/)[1];
  const helmet = (body.match(/<helmet>([\s\S]*?)<\/helmet>/) || [, ''])[1];
  const props = JSON.parse(t.match(/data-props='([^']*)'/)[1]);
  const page = extra => `<!doctype html><html><head><meta charset="utf-8">${helmet}${extra}</head><body>${body.replace(/<helmet>[\s\S]*?<\/helmet>/, '')}</body></html>`
    .split('{{accent}}').join(props.accent.default);
  const name = f.replace('.dc.html', ''), { width, height } = props.$preview;
  const emit = (n, extra) => { fs.writeFileSync(path.join(out, n + '.html'), page(extra)); shots.push({ name: n, width, height }); };
  if (FRAMES[name]) {
    const dur = Number(t.match(/animation-duration:(\d+)s/)[1]);
    FRAMES[name].forEach((p, i) => emit(`${name}-frame${i + 1}`,
      `<style>.an{animation-delay:-${(p * dur).toFixed(2)}s!important;animation-play-state:paused!important}</style>`));
  } else emit(name, '');
}
fs.writeFileSync(path.join(out, 'shots.txt'), shots.map(s => `${s.name} ${s.width} ${s.height}`).join('\n') + '\n');
console.log(shots.length, 'pages written');
