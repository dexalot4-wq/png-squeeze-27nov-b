// Screenshot Squeezer v3 — lossless PNG recompressor for png-squeeze-01.
// Screens the same forms the kit's scale compressor screens (palette by
// count / by luminance, grey / grey+alpha / RGB / RGBA, tRNS-key forms),
// tries fixed + minsum + pairs filter choices per form, and keeps the
// smallest zlib level 9 stream. Fully deterministic: no clock, no random.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

// ---- CRC32 (IEEE) ----
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out[4] = type.charCodeAt(0); out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2); out[7] = type.charCodeAt(3);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// ---- PNG decode (stored RGBA 8-bit input) ----
interface Decoded { width: number; height: number; rgba: Uint8Array; }
function decodePng(buf: Uint8Array): Decoded {
  let pos = 8;
  let width = 0, height = 0, colorType = 0, bitDepth = 0;
  const idat: Uint8Array[] = [];
  let idatLen = 0;
  while (pos + 8 <= buf.length) {
    const len = (buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3];
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = (data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3];
      height = (data[4] << 24) | (data[5] << 16) | (data[6] << 8) | data[7];
      bitDepth = data[8]; colorType = data[9];
    } else if (type === 'IDAT') { idat.push(data); idatLen += len; }
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (colorType !== 6 || bitDepth !== 8) throw new Error(`unsupported input: type ${colorType} depth ${bitDepth}`);
  const z = new Uint8Array(idatLen);
  let off = 0;
  for (const d of idat) { z.set(d, off); off += d.length; }
  const raw = inflateSync(z);
  const bpp = 4, stride = width * bpp;
  const rgba = new Uint8Array(width * height * bpp);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const f = raw[rp++];
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const v = raw[rp++];
      const a = x >= bpp ? row[x - bpp] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= bpp ? prev[x - bpp] : 0;
      if (f === 0) row[x] = v;
      else if (f === 1) row[x] = (v + a) & 0xff;
      else if (f === 2) row[x] = (v + b) & 0xff;
      else if (f === 3) row[x] = (v + ((a + b) >> 1)) & 0xff;
      else row[x] = (v + paeth(a, b, c)) & 0xff;
    }
  }
  return { width, height, rgba };
}

// ---- Analysis ----
interface Colour { r: number; g: number; b: number; a: number; word: number; count: number; }
function analyse(rgba: Uint8Array): { opaque: boolean; grey: boolean; colours: Colour[] | null } {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true, grey = true;
  const counts = new Map<number, number>();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  if (many) return { opaque, grey, colours: null };
  const colours: Colour[] = [...counts.keys()].map((c) => {
    const b = new Uint8Array(Uint32Array.of(c).buffer);
    return { r: b[0], g: b[1], b: b[2], a: b[3], word: c, count: counts.get(c)! };
  });
  return { opaque, grey, colours };
}

// One fully transparent value every non-opaque pixel shares, unused by opaque pixels.
function transparentKey(rgba: Uint8Array, grey: boolean): number | null {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba: Uint8Array, ct: number): Uint8Array {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) { out[s] = rgba[d]; out[s + 1] = rgba[d + 3]; }
    else { out[s] = rgba[d]; out[s + 1] = rgba[d + 1]; out[s + 2] = rgba[d + 2]; }
  }
  return out;
}

function paletteForm(rgba: Uint8Array, colours: Colour[], order: 'count' | 'luminance'): { plte: Uint8Array; trns: Uint8Array | null; indices: Uint8Array } {
  const lum = (c: Colour) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map<number, number>(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r; plte[i * 3 + 1] = c.g; plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i])!;
  return { plte, trns, indices };
}

// ---- Filtering ----
function filterRowInto(f: number, row: Uint8Array, prev: Uint8Array | null, bpp: number, out: Uint8Array): void {
  for (let x = 0; x < row.length; x++) {
    const a = x >= bpp ? row[x - bpp] : 0;
    const b = prev ? prev[x] : 0;
    const c = prev && x >= bpp ? prev[x - bpp] : 0;
    if (f === 0) out[x] = row[x];
    else if (f === 1) out[x] = (row[x] - a) & 0xff;
    else if (f === 2) out[x] = (row[x] - b) & 0xff;
    else if (f === 3) out[x] = (row[x] - ((a + b) >> 1)) & 0xff;
    else out[x] = (row[x] - paeth(a, b, c)) & 0xff;
  }
}
function signedSum(row: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < row.length; i++) { const v = row[i]; s += v < 128 ? v : 256 - v; }
  return s;
}
const PAIR_SEEN = new Uint32Array(65536);
let pairStamp = 0;
function pairsOf(row: Uint8Array): number {
  pairStamp++;
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (PAIR_SEEN[pair] !== pairStamp) { PAIR_SEEN[pair] = pairStamp; n++; }
  }
  return n;
}

