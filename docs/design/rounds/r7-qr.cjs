// A small QR encoder for the round-7 boards (byte mode, versions 1 to 10, levels L and M), so the
// pairing screens show a real code of the real size: the smallest version that holds the text,
// the mask with the lowest penalty. No dependency. The boards' codes are checked by scanning the
// rendered PNG (zbarimg), see round-7-touch-splash-pairing.md. Usage: require('./r7-qr.cjs').
const RAW = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346]; // codewords per version
const ECC = { L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18], M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26] }; // per block
const BLOCKS = { L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4], M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5] };
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const FORMAT = { L: 1, M: 0 };

const dataCodewords = (v, level) => RAW[v - 1] - ECC[level][v - 1] * BLOCKS[level][v - 1];
// What a version holds: bytes in byte mode, characters in alphanumeric mode (0-9 A-Z $%*+-./: space).
const capacity = (v, level) => {
  const bits = dataCodewords(v, level) * 8;
  const bytes = Math.floor((bits - 4 - (v < 10 ? 8 : 16)) / 8);
  const rest = bits - 4 - (v < 10 ? 9 : 11);
  return { bytes, alnum: Math.floor(rest / 11) * 2 + (rest % 11 >= 6 ? 1 : 0) };
};

// GF(256) arithmetic and the Reed-Solomon remainder.
const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11d); z ^= ((y >>> i) & 1) * x; } return z; };
const divisor = (degree) => {
  const r = new Array(degree).fill(0); r[degree - 1] = 1; let root = 1;
  for (let i = 0; i < degree; i++) { for (let j = 0; j < degree; j++) { r[j] = mul(r[j], root); if (j + 1 < degree) r[j] ^= r[j + 1]; } root = mul(root, 2); }
  return r;
};
const remainder = (data, div) => { const r = div.map(() => 0); for (const b of data) { const f = b ^ r.shift(); r.push(0); div.forEach((c, i) => { r[i] ^= mul(c, f); }); } return r; };

function encode(text, level = 'M') {
  const bytes = [...Buffer.from(text, 'utf8')];
  let v = 1;
  while (v <= 10 && capacity(v, level).bytes < bytes.length) v++;
  if (v > 10) throw new Error(`"${text}" does not fit version 10 at level ${level}`);
  // The bit stream: mode, count, data, terminator, padding.
  const bits = [];
  const put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(bytes.length, v < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
  const total = dataCodewords(v, level) * 8;
  put(0, Math.min(4, total - bits.length));
  while (bits.length % 8) bits.push(0);
  for (let pad = 0xec; bits.length < total; pad ^= 0xec ^ 0x11) put(pad, 8);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // Blocks, each with its error correction, interleaved.
  const nb = BLOCKS[level][v - 1], ecl = ECC[level][v - 1], raw = RAW[v - 1];
  const short = nb - (raw % nb), shortLen = Math.floor(raw / nb), div = divisor(ecl), blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const dat = data.slice(k, k + shortLen - ecl + (i < short ? 0 : 1)); k += dat.length;
    const ecc = remainder(dat, div);
    if (i < short) dat.push(0);
    blocks.push(dat.concat(ecc));
  }
  const all = [];
  for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ecl || j >= short) all.push(b[i]); });
  // The matrix: function patterns first.
  const n = v * 4 + 17, m = Array.from({ length: n }, () => new Array(n).fill(false)), fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (x, y, dark) => { if (x >= 0 && x < n && y >= 0 && y < n) { m[y][x] = dark; fn[y][x] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const al = ALIGN[v - 1];
  al.forEach((cx, i) => al.forEach((cy, j) => {
    if ((i === 0 && j === 0) || (i === 0 && j === al.length - 1) || (i === al.length - 1 && j === 0)) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }));
  const format = (mask) => {
    const d = (FORMAT[level] << 3) | mask; let rem = d;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const f = ((d << 10) | rem) ^ 0x5412, bit = (i) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0);
  if (v >= 7) {
    let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const f = (v << 12) | rem;
    for (let i = 0; i < 18; i++) { const dark = ((f >>> i) & 1) === 1, a = n - 11 + (i % 3), b = Math.floor(i / 3); set(a, b, dark); set(b, a, dark); }
  }
  // The data, in the zigzag from the lower right.
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, up = ((right + 1) & 2) === 0, y = up ? n - 1 - vert : vert;
      if (!fn[y][x] && i < all.length * 8) { m[y][x] = ((all[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; }
    }
  }
  // The mask with the lowest penalty.
  const MASK = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0, (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0];
  const apply = (k) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!fn[y][x] && MASK[k](x, y)) m[y][x] = !m[y][x]; };
  const penalty = () => {
    let p = 0, dark = 0;
    const runs = (get) => { for (let a = 0; a < n; a++) { let run = 1; for (let b = 1; b <= n; b++) { if (b < n && get(a, b) === get(a, b - 1)) run++; else { if (run >= 5) p += run - 2; run = 1; } } } };
    runs((a, b) => m[a][b]); runs((a, b) => m[b][a]);
    for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
    const pat = [true, false, true, true, true, false, true, false, false, false, false], rev = [...pat].reverse();
    const hit = (get) => { for (let a = 0; a < n; a++) for (let b = 0; b + 11 <= n; b++) { if (pat.every((d, k) => get(a, b + k) === d)) p += 40; if (rev.every((d, k) => get(a, b + k) === d)) p += 40; } };
    hit((a, b) => m[a][b]); hit((a, b) => m[b][a]);
    for (const row of m) for (const d of row) if (d) dark++;
    return p + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
  };
  let best = 0, low = Infinity;
  for (let k = 0; k < 8; k++) { apply(k); format(k); const p = penalty(); if (p < low) { low = p; best = k; } apply(k); }
  apply(best); format(best);
  return { version: v, level, size: n, modules: m, bytes: bytes.length };
}

// The code as an SVG of `unit` design units a module: dark modules as runs, no quiet zone (the
// white surface around it is the quiet zone).
const svg = (qr, unit, dark = '#000') => {
  let d = '';
  qr.modules.forEach((row, y) => { for (let x = 0; x < qr.size; x++) { if (!row[x]) continue; let e = x; while (e + 1 < qr.size && row[e + 1]) e++; d += `M${x} ${y}h${e - x + 1}v1h-${e - x + 1}z`; x = e; } });
  const side = qr.size * unit;
  return `<svg viewBox="0 0 ${qr.size} ${qr.size}" width="${side}" height="${side}" shape-rendering="crispEdges" style="display:block;flex:none" role="img" aria-label="QR code"><path d="${d}" fill="${dark}"/></svg>`;
};

module.exports = { encode, svg, capacity };
