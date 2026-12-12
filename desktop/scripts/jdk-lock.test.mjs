import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { checkJdk, jdkPlaceholders, jlinkReleaseArgs, parseRelease, readJdkLock } from './jdk-lock.mjs';

const root = join(import.meta.dirname, '..');
const lock = readJdkLock(root);
const release = (implementor) => `IMPLEMENTOR="Eclipse Adoptium"\nIMPLEMENTOR_VERSION="${implementor}"\nJAVA_VERSION="21.0.11"\n`;

test('the pinned build passes and another build, another vendor or a missing field fails', () => {
  assert.deepEqual(checkJdk(release(`Temurin-${lock.build}`), lock), []);
  assert.match(checkJdk(release('Temurin-21.0.13+11'), lock)[0], /Temurin-21\.0\.13\+11 but jdk\.lock\.json pins Temurin-21\.0\.11\+10/);
  assert.match(checkJdk(release('Zulu21.32+17-CA'), lock)[0], /Zulu/);
  assert.equal(checkJdk('JAVA_VERSION="21"\n', lock).length, 1);
});

test('a release file is parsed with or without quotes', () => {
  assert.deepEqual(parseRelease('A="x y"\nB=z\n# c\n'), { A: 'x y', B: 'z' });
});

test('the lock names the build, the form actions/setup-java matches it by, a tag-exact source URL and its SHA-256, and the notices head has the placeholders the stage fills', () => {
  assert.match(lock.source.sha256, /^[0-9a-f]{64}$/);
  assert.ok(lock.source.url.includes(encodeURIComponent(lock.source.tag)) && lock.source.url.includes(lock.build.replace('+', '_')));
  assert.equal(jdkPlaceholders(lock)['{{JAVA_SOURCE_TAG}}'], 'jdk-21.0.11%2B10');
  const head = readFileSync(join(root, 'licenses', 'THIRD-PARTY-NOTICES.md'), 'utf8');
  for (const placeholder of Object.keys(jdkPlaceholders(lock))) assert.ok(head.includes(placeholder), placeholder);
});

test('a staged runtime that is not the pinned build is marked as not releasable; the pinned one is not', async () => {
  const { unpinnedNotice } = await import('./jdk-lock.mjs');
  assert.equal(unpinnedNotice(release(`Temurin-${lock.build}`), lock), '');
  assert.match(unpinnedNotice('JAVA_VERSION="21.0.12"\n', lock), /^\*\*Not a release build:\*\* .*must not be distributed/);
});

test('a jlink-shaped release file (only JAVA_VERSION and MODULES) is not the pinned build, which is why the runtime is linked with the JDK\'s release keys', () => {
  assert.equal(checkJdk('JAVA_VERSION="21.0.11"\nMODULES="java.base"\n', lock).length, 1);
});

const javaHome = process.env.JAVA_HOME;
const jlink = javaHome ? join(javaHome, 'bin', process.platform === 'win32' ? 'jlink.exe' : 'jlink') : '';
test('a runtime linked with jlinkReleaseArgs keeps the JDK\'s IMPLEMENTOR_VERSION, so staging can tell the build', { skip: !jlink || !existsSync(jlink) ? 'no JDK with jlink at JAVA_HOME' : false }, () => {
  const out = join(mkdtempSync(join(tmpdir(), 'jlink-')), 'runtime');
  execFileSync(jlink, ['--add-modules', 'java.base', ...jlinkReleaseArgs(javaHome), '--output', out], { stdio: 'ignore' });
  const linked = parseRelease(readFileSync(join(out, 'release'), 'utf8'));
  const jdkRelease = parseRelease(readFileSync(join(javaHome, 'release'), 'utf8'));
  assert.ok(jdkRelease.IMPLEMENTOR_VERSION, 'the JDK under test has an implementor version');
  assert.equal(linked.IMPLEMENTOR_VERSION, jdkRelease.IMPLEMENTOR_VERSION);
  assert.equal(checkJdk(readFileSync(join(out, 'release'), 'utf8'), { build: jdkRelease.IMPLEMENTOR_VERSION.replace(/^Temurin-/, '') }).length, jdkRelease.IMPLEMENTOR_VERSION.startsWith('Temurin-') ? 0 : 1);
});
