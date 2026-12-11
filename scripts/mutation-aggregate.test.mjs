// Run with: node --test scripts/mutation-aggregate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aggregate } from './mutation-aggregate.mjs';
import { isComplete } from './mutation-drift.mjs';
import { planMatrix, selectTests, pitClassPatterns, testTier } from './mutation-plan.mjs';

const P = 'backend/src/main/kotlin/com/chessprobe/service/';
const F = 'frontend/src/utils/';
const manifest = { rules: [
  { glob: `${P}A.kt`, status: 'measured', shard: 'backend-a', reason: 'r' },
  { glob: `${P}B.kt`, status: 'measured', shard: 'backend-b', reason: 'r' },
  { glob: `${F}u.ts`, status: 'measured', shard: 'frontend-u', reason: 'r' },
] };
const prod = new Map([[`${P}A.kt`, 10], [`${P}B.kt`, 10], [`${F}u.ts`, 10]]);
const pit = (cls, src, status = 'KILLED') => `<mutation detected='true' status='${status}'><sourceFile>${src}</sourceFile><mutatedClass>${cls}</mutatedClass><lineNumber>1</lineNumber></mutation>`;
const sj = JSON.stringify({ files: { 'src/utils/u.ts': { mutants: [{ id: '1', status: 'Killed' }] } } });

function run(layout, expected = ['backend-a', 'backend-b', 'frontend-u'], opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agg-'));
  for (const [id, sh] of Object.entries(layout)) {
    const d = path.join(dir, `mutation-shard-${id}`);
    fs.mkdirSync(d);
    const stack = id.startsWith('frontend') ? 'frontend' : 'backend';
    const files = sh.files ?? [{ 'backend-a': `${P}A.kt`, 'backend-b': `${P}B.kt`, 'frontend-u': `${F}u.ts` }[id]];
    fs.writeFileSync(path.join(d, 'shard.json'), JSON.stringify({ id, stack, status: sh.status ?? 'success', minutes: 3, files }));
    if (sh.report !== null) fs.writeFileSync(path.join(d, stack === 'frontend' ? 'mutation.json' : 'mutations.xml'), sh.report ?? (stack === 'frontend' ? sj : `<mutations>${pit(`com.chessprobe.service.${id === 'backend-a' ? 'A' : 'B'}`, id === 'backend-a' ? 'A.kt' : 'B.kt')}</mutations>`));
  }
  return aggregate({ inDir: dir, expected, manifest, prod, ...opts });
}

test('a run with every expected shard present and successful merges both stacks and is accepted', () => {
  const r = run({ 'backend-a': {}, 'backend-b': {}, 'frontend-u': {} });
  assert.deepEqual(r.summary.problems, []);
  assert.equal((r.pitestXml.match(/<mutation /g) || []).length, 2);
  assert.deepEqual(Object.keys(r.stryker.files), ['src/utils/u.ts']);
  assert.deepEqual(r.summary.shards.map((s) => s.mutants), [1, 1, 1]);
});

test('a missing shard makes the run incomplete and names the files it never reached', () => {
  const r = run({ 'backend-a': {}, 'frontend-u': {} });
  assert.match(r.summary.problems[0], /shard backend-b is missing/);
  assert.deepEqual(r.summary.notReached, [`${P}B.kt`]);
  assert.equal(isComplete({ problems: r.summary.problems, partial: false, stacks: ['stryker', 'pitest'] }), false);
});

test('a failed or timed-out shard cannot become a baseline, and its report is not merged', () => {
  const r = run({ 'backend-a': {}, 'backend-b': { status: 'failure' }, 'frontend-u': { status: 'cancelled' } });
  assert.match(r.summary.problems.join('\n'), /shard backend-b ended as failure/);
  assert.match(r.summary.problems.join('\n'), /shard frontend-u ended as cancelled/);
  assert.equal((r.pitestXml.match(/<mutation /g) || []).length, 1);
  assert.deepEqual(r.summary.notReached, [`${P}B.kt`, `${F}u.ts`]);
  assert.equal(isComplete({ problems: r.summary.problems, partial: false, stacks: ['stryker', 'pitest'] }), false);
});

