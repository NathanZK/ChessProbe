// Run with: node --test scripts/mutation-drift.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { strykerSurvivors, pitestSurvivors, computeDrift, renderMarkdown, strykerScope, pitestScope, checkScope, runProblems, filterPitestToProduction, fileStats } from './mutation-drift.mjs';
import { applyRunPolicy } from './eval-mutation-score.mjs';

const stryker = (mutants) => JSON.stringify({ files: { 'src/utils/urlUtils.ts': { mutants } } });
const sm = (id, status, line, replacement) => ({
  id, status, mutatorName: 'EqualityOperator', replacement, location: { start: { line, column: 3 } },
});
const pit = (status, line) => `<mutation detected='false' status='${status}'><sourceFile>Policy.kt</sourceFile>
<mutatedClass>com.chessprobe.service.Policy</mutatedClass><mutatedMethod>score</mutatedMethod>
<lineNumber>${line}</lineNumber><mutator>org.pitest.mutationtest.engine.gregor.mutators.MathMutator</mutator>
<description>Replaced multiplication</description></mutation>`;

const ledger = [{
  type: 'EQUIVALENT', file: 'frontend/src/utils/urlUtils.ts', line: 42, mutator: 'EqualityOperator', semanticProof: 'proof',
}];

test('extracts only survivors from both report formats', () => {
  assert.equal(strykerSurvivors(stryker([sm('1', 'Killed', 1, 'a'), sm('2', 'Survived', 2, 'b')])).length, 1);
  const p = pitestSurvivors(`<mutations>${pit('KILLED', 1)}${pit('SURVIVED', 7)}</mutations>`);
  assert.equal(p.length, 1);
  assert.equal(p[0].line, 7);
});

test('diffs against the baseline and the ledger', () => {
  const previous = {
    stacks: ['stryker', 'pitest'],
    survivors: [...strykerSurvivors(stryker([sm('9', 'Survived', 10, 'x')])), ...pitestSurvivors(pit('SURVIVED', 5))],
  };
  // Ids differ between runs on purpose: keys must not depend on Stryker's per-run ids.
  const current = {
    stacks: ['stryker', 'pitest'],
    survivors: [
      ...strykerSurvivors(stryker([sm('1', 'Survived', 10, 'x'), sm('2', 'Survived', 20, 'y'), sm('3', 'Survived', 42, '!=')])),
      ...pitestSurvivors(pit('KILLED', 5)),
    ],
  };
  const drift = computeDrift(current, previous, ledger);
  assert.deepEqual(drift.newSurvivors.map((s) => s.line), [20]); // line 42 is a verified equivalent, line 10 is old
  assert.deepEqual(drift.newlyKilled.map((s) => s.line), [5]);
  assert.equal(drift.ledgerStatus[0].status, 'still surviving');
  assert.equal(drift.unauditedSurvivors, 2);
  assert.match(renderMarkdown(drift), /Newly introduced survivors .*\(1\)/);
});

test('first run without baseline reports no drift', () => {
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 3, 'z')])) };
  const drift = computeDrift(current, null, ledger);
  assert.equal(drift.hasBaseline, false);
  assert.equal(drift.newSurvivors.length, 0);
  assert.equal(drift.ledgerStatus[0].status, 'not observed');
  assert.match(renderMarkdown(drift), /No previous baseline/);
});

test('a stack missing from the current run is not reported as newly killed', () => {
  const previous = { stacks: ['pitest'], survivors: pitestSurvivors(pit('SURVIVED', 5)) };
  const drift = computeDrift({ stacks: ['stryker'], survivors: [] }, previous, []);
  assert.equal(drift.newlyKilled.length, 0);
});

