// A minimal, defensive ZIP reader (stored and deflated entries, no ZIP64), enough to read jar files without starting a
// JVM. Archives are only read in memory, never extracted to disk. It refuses what could mislead a reader: ZIP64, unsafe
// entry names, duplicate entry names, entries larger than MAX_ENTRY, and entries whose content does not match the
// size and CRC-32 the archive declares.
import { crc32, inflateRawSync } from 'node:zlib';

export const MAX_ENTRY = 128 * 1024 * 1024;

function checkName(name) {
  if (name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) {
    throw new Error(`unsafe archive entry name ${JSON.stringify(name)}`);
  }
}

export function readZip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a ZIP file: no end-of-central-directory record');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new Error('ZIP64 archives are not supported by this reader');
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('corrupt ZIP central directory');
    const method = buffer.readUInt16LE(offset + 10);
    const crc = buffer.readUInt32LE(offset + 16);
    const compressed = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    if (compressed === 0xffffffff || size === 0xffffffff || local === 0xffffffff) throw new Error('ZIP64 entries are not supported by this reader');
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    checkName(name);
    if (entries.has(name)) throw new Error(`duplicate archive entry ${JSON.stringify(name)}`);
    entries.set(name, { name, method, crc, compressed, size, local });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const data = (entry) => {
    if (entry.size > MAX_ENTRY) throw new Error(`archive entry ${entry.name} is ${entry.size} bytes, more than the ${MAX_ENTRY} allowed`);
    if (buffer.readUInt32LE(entry.local) !== 0x04034b50) throw new Error(`corrupt ZIP local header for ${entry.name}`);
    const localName = buffer.toString('utf8', entry.local + 30, entry.local + 30 + buffer.readUInt16LE(entry.local + 26));
    if (localName !== entry.name) throw new Error(`archive entry ${entry.name} has another name in its local header (${JSON.stringify(localName)})`);
    if (buffer.readUInt16LE(entry.local + 6) & 1) throw new Error(`archive entry ${entry.name} is encrypted`);
    const start = entry.local + 30 + buffer.readUInt16LE(entry.local + 26) + buffer.readUInt16LE(entry.local + 28);
    const raw = buffer.subarray(start, start + entry.compressed);
    let out;
    if (entry.method === 0) out = Buffer.from(raw);
    else if (entry.method === 8) out = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY });
    else throw new Error(`unsupported ZIP compression method ${entry.method} for ${entry.name}`);
    if (out.length !== entry.size) throw new Error(`archive entry ${entry.name} is ${out.length} bytes but declares ${entry.size}`);
    if (crc32(out) !== entry.crc) throw new Error(`archive entry ${entry.name} does not match its CRC-32`);
    return out;
  };
  return {
    names: () => [...entries.keys()].sort(),
    has: (name) => entries.has(name),
    read: (name) => {
      const entry = entries.get(name);
      if (!entry) throw new Error(`no archive entry ${name}`);
      return data(entry);
    },
  };
}
