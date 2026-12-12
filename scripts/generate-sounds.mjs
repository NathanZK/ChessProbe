#!/usr/bin/env node
// Generates the four sound cues of the interface (frontend/public/sounds/*.wav) from nothing but arithmetic, so their origin
// is this file (#1020). Plain sine tones with a short attack and an exponential decay, 44.1 kHz, mono, 16-bit PCM. The output
// is deterministic: `node scripts/generate-sounds.test.mjs` regenerates every file in memory and compares the bytes.
//
// Usage: node scripts/generate-sounds.mjs   (rewrites frontend/public/sounds/)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SAMPLE_RATE = 44100;
const PEAK = 0.5; // of full scale: no clipping

/** One tone: `frequency` Hz for `seconds`, with a 3 ms attack and a decay that leaves about 0.1% at the end. */
function tone(frequency, seconds, gain = 1) {
  const count = Math.round(seconds * SAMPLE_RATE);
  const attack = Math.round(0.003 * SAMPLE_RATE);
  const samples = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const envelope = Math.min(1, i / attack) * Math.exp((-6.9 * i) / count);
    samples[i] = gain * envelope * Math.sin((2 * Math.PI * frequency * i) / SAMPLE_RATE);
  }
  return samples;
}

const sequence = (...parts) => Float64Array.from(parts.flatMap((p) => [...p]));

/** The cues: a short tick, a rising pair, a falling pair and a three-note rise. */
export const CUES = {
  move: () => tone(900, 0.06),
  correct: () => sequence(tone(784, 0.12), tone(1175, 0.24)),
  incorrect: () => sequence(tone(311, 0.14), tone(233, 0.28)),
  completion: () => sequence(tone(523, 0.12), tone(659, 0.12), tone(784, 0.2)),
};

/** 44-byte RIFF/WAVE header and 16-bit little-endian samples. */
export function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v * PEAK)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export const renderSounds = () => Object.fromEntries(Object.entries(CUES).map(([name, cue]) => [`${name}.wav`, wav(cue())]));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'frontend', 'public', 'sounds');
  mkdirSync(dir, { recursive: true });
  for (const [name, bytes] of Object.entries(renderSounds())) {
    writeFileSync(join(dir, name), bytes);
    console.log(`${name}: ${bytes.length} bytes`);
  }
}