test('no-coverage mutants count as unkilled, so untested new code is flagged', () => {
  const s = strykerSurvivors(stryker([sm('1', 'NoCoverage', 4, 'a')]));
  const p = pitestSurvivors(`<mutations>${pit('NO_COVERAGE', 8)}${pit('TIMED_OUT', 9)}</mutations>`);
  assert.deepEqual([...s, ...p].map((m) => m.status), ['NoCoverage', 'NO_COVERAGE']);
  const drift = computeDrift({ stacks: ['stryker', 'pitest'], survivors: [...s, ...p] }, { stacks: ['stryker', 'pitest'], survivors: [] }, []);
  assert.equal(drift.newSurvivors.length, 2);
});

test('a line shift alone is not drift, but a duplicated mutation is', () => {
  const previous = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 10, 'x')])) };
  const shifted = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('7', 'Survived', 25, 'x')])) };
  let drift = computeDrift(shifted, previous, []);
  assert.equal(drift.newSurvivors.length + drift.newlyKilled.length, 0);
  const doubled = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('7', 'Survived', 25, 'x'), sm('8', 'Survived', 40, 'x')])) };
  drift = computeDrift(doubled, previous, []);
  assert.equal(drift.newSurvivors.length, 1);
});

test('a ledger entry with a replacement only hides that exact mutation', () => {
  const entry = { ...ledger[0], replacement: '!=' };
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 42, '!='), sm('2', 'Survived', 42, '<')])) };
  const drift = computeDrift(current, { stacks: ['stryker'], survivors: [] }, [entry]);
  assert.deepEqual(drift.newSurvivors.map((s) => s.detail), ['<']);
});

test('markdown cells escape backslashes and pipes and stay on one line', () => {
  const current = { stacks: ['stryker'], survivors: strykerSurvivors(stryker([sm('1', 'Survived', 3, 'a\\|b\nc')])) };
  const md = renderMarkdown(computeDrift(current, { stacks: ['stryker'], survivors: [] }, []));
  assert.ok(md.includes('| a\\\\\\|b c |'));
});

test('scope table states scope, denominators, counts, score formula and exclusions per stack', () => {
  const prod = new Map([
    ['frontend/src/utils/urlUtils.ts', 100], ['frontend/src/utils/other.ts', 300],
    ['backend/src/main/kotlin/com/chessprobe/service/Policy.kt', 40], ['backend/src/main/kotlin/com/chessprobe/Other.kt', 160],
  ]);
  const strykerJson = JSON.stringify({
    framework: { version: '10.1.1' }, config: { mutator: { excludedMutations: ['Regex'] } },
    files: { 'src/utils/urlUtils.ts': { mutants: [
      { id: '1', status: 'Killed' }, { id: '2', status: 'Timeout' }, { id: '3', status: 'Survived' },
      { id: '4', status: 'NoCoverage' }, { id: '5', status: 'Ignored', statusReason: 'Ignored because of excluded mutation' },
    ] } },
  });
  const xml = `<mutations>${pit('KILLED', 1)}${pit('SURVIVED', 2)}`
    + `<mutation status='KILLED'><sourceFile>Comparisons.kt</sourceFile><mutatedClass>com.chessprobe.service.Policy$1</mutatedClass></mutation></mutations>`;
  const gradle = 'pitestVersion.set("1.15.8")\nmutators.set(setOf("MATH", "RETURNS",),)';
  const f = strykerScope(strykerJson, prod);
  const b = pitestScope(xml, gradle, prod);
  assert.deepEqual([f.generated, f.ignored, f.killed, f.timedOut, f.survived, f.noCoverage], [5, 1, 1, 1, 1, 1]);
  assert.equal(f.score, 25); // the unproven timeout is not detected: 1 / (1 + 0 + 1 + 1 + 1); the ignored mutant is not scored
  assert.deepEqual([f.sourceLines, f.totalFiles, f.totalLines], [100, 2, 400]);
  assert.deepEqual([b.version, b.files, b.generated, b.score], ['1.15.8', ['backend/src/main/kotlin/com/chessprobe/service/Policy.kt'], 3, 66.67]);
  assert.deepEqual([b.sourceLines, b.totalFiles, b.totalLines], [40, 2, 200]);
  const md = renderMarkdown(computeDrift({ stacks: ['stryker', 'pitest'], survivors: [], scopes: [f, b] }, null, []));
  assert.match(md, /\| frontend \| StrykerJS 10\.1\.1 \| `src\/utils\/urlUtils\.ts` \| 1 of 2 \| 100 of 400 \| 5 \| 1 \| 1 \| 1 \| 1 \| 1 \| 25\.00 % = \(1 \+ 0\) \/ \(1 \+ 0 \+ 1 \+ 1 \+ 1\) \|/);
  assert.match(md, /backend \| PIT 1\.15\.8 .* \| — \|/);
  assert.match(md, /not the repository/);
  assert.match(md, /- frontend: Regex \(1 mutants ignored\)/);
  assert.match(md, /MATH, RETURNS/);
});

