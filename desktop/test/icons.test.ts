import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(__dirname, '..', '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  build: { mac: { icon: string }; linux: { extraResources: { from: string; to: string }[] } };
};

// electron-builder needs at least 512 px for macOS and 256 px for Windows; a PNG stores its size at byte 16.
const pngSize = (file: string): [number, number] => {
  const bytes = readFileSync(join(root, file));
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG', `${file} is not a PNG`);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

test('the application icons exist at 1024 px', () => {
  assert.deepEqual(pngSize('resources/icon.png'), [1024, 1024]);
  assert.deepEqual(pngSize(pkg.build.mac.icon), [1024, 1024]);
});

test('the Linux window icon is packaged where main.ts looks for it', () => {
  assert.ok(pkg.build.linux.extraResources.some((r) => r.from === 'resources/icon.png' && r.to === 'icon.png'));
});
