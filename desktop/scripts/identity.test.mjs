// The application identifier is part of the application's identity on every operating system and must not change
// after the first signed release (docs/architecture/desktop.md, "Application identifier"). This pins it, and checks
// that nothing else in the shell or the packaging scripts spells it out, so there is one place to change.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';

const root = join(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('the application identifier is the owner\'s own GitHub namespace, in reverse-DNS form', () => {
  assert.equal(manifest.build.appId, 'io.github.nathanzk.chessprobe.desktop');
  assert.match(manifest.build.appId, /^[a-z0-9]+(\.[a-z0-9-]+)+$/, 'lower-case letters, digits and hyphens only: valid on macOS and Windows');
});

test('only package.json spells the identifier out', () => {
  for (const dir of ['src', 'scripts']) {
    for (const file of readdirSync(join(root, dir), { recursive: true }).filter((f) => /\.(ts|mjs)$/.test(f) && f !== 'identity.test.mjs')) {
      assert.equal(/io\.github\./.test(readFileSync(join(root, dir, file), 'utf8')), false, `${dir}/${file}`);
    }
  }
});

test('no packaging setting overrides the identity electron-builder derives from appId', () => {
  const { mac = {}, win = {}, nsis, linux = {}, extraMetadata, protocols, publish } = manifest.build;
  // One appId feeds the macOS bundle ids and signature, the Windows installer GUID and shortcut AppUserModelID.
  for (const key of ['helperBundleId', 'helperGPUBundleId', 'helperRendererBundleId', 'helperPluginBundleId', 'helperEHBundleId', 'helperNPBundleId', 'extendInfo', 'appId']) {
    assert.equal(mac[key], undefined, `mac.${key}`);
  }
  assert.equal(manifest.build['helper-bundle-id'], undefined, 'deprecated top-level helper bundle id');
  assert.equal(win.appId, undefined, 'win.appId');
  assert.equal(nsis?.guid, undefined, 'nsis.guid would decouple the installer identity from appId');
  assert.equal(linux.desktop, undefined, 'a custom .desktop entry would carry its own identifier');
  assert.equal(manifest.build.appImage?.desktop, undefined, 'a custom AppImage .desktop entry would carry its own identifier');
  assert.equal(manifest.build.extends, undefined, 'an extended configuration could override the identity');
  // electron-builder reads desktopName from the application metadata (package.json), not from build.linux.
  assert.equal(manifest.desktopName, undefined, 'desktopName would change the Linux window class; decide that on purpose (#992)');
  assert.equal(extraMetadata?.desktopName, undefined);
  assert.equal(extraMetadata?.name, undefined);
  assert.equal(protocols, undefined, 'a URL scheme registration would be part of the identity');
  assert.equal(publish, undefined, 'update feeds are tied to the identity; none is configured yet (#895)');
  assert.equal(linux.executableName, 'chessprobe');
});

test('documents the Windows installer GUID that electron-builder 26.18.0 derives from the identifier', () => {
  const { UUID } = createRequire(import.meta.url)('builder-util-runtime');
  // This restates the derivation (it does not call electron-builder), so it documents 26.18.0's behaviour only: NsisTarget uses UUID v5 of appId in its own namespace for the GUID and the uninstall key.
  const guid = UUID.v5(manifest.build.appId, UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3'));
  assert.equal(guid, '548395b0-daaf-5c51-b95c-10379c98d8da');
});

test('no electron-builder configuration file exists beside package.json that could override the identity', () => {
  for (const name of ['electron-builder.yml', 'electron-builder.yaml', 'electron-builder.json', 'electron-builder.json5', 'electron-builder.toml', 'electron-builder.js', 'electron-builder.cjs', 'electron-builder.ts']) {
    assert.equal(existsSync(join(root, name)), false, name);
  }
});