test('a shard that reports success without a report, with no mutants, or with the wrong files is a problem', () => {
  assert.match(run({ 'backend-a': {}, 'backend-b': { report: null }, 'frontend-u': {} }).summary.problems.join('\n'), /uploaded no mutations\.xml/);
  assert.match(run({ 'backend-a': {}, 'backend-b': { report: '<mutations></mutations>' }, 'frontend-u': {} }).summary.problems.join('\n'), /produced no mutants/);
  // A shard that mutates a file the manifest assigns to another shard.
  assert.match(run({ 'backend-a': { report: `<mutations>${pit('com.chessprobe.service.B', 'B.kt')}</mutations>` }, 'backend-b': { report: '<mutations>' + pit('com.chessprobe.service.A', 'A.kt') + '</mutations>' }, 'frontend-u': {} }).summary.problems.join('\n'), /mutated .*B\.kt, which the manifest assigns to another shard/);
});

test('overlapping shards and unexpected shards are rejected', () => {
  const dup = run({ 'backend-a': {}, 'backend-b': { report: `<mutations>${pit('com.chessprobe.service.A', 'A.kt')}</mutations>` }, 'frontend-u': {} });
  assert.match(dup.summary.problems.join('\n'), /class com\.chessprobe\.service\.A was mutated by shards backend-a and backend-b/);
  assert.match(run({ 'backend-a': {}, 'backend-b': {}, 'frontend-u': {} }, ['backend-a', 'backend-b']).summary.problems.join('\n'), /unexpected shard frontend-u/);
});

test('inlined stdlib mutants are dropped from the merged report and counted', () => {
  const inlined = pit('com.chessprobe.service.A$1', 'Comparisons.kt', 'SURVIVED');
  const r = run({ 'backend-a': { report: `<mutations>${pit('com.chessprobe.service.A', 'A.kt')}${inlined}</mutations>` }, 'backend-b': {}, 'frontend-u': {} });
  assert.equal(r.summary.inlinedDropped, 1);
  assert.equal((r.pitestXml.match(/<mutation /g) || []).length, 2);
});

test('only a full, problem-free run of both stacks is a baseline candidate', () => {
  assert.equal(isComplete({ problems: [], partial: false, stacks: ['stryker', 'pitest'] }), true);
  assert.equal(isComplete({ problems: [], partial: true, stacks: ['stryker', 'pitest'] }), false);
  assert.equal(isComplete({ problems: [], partial: false, stacks: ['pitest'] }), false);
  assert.equal(isComplete({ problems: ['x'], partial: false, stacks: ['stryker', 'pitest'] }), false);
});

test('dispatch filters make the run partial and select only what was asked for', () => {
  const shards = { backend: [{ id: 'backend-a' }, { id: 'backend-b' }], frontend: [{ id: 'frontend-u' }] };
  assert.deepEqual(planMatrix(shards, {}), { backend: ['backend-a', 'backend-b'], frontend: ['frontend-u'], expected: ['backend-a', 'backend-b', 'frontend-u'], partial: false });
  assert.deepEqual(planMatrix(shards, { shardIds: 'backend-b' }), { backend: ['backend-b'], frontend: [], expected: ['backend-b'], partial: true });
  assert.deepEqual(planMatrix(shards, { customMutate: 'src/x.ts' }), { backend: [], frontend: ['custom-frontend'], expected: ['custom-frontend'], partial: true });
  assert.deepEqual(planMatrix(shards, { customClasses: 'a.B', customTests: 'a.BTest' }).backend, ['custom-backend']);
  assert.throws(() => planMatrix(shards, { customClasses: 'a.B' }), /together/);
  assert.throws(() => planMatrix(shards, { shardIds: 'nope' }), /Unknown shard/);
});

