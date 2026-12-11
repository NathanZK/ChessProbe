import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { helpMenu, licencesDir, REQUIRED_NOTICES } from '../src/menu';

test('the licences folder is the staged licences folder, packaged or not', () => {
  assert.equal(licencesDir({ packaged: true, resourcesPath: '/app/Resources', stageDir: '/dev/stage' }), join('/app/Resources', 'licenses'));
  assert.equal(licencesDir({ packaged: false, resourcesPath: '/app/Resources', stageDir: '/dev/stage' }), join('/dev/stage', 'licenses'));
});

test('Help has one entry that opens the licences folder', async () => {
  const opened: string[] = [];
  const errors: string[] = [];
  const menu = helpMenu(() => '/res/licenses', (p) => { opened.push(p); return Promise.resolve(''); }, (m) => errors.push(m), () => true);
  assert.equal(menu.role, 'help');
  const items = menu.submenu as { label: string; click: () => void }[];
  assert.equal(items.length, 1);
  assert.equal(items[0]?.label, 'Licences and Notices');
  items[0]?.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, ['/res/licenses']);
  assert.deepEqual(errors, []);
});

test('a folder that cannot be opened is reported, not thrown', async () => {
  const errors: string[] = [];
  const menu = helpMenu(() => '/missing', () => Promise.resolve('Failed to open path'), (m) => errors.push(m), () => true);
  (menu.submenu as { click: () => void }[])[0]?.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, ['ChessProbe cannot open /missing: Failed to open path']);
});

test('missing notice files give a useful error and nothing is opened', async () => {
  const opened: string[] = [];
  const errors: string[] = [];
  const menu = helpMenu(() => '/res/licenses', (p) => { opened.push(p); return Promise.resolve(''); }, (m) => errors.push(m), (p) => !p.endsWith('THIRD-PARTY-NOTICES.md'));
  (menu.submenu as { click: () => void }[])[0]?.click();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(opened, []);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /missing from .*licenses: THIRD-PARTY-NOTICES\.md\. Reinstall/);
  assert.deepEqual(REQUIRED_NOTICES, ['ChessProbe-LICENSE.txt', 'THIRD-PARTY-NOTICES.md', 'Copying.txt']);
});