test('survivors are listed by file and line, with the change per stack and scope changes flagged', () => {
  const sc = (files) => [{ stack: 'stryker', files }];
  const cur = { stacks: ['stryker'], scopes: sc(['a.ts', 'b.ts']), survivors: strykerSurvivors(stryker([sm('1', 'Survived', 9, 'x'), sm('2', 'Survived', 3, 'y')])) };
  const prev = { stacks: ['stryker'], scopes: sc(['a.ts']), survivors: strykerSurvivors(stryker([sm('1', 'Survived', 9, 'x')])) };
  const drift = computeDrift(cur, prev, []);
  assert.deepEqual(drift.scopeChanged, ['stryker']);
  // A changed file list means the survivors of the new file are not regressions: nothing is diffed.
  assert.deepEqual(drift.perStack, [{ stack: 'stryker', current: 2, baseline: null, added: 0, killed: 0 }, { stack: 'pitest', current: null, baseline: null, added: 0, killed: 0 }]);
  assert.deepEqual(drift.newSurvivors, []);
  const md = renderMarkdown({ ...drift, scopes: [] });
  assert.match(md, /\| stryker \| `src\/utils\/urlUtils\.ts` \| 2 \| 3, 9 \|/);
  assert.match(md, /\| stryker \| 2 \| none \| — \| — \|/);
  assert.match(md, /Scope changed since the baseline/);
});

test('PIT survivors are listed under their resolved file; inlined lines are labelled; missing stacks and files are visible', () => {
  const prod = new Map([['backend/src/main/kotlin/com/chessprobe/service/Policy.kt', 90]]);
  const mut = (cls, src, line) => `<mutation status='SURVIVED'><sourceFile>${src}</sourceFile><mutatedClass>${cls}</mutatedClass><mutatedMethod>m</mutatedMethod>`
    + `<lineNumber>${line}</lineNumber><mutator>x.MathMutator</mutator><description>d${line}</description></mutation>`;
  const xml = `<mutations>${mut('com.chessprobe.service.Policy', 'Policy.kt', 68)}${mut('com.chessprobe.service.Policy', 'Policy.kt', 99)}`
    + `${mut('com.chessprobe.service.Policy$o$$inlined$thenBy$1', 'Comparisons.kt', 145)}${mut('com.chessprobe.service.Gone', 'Gone.kt', 3)}</mutations>`;
  const scope = pitestScope(xml, '', prod);
  // A mutated class without a repository file (Gone.kt) is not production code and is not listed.
  assert.deepEqual(scope.files, ['backend/src/main/kotlin/com/chessprobe/service/Policy.kt']);
  const current = { stacks: ['pitest'], scopes: [scope], survivors: pitestSurvivors(xml) };
  const md = renderMarkdown(computeDrift(current, { stacks: ['pitest'], survivors: [] }, []));
  assert.match(md, /\| pitest \| `com\/chessprobe\/service\/Policy\.kt` \| 2 \| 68, 99 \(inlined\) \|/);
  assert.match(md, /\| pitest \| `com\/chessprobe\/service\/Comparisons\.kt` \(inlined code, not in scope\) \| 1 \| 145 \|/);
  assert.match(md, /\| frontend \| no report this run \|/);
  assert.match(md, /\| stryker \| no report this run \|/);
});

