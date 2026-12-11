import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from './check-dependencies.mjs';

const advisory = (name, severity) => ({ name, severity, via: [{ title: 'Advisory', url: 'https://example.test/a' }] });
const audit = (...vulnerabilities) => ({ vulnerabilities: Object.fromEntries(vulnerabilities.map((v) => [v.name, v])) });
const clean = audit();
const check = (overrides) => evaluate({ all: clean, production: clean, electronVersion: '45.6.1', latestElectronMajor: 45, ...overrides });

test('a clean tree on a supported Electron passes', () => assert.deepEqual(check({}).failures, []));

test('a high advisory in a production dependency fails', () => {
  const tree = audit(advisory('left-pad', 'high'));
  assert.equal(check({ all: tree, production: tree }).failures.length, 1);
});

test('a moderate production advisory and build-tool advisories are reported but do not fail', () => {
  const result = check({ all: audit(advisory('tar', 'high'), advisory('yaml', 'moderate')), production: audit(advisory('yaml', 'moderate')) });
  assert.deepEqual(result.failures, []);
  assert.equal(result.buildTooling.length, 2);
});

test('any advisory against the pinned Electron fails, naming it', () => {
  const failures = check({ all: audit(advisory('electron', 'moderate')) }).failures;
  assert.match(failures[0], /Electron 45\.6\.1.*Advisory/);
});

test('an end-of-life Electron major fails, the oldest supported one passes', () => {
  assert.match(check({ electronVersion: '42.0.0' }).failures[0], /end of life/);
  assert.deepEqual(check({ electronVersion: '43.0.0' }).failures, []);
});

test('an Electron range instead of an exact pin fails', () => {
  assert.match(check({ electronVersion: "^45.6.1" }).failures[0], /exact version/);
});
