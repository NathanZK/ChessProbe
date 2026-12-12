import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderSounds, SAMPLE_RATE } from './generate-sounds.mjs';

const dir = join(import.meta.dirname, '..', 'frontend', 'public', 'sounds');
const rendered = renderSounds();

test('the four cues are exactly the committed files', () => {
  assert.deepEqual(Object.keys(rendered).sort(), ['completion.wav', 'correct.wav', 'incorrect.wav', 'move.wav']);
  for (const [name, bytes] of Object.entries(rendered)) {
    assert.ok(readFileSync(join(dir, name)).equals(bytes), `${name} differs from scripts/generate-sounds.mjs: run \`node scripts/generate-sounds.mjs\``);
  }
});

test('each cue is a mono 16-bit PCM WAV of 0.06 to 0.45 s that does not clip', () => {
  for (const [name, bytes] of Object.entries(rendered)) {
    assert.equal(bytes.toString('latin1', 0, 4), 'RIFF');
    assert.equal(bytes.toString('latin1', 8, 16), 'WAVEfmt ');
    assert.equal(bytes.readUInt16LE(22), 1, `${name} mono`);
    assert.equal(bytes.readUInt32LE(24), SAMPLE_RATE);
    assert.equal(bytes.readUInt16LE(34), 16);
    const count = bytes.readUInt32LE(40) / 2;
    assert.equal(bytes.length, 44 + count * 2);
    const seconds = count / SAMPLE_RATE;
    assert.ok(seconds >= 0.06 && seconds <= 0.45, `${name}: ${seconds}s`);
    let peak = 0;
    for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(bytes.readInt16LE(44 + i * 2)));
    assert.ok(peak > 8000 && peak < 32767, `${name}: peak ${peak}`);
  }
});

test('generation is deterministic', () => {
  const again = renderSounds();
  for (const name of Object.keys(rendered)) assert.ok(rendered[name].equals(again[name]), name);
});