type Choice = number | 'minsum' | 'pairs' | 'brute';
const BRUTE_CONTEXT = 32768;
const BRUTE_LEVEL = 4;
function filtered(samples: Uint8Array, width: number, height: number, bpp: number, choice: Choice): Uint8Array {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = new Uint8Array(stride);
  const trials: Uint8Array[] = [];
  if (choice === 'minsum' || choice === 'pairs' || choice === 'brute') {
    for (let t = 0; t < 5; t++) trials.push(new Uint8Array(stride));
  }
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRowInto(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    if (choice === 'brute') {
      // Each filter tried by actually deflating this row after the 32 KiB
      // written before it (as the kit's scale compressor does).
      const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
      const rowBuf = new Uint8Array(stride + 1);
      let type = 0, best = Infinity;
      for (let t = 0; t < 5; t++) {
        filterRowInto(t, cur, prev, bpp, trials[t]);
        rowBuf[0] = t;
        rowBuf.set(trials[t], 1);
        const len = deflateSync(rowBuf, before.length === 0 ? { level: BRUTE_LEVEL, memLevel: 9 } : { level: BRUTE_LEVEL, memLevel: 9, dictionary: before }).length;
        if (len < best) { best = len; type = t; }
      }
      raw[at] = type;
      raw.set(trials[type], at + 1);
      continue;
    }
    let type = 0, best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRowInto(t, cur, prev, bpp, trials[t]);
      const cost = choice === 'minsum' ? signedSum(trials[t]) : pairsOf(trials[t]);
      if (cost < best) { best = cost; type = t; }
    }
    raw[at] = type;
    raw.set(trials[type], at + 1);
  }
  return raw;
}

// ---- Forms & screening ----
interface Form { colourType: number; bpp: number; samples: Uint8Array; plte: Uint8Array | null; trns: Uint8Array | null; filters: Choice[]; }
const CH_FILTERS: Choice[] = [0, 1, 2, 3, 4, 'minsum', 'pairs', 'brute'];
const PAL_FILTERS: Choice[] = [0, 1, 2, 3, 4, 'minsum', 'pairs', 'brute'];

function formsOf(rgba: Uint8Array): Form[] {
  const { opaque, grey, colours } = analyse(rgba);
  const forms: Form[] = [];
  if (colours !== null) {
    for (const order of ['count', 'luminance'] as const) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters: PAL_FILTERS });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct: number, trns: Uint8Array | null = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) { trns = new Uint8Array(2); trns[0] = 0; trns[1] = key; }
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) {
      trns = new Uint8Array(6);
      trns[0] = 0; trns[1] = (key >>> 16) & 0xff; trns[2] = 0; trns[3] = (key >>> 8) & 0xff; trns[4] = 0; trns[5] = key & 0xff;
    }
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct]!;
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: CH_FILTERS });
  return forms;
}

function encode(width: number, height: number, rgba: Uint8Array): Uint8Array {
  let best: { bytes: number; form: Form; data: Uint8Array; zlib: Uint8Array } | null = null;
  for (const form of formsOf(rgba)) {
    const chunks = (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);
    for (const choice of form.filters) {
      if (choice === 'brute') continue; // brute runs once, on the winning form only
      const data = filtered(form.samples, width, height, form.bpp, choice);
      const zlib = deflateSync(data, { level: 9, memLevel: 9 });
      const bytes = zlib.length + chunks;
      if (best === null || bytes < best.bytes) best = { bytes, form, data, zlib };
    }
  }
  // Brute-force per-row filter choice on the winning form only.
  {
    const form = best!.form;
    const data = filtered(form.samples, width, height, form.bpp, 'brute');
    const zlib = deflateSync(data, { level: 9, memLevel: 9 });
    if (zlib.length < best!.zlib.length) { best!.data = data; best!.zlib = zlib; }
  }
  // Winner: also try the filtered strategy.
  const alt = deflateSync(best!.data, { level: 9, memLevel: 9, strategy: 1 });
  if (alt.length < best!.zlib.length) best!.zlib = alt;
  const { form, zlib } = best!;
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width); dv.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = form.colourType; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const parts: Uint8Array[] = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr)];
  if (form.plte) parts.push(chunk('PLTE', form.plte));
  if (form.trns) parts.push(chunk('tRNS', form.trns));
  parts.push(chunk('IDAT', zlib));
  parts.push(chunk('IEND', new Uint8Array(0)));
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const img = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encode(img.width, img.height, img.rgba));
}