test('PIT class patterns do not match sibling classes, and tests are chosen by tier and package', () => {
  assert.deepEqual(pitClassPatterns('A.kt', 'package com.x\n\nclass Foo\nprivate class Bar\nfun top() {}\n'), ['com.x.Foo', 'com.x.Foo$*', 'com.x.Bar', 'com.x.Bar$*', 'com.x.AKt', 'com.x.AKt$*']);
  assert.equal(testTier('@SpringBootTest class T'), 'integration');
  assert.equal(testTier('@WebMvcTest(X::class) class T'), 'slice');
  assert.equal(testTier('class T'), 'unit');
  const tests = [{ fqn: 'com.x.a.ATest', tier: 'unit' }, { fqn: 'com.x.a.sub.BTest', tier: 'unit' }, { fqn: 'com.x.b.CTest', tier: 'unit' }, { fqn: 'com.x.a.DTest', tier: 'integration' }];
  assert.deepEqual(selectTests(tests, { id: 's', tiers: ['unit'], includeTests: ['com.x.a.*'] }), ['com.x.a.ATest']);
  assert.deepEqual(selectTests(tests, { id: 's', tiers: ['unit'], includeTests: ['com.x.a.**'] }), ['com.x.a.ATest', 'com.x.a.sub.BTest']);
  assert.throws(() => selectTests(tests, { id: 's', tiers: ['unit'] }), /no includeTests/);
});

test('provisional floors are reported but not enforced; zero mutants and explicit floors still fail', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-'));
  const w = (n, c) => { fs.writeFileSync(path.join(dir, n), c); return path.join(dir, n); };
  const xml = (k, sv) => `<mutations>${pit('a.B', 'B.kt', 'KILLED').repeat(k)}${pit('a.B', 'B.kt', 'SURVIVED').repeat(sv)}</mutations>`;
  const js = w('s.json', sj);
  const cfg = w('t.json', JSON.stringify({ status: 'PROVISIONAL_BOOTSTRAP', calibrated: false, stryker: { provisionalFloor: 60 }, pitest: { provisionalFloor: 65 } }));
  const run = (pitXml, ...extra) => spawnSync('node', [path.join(path.dirname(new URL(import.meta.url).pathname), 'eval-mutation-score.mjs'),
    `--stryker=${js}`, `--pitest=${w('p.xml', pitXml)}`, `--config=${cfg}`, `--ledger=${w('l.json', '[]')}`, '--allow-provisional', ...extra], { encoding: 'utf8' });
  assert.equal(run(xml(1, 9)).status, 0); // 10 % is below the provisional floor, which is not enforced
  assert.match(run(xml(1, 9)).stderr, /BELOW PROVISIONAL FLOOR \(not enforced\)/);
  assert.equal(run(xml(1, 9), '--pitest-min=65', '--stryker-min=1').status, 1);
  assert.equal(run('<mutations></mutations>').status, 1); // no mutants: no score, not 100 %
});

test('tiers come from each class, and a test no shard selects must be listed with a reason', async () => {
  const { classSegments, unaccountedTests } = await import('./mutation-plan.mjs');
  const text = 'package a\n\nimport x.SpringBootTest\n\nclass UnitTest {\n  @Test fun a() {}\n}\n\n@SpringBootTest\n@TestPropertySource(\n  properties = ["a=b"],\n)\nclass SpringyTest {\n  @Test fun b() {}\n}\n';
  const seg = classSegments(text);
  assert.equal(testTier(seg.get('UnitTest')), 'unit');
  assert.equal(testTier(seg.get('SpringyTest')), 'integration'); // the annotation is above a multi-line one
  const tests = [{ fqn: 'com.x.a.ATest', tier: 'unit' }, { fqn: 'com.x.z.ZTest', tier: 'unit' }, { fqn: 'com.x.i.ITest', tier: 'integration' }];
  const shards = { backend: [{ id: 's', tiers: ['unit'], includeTests: ['com.x.a.*'] }] };
  assert.deepEqual(unaccountedTests(tests, shards), ['com.x.z.ZTest']);
  assert.deepEqual(unaccountedTests(tests, { ...shards, unselectedTests: [{ glob: 'com.x.z.**', reason: 'flaky' }] }), []);
  assert.deepEqual(unaccountedTests(tests, { ...shards, unselectedTests: [{ glob: 'com.x.z.**', reason: ' ' }] }), ['com.x.z.ZTest']);
});