test('a baseline written before scopes existed raises no scope-change flag', () => {
  const cur = { stacks: ['stryker'], scopes: [{ stack: 'stryker', files: ['a.ts'] }], survivors: [] };
  assert.deepEqual(computeDrift(cur, { stacks: ['stryker'], survivors: [] }, []).scopeChanged, []);
});

const manifest = { rules: [
  { glob: 'backend/src/main/kotlin/a/Policy.kt', status: 'measured', shard: 's1', subsystem: 'core', reason: 'logic' },
  { glob: 'backend/src/main/kotlin/a/Kinds.kt', status: 'measured', shard: 's1', subsystem: 'core', expectNoMutants: true, reason: 'enum' },
  { glob: 'backend/src/main/kotlin/a/repo/**', status: 'excluded', reason: 'SQL' },
  { glob: 'backend/src/main/kotlin/**', status: 'deferred', reason: 'later' },
] };
const prodFiles = new Map([
  ['backend/src/main/kotlin/a/Policy.kt', 10], ['backend/src/main/kotlin/a/Kinds.kt', 5],
  ['backend/src/main/kotlin/a/repo/R.kt', 20], ['backend/src/main/kotlin/a/Other.kt', 30],
]);
const st = (o) => ({ generated: 0, ignored: 0, killed: 0, timedOut: 0, timedOutProven: 0, survived: 0, noCoverage: 0, runErrors: 0, ...o });
const policyStats = (o) => new Map([['backend/src/main/kotlin/a/Policy.kt', st(o)]]);

test('the scope manifest classifies every production file and breaks the measured ones down by subsystem', () => {
  const r = checkScope(manifest, prodFiles, policyStats({ generated: 4, killed: 3, survived: 1 }));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.summary, [{ status: 'measured', files: 2, lines: 15 }, { status: 'excluded', files: 1, lines: 20 }, { status: 'deferred', files: 1, lines: 30 }]);
  assert.equal(r.filesWithoutMutants, 1);
  assert.deepEqual([r.subsystems[0].subsystem, r.subsystems[0].files, r.subsystems[0].killed, r.subsystems[0].score], ['core', 2, 3, 75]);
});

test('files no test reaches are declared expectUnreached, listed in the report, and flagged once tests reach them', () => {
  const m = { rules: [{ glob: 'backend/src/main/kotlin/a/Policy.kt', status: 'measured', shard: 's1', expectUnreached: true, reason: 'integration tests only' }, { glob: 'backend/src/main/kotlin/**', status: 'deferred', reason: 'x' }] };
  const none = checkScope(m, prodFiles, policyStats({ generated: 3, noCoverage: 3 }));
  assert.deepEqual(none.problems, []);
  assert.deepEqual([none.unreachedFiles, none.unreachedMutants], [1, 3]);
  assert.match(checkScope(m, prodFiles, policyStats({ generated: 3, killed: 1, noCoverage: 2 })).problems.join('\n'), /expectUnreached are now reached/);
});

