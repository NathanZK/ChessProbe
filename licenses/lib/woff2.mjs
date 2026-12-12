// Reads the 'name' table of a WOFF2 font (family, version, copyright) without dependencies, so the fonts that ship can be
// compared with what the notices say. WOFF2: https://www.w3.org/TR/WOFF2/ (the 'name' table is never transformed).
import { brotliDecompressSync } from 'node:zlib';

const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];
const NAMES = { 0: 'copyright', 1: 'family', 5: 'version', 14: 'licenseURL' };

function base128(b, o) {
  let v = 0;
  for (let i = 0; i < 5; i++) {
    const c = b[o + i];
    v = v * 128 + (c & 127);
    if (!(c & 128)) return [v, i + 1];
  }
  throw new Error('bad WOFF2 variable-length integer');
}

/** @returns {{copyright?: string, family?: string, version?: string, licenseURL?: string}} */
export function readWoff2Names(b) {
  if (b.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2 font');
  const count = b.readUInt16BE(12);
  const compressedLength = b.readUInt32BE(20);
  let o = 48;
  const tables = [];
  for (let i = 0; i < count; i++) {
    const flags = b[o++];
    let tag = KNOWN[flags & 63];
    if ((flags & 63) === 63) { tag = b.toString('latin1', o, o + 4); o += 4; }
    const transform = (flags >> 6) & 3;
    const [original, n1] = base128(b, o);
    o += n1;
    let length = original;
    const transformed = tag === 'glyf' || tag === 'loca' ? transform !== 3 : transform !== 0;
    if (transformed) { const [t, n2] = base128(b, o); o += n2; length = t; }
    tables.push({ tag, length });
  }
  const raw = brotliDecompressSync(b.subarray(o, o + compressedLength));
  let p = 0;
  let name;
  for (const t of tables) { if (t.tag === 'name') name = raw.subarray(p, p + t.length); p += t.length; }
  if (!name) throw new Error('the font has no name table');
  const out = {};
  const records = name.readUInt16BE(2);
  const strings = name.readUInt16BE(4);
  for (let i = 0; i < records; i++) {
    const r = 6 + i * 12;
    const platform = name.readUInt16BE(r);
    const id = name.readUInt16BE(r + 6);
    if (!(id in NAMES)) continue;
    const bytes = name.subarray(strings + name.readUInt16BE(r + 10), strings + name.readUInt16BE(r + 10) + name.readUInt16BE(r + 8));
    const text = platform === 3 || platform === 0 ? Buffer.from(bytes).swap16().toString('utf16le') : bytes.toString('latin1');
    if (!(NAMES[id] in out) || platform === 3) out[NAMES[id]] = text.replace(/\s+/g, ' ').trim();
  }
  return out;
}