test('the scope manifest fails on unclassified files, silent measured files, unreached files, stray mutants, bad rules', () => {
  const noCatchAll = { rules: manifest.rules.slice(0, 3) };
  assert.match(checkScope(noCatchAll, prodFiles, policyStats({ generated: 1, killed: 1 })).problems.join('\n'), /1 production files match no scope manifest rule: .*Other\.kt/);
  assert.match(checkScope(manifest, prodFiles, new Map()).problems.join('\n'), /no judged mutants.*Policy\.kt/);
  assert.match(checkScope(manifest, prodFiles, policyStats({ generated: 3, noCoverage: 3 })).problems.join('\n'), /no test reaches.*Policy\.kt/);
  assert.match(checkScope(manifest, prodFiles, new Map([...policyStats({ generated: 1, killed: 1 }), ['backend/src/main/kotlin/a/Kinds.kt', st({ generated: 1, killed: 1 })]])).problems.join('\n'), /expectNoMutants now have mutants.*Kinds\.kt/);
  assert.match(checkScope(manifest, prodFiles, new Map([...policyStats({ generated: 1, killed: 1 }), ['backend/src/main/kotlin/a/Other.kt', st({ generated: 1, killed: 1 })]])).problems.join('\n'), /mutated although the manifest does not mark them measured.*Other\.kt/);
  assert.match(checkScope({ rules: [{ glob: 'x', status: 'excluded', reason: ' ' }] }, new Map(), new Map()).problems.join('\n'), /has no reason/);
  assert.match(checkScope({ rules: [{ glob: 'x', status: 'measured', reason: 'r' }] }, new Map([['x', 1]]), new Map()).problems.join('\n'), /names no shard/);
  assert.match(checkScope({ rules: [{ glob: 'nothing/**', status: 'measured', shard: 's', reason: 'r' }] }, prodFiles, new Map()).problems.join('\n'), /matches no production file/);
});

test('mutants in code Kotlin inlined from outside the repository are removed from every count, not just relabelled', () => {
  const prod = new Map([['backend/src/main/kotlin/com/chessprobe/service/Policy.kt', 40]]);
  const own = pit('KILLED', 1);
  const inlined = `<mutation detected='false' status='SURVIVED'><sourceFile>Comparisons.kt</sourceFile><mutatedClass>com.chessprobe.service.Policy$1</mutatedClass></mutation>`;
  // Inline stdlib functions keep the class's own source file but report lines past its end.
  const pastEof = pit('SURVIVED', 99);
  const { xml, dropped } = filterPitestToProduction(`<mutations>${own}\n${inlined}\n${pastEof}\n</mutations>`, prod);
  assert.equal(dropped, 2);
  assert.equal(pitestScope(xml, '', prod).generated, 1);
  assert.equal(pitestScope(xml, '', prod).survived, 0);
  assert.deepEqual([...fileStats('pitest', xml).keys()], ['backend/src/main/kotlin/com/chessprobe/service/Policy.kt']);
});

test('a partial run skips the per-file checks of the manifest', () => {
  assert.deepEqual(checkScope(manifest, prodFiles, new Map(), { partial: true }).problems, []);
});

test('an absent, empty or error-ridden stack makes the run untrustworthy', () => {
  const ok = { killed: 90, survived: 10, noCoverage: 0, timeout: 0, runErrors: 0, unresolvedTimeouts: 0 };
  assert.deepEqual(applyRunPolicy(ok).problems, []);
  assert.match(applyRunPolicy({ ...ok, killed: 0, survived: 0 }).problems[0], /no mutants were evaluated/);
  assert.match(applyRunPolicy({ ...ok, runErrors: 5 }).problems[0], /runner error/);
  const slow = applyRunPolicy({ ...ok, timeout: 10, unresolvedTimeouts: 10 });
  assert.match(slow.problems[0], /timed out without proof/);
  assert.equal(slow.data.survived, 20); // unproven timeouts are scored as not detected
  assert.equal(applyRunPolicy({ ...ok, timeout: 2, unresolvedTimeouts: 2 }).problems.length, 0);
  assert.deepEqual(runProblems([]).sort(), ['backend: no mutation report was produced', 'frontend: no mutation report was produced']);
});

test('runner errors and unknown statuses are counted, not dropped', () => {
  const s = strykerScope(stryker([sm('1', 'Killed', 1, 'a'), sm('2', 'RuntimeError', 2, 'b')]), new Map());
  assert.equal(s.runErrors, 1);
  assert.equal(pitestScope(`<mutations>${pit('KILLED', 1)}${pit('MEMORY_ERROR', 2)}${pit('RUN_ERROR', 3)}</mutations>`, '', new Map()).runErrors, 2);
});
