#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedgerIndex, parseStrykerJson, parsePitestXml, applyRunPolicy } from './eval-mutation-score.mjs';

/**
 * Surviving-mutant drift tracking (#822).
 * Extracts surviving mutants from Stryker JSON / PIT XML, diffs them against the
 * previous run's survivor list and the verified-equivalents ledger, and renders
 * a markdown + JSON delta report.
 */

// Unkilled = survived or never covered by a test; untested new code shows up as NoCoverage, not Survived.
const STRYKER_UNKILLED = new Set(['Survived', 'NoCoverage']);
const PITEST_UNKILLED = new Set(['SURVIVED', 'NO_COVERAGE']);

// Keys omit Stryker's per-run ids and line/column numbers, so an unrelated edit that shifts lines
// does not show up as "new" + "killed". Line is kept for display only.
export function strykerSurvivors(jsonString) {
  const survivors = [];
  for (const [file, fileObj] of Object.entries(JSON.parse(jsonString).files || {})) {
    for (const m of fileObj.mutants || []) {
      if (!STRYKER_UNKILLED.has(m.status)) continue;
      const line = m.location?.start?.line;
      survivors.push({
        stack: 'stryker',
        key: `stryker|${file}|${m.mutatorName}|${m.replacement ?? ''}`,
        status: m.status,
        file,
        line,
        mutator: m.mutatorName,
        detail: m.replacement ?? '',
      });
    }
  }
  return survivors;
}

export function pitestSurvivors(xmlString) {
  const survivors = [];
  const tag = (body, name) => (new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? '').trim();
  for (const [, attrs, body] of xmlString.matchAll(/<mutation\s+([^>]*?)>([\s\S]*?)<\/mutation>/g)) {
    const status = /status=['"]([^'"]+)['"]/.exec(attrs)?.[1];
    if (!PITEST_UNKILLED.has(status)) continue;
    const s = {
      stack: 'pitest',
      status,
      file: tag(body, 'sourceFile'),
      mutatedClass: tag(body, 'mutatedClass'),
      method: tag(body, 'mutatedMethod'),
      line: Number(tag(body, 'lineNumber')),
      mutator: tag(body, 'mutator'),
      detail: tag(body, 'description'),
    };
    s.key = `pitest|${s.mutatedClass}|${s.method}|${s.mutator}|${s.detail}`;
    survivors.push(s);
  }
  return survivors;
}

// Scope report (#987): what each engine measured, so a stack score is never read as a repository figure.
const STRYKER_ROOT = 'frontend/';
const PITEST_ROOT = 'backend/src/main/kotlin/';

// Production source (repo-relative path -> physical line count); tests and .d.ts files are not production.
export function productionFiles(repoRoot) {
  const prod = new Map();
  const add = (root, ok) => {
    const dir = path.join(repoRoot, root);
    if (!fs.existsSync(dir)) return;
    for (const rel of fs.readdirSync(dir, { recursive: true })) {
      const p = rel.split(path.sep).join('/');
      if (!ok(p) || !fs.statSync(path.join(dir, rel)).isFile()) continue;
      prod.set(`${root}${p}`, (fs.readFileSync(path.join(dir, rel), 'utf8').match(/\n/g) || []).length);
    }
  };
  add(PITEST_ROOT, (p) => p.endsWith('.kt'));
  add(`${STRYKER_ROOT}src/`, (p) => /\.tsx?$/.test(p) && !/(__tests__|\.test\.|\.spec\.|\.d\.ts$)/.test(p));
  return prod;
}

function scopeRow(row, prod) {
  const own = [...prod].filter(([f]) => f.startsWith(row.root === STRYKER_ROOT ? `${STRYKER_ROOT}src/` : row.root));
  const lines = row.files.reduce((n, f) => n + (prod.get(f) ?? 0), 0);
  // Same formula as the threshold gate: only proven timeouts count as detected, the others sit in the denominator.
  const unproven = row.timedOut - row.timedOutProven;
  const detected = row.killed + row.timedOutProven;
  const evaluated = detected + row.survived + row.noCoverage + unproven;
  return {
    ...row,
    sourceLines: lines,
    fileLines: Object.fromEntries(row.files.map((f) => [f, prod.get(f)])),
    totalFiles: own.length,
    totalLines: own.reduce((n, [, l]) => n + l, 0),
    score: evaluated ? Math.round((detected / evaluated) * 10000) / 100 : null,
    formula: `(${row.killed} + ${row.timedOutProven}) / (${row.killed} + ${row.timedOutProven} + ${row.survived} + ${row.noCoverage} + ${unproven})`,
  };
}

export function strykerScope(jsonString, prod, ledger = []) {
  const data = JSON.parse(jsonString);
  const c = parseStrykerJson(jsonString, ledger);
  const files = Object.keys(data.files || {}).sort().map((f) => `${STRYKER_ROOT}${f}`);
  return scopeRow({
    stack: 'stryker', label: 'frontend', engine: 'StrykerJS', version: data.framework?.version ?? 'unknown', root: STRYKER_ROOT, files,
    excluded: data.config?.mutator?.excludedMutations ?? [],
    generated: Object.values(data.files || {}).reduce((n, f) => n + (f.mutants?.length ?? 0), 0),
    ignored: c.ignored, killed: c.killed, timedOut: c.timeout, timedOutProven: c.timedOutProven, survived: c.survived, noCoverage: c.noCoverage,
    runErrors: c.runErrors, unresolvedTimeouts: c.unresolvedTimeouts,
  }, prod);
}

// buildGradle supplies what mutations.xml omits: the PIT version and the enabled mutators.
export function pitestScope(xmlString, buildGradle, prod, ledger = []) {
  const c = parsePitestXml(xmlString, ledger);
  const files = new Set();
  for (const [, body] of xmlString.matchAll(/<mutation\s[^>]*>([\s\S]*?)<\/mutation>/g)) {
    const cls = /<mutatedClass>([^<]+)</.exec(body)?.[1].trim();
    const src = /<sourceFile>([^<]+)</.exec(body)?.[1].trim();
    const file = cls && src && `${PITEST_ROOT}${cls.split('.').slice(0, -1).join('/')}/${src}`;
    if (file && prod.has(file)) files.add(file);
  }
  const mutators = /mutators\.set\(\s*setOf\(([\s\S]*?)\)/.exec(buildGradle)?.[1].match(/"([A-Z_]+)"/g)?.map((m) => m.slice(1, -1));
  return scopeRow({
    stack: 'pitest', label: 'backend', engine: 'PIT', version: /pitestVersion\.set\("([^"]+)"\)/.exec(buildGradle)?.[1] ?? 'unknown',
    root: PITEST_ROOT, files: [...files].sort(), excluded: null, activeMutators: mutators ?? null,
    generated: (xmlString.match(/<mutation\s/g) || []).length,
    ignored: null, killed: c.killed, timedOut: c.timeout, timedOutProven: c.timedOutProven, survived: c.survived, noCoverage: c.noCoverage,
    runErrors: c.runErrors, unresolvedTimeouts: c.unresolvedTimeouts,
  }, prod);
}

// Scope manifest (config/mutation-scope.json): every production file is measured, excluded with a reason, or deferred
// (not yet measured, said so in the report). A file that matches no rule fails the run, so no file is silently left out.
export function globToRegExp(glob) {
  const re = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`);
}

const RULE_STATUSES = ['measured', 'excluded', 'deferred'];

// PIT also mutates code that Kotlin inlines into a production class: stdlib `Comparisons.kt`, or `require`/`check`/`let`-style
// inline functions, which keep the class's own source file but get line numbers past the end of it. Neither says anything about
// ChessProbe's tests, so such mutants are dropped from every count, not just relabelled.
export function filterPitestToProduction(xml, prod) {
  let dropped = 0;
  const kept = xml.replace(/<mutation\s[^>]*>[\s\S]*?<\/mutation>\s*/g, (block) => {
    const cls = /<mutatedClass>([^<]+)</.exec(block)?.[1].trim();
    const src = /<sourceFile>([^<]+)</.exec(block)?.[1].trim();
    const line = Number(/<lineNumber>(\d+)</.exec(block)?.[1]);
    const file = cls && src && `${PITEST_ROOT}${cls.split('.').slice(0, -1).join('/')}/${src}`;
    // prod counts newlines, so a last line without a trailing newline is line count + 1.
    if (file && prod.has(file) && !(line > prod.get(file) + 1)) return block;
    dropped++;
    return '';
  });
  return { xml: kept, dropped };
}

// Per-file counts, from the same parsers (and the same timeout proof) as the totals. PIT paths are made repo-relative.
export function fileStats(stack, text, ledger = []) {
  const stats = new Map();
  const root = stack === 'stryker' ? STRYKER_ROOT : PITEST_ROOT;
  const collect = ({ file, status, proven }) => {
    const key = `${root}${file}`;
    const st = stats.get(key) ?? { generated: 0, ignored: 0, killed: 0, timedOut: 0, timedOutProven: 0, survived: 0, noCoverage: 0, runErrors: 0 };
    st.generated++;
    if (status === 'Killed' || status === 'KILLED') st.killed++;
    else if (status === 'Survived' || status === 'SURVIVED') st.survived++;
    else if (status === 'NoCoverage' || status === 'NO_COVERAGE') st.noCoverage++;
    else if (status === 'Timeout' || status === 'TIMED_OUT') { st.timedOut++; if (proven) st.timedOutProven++; }
    else if (status === 'Ignored') st.ignored++;
    else if (status === 'CompileError' || status === 'NON_VIABLE') st.ignored++;
    else st.runErrors++;
    stats.set(key, st);
  };
  (stack === 'stryker' ? parseStrykerJson : parsePitestXml)(text, ledger, collect);
  return stats;
}

const judged = (st) => st.killed + st.survived + st.noCoverage + st.timedOut + st.runErrors;
const scoreOf = (t) => {
  const unproven = t.timedOut - t.timedOutProven;
  const denominator = t.killed + t.timedOutProven + t.survived + t.noCoverage + unproven;
  return denominator ? Math.round(((t.killed + t.timedOutProven) / denominator) * 10000) / 100 : null;
};
const ZERO = () => ({ generated: 0, ignored: 0, killed: 0, timedOut: 0, timedOutProven: 0, survived: 0, noCoverage: 0, runErrors: 0 });
const add = (t, st) => { for (const k of Object.keys(ZERO())) t[k] += st[k] ?? 0; return t; };

/**
 * manifest rules (first match wins) classify every production file as measured, excluded or deferred. For measured files the
 * report must show that mutations were really generated and reached by tests: stats maps repo-relative file -> counts.
 * A measured rule with `expectNoMutants` documents a file without mutable code (data class, enum, interface) and is checked
 * the other way round, so it cannot start holding logic unnoticed.
 */
// A problem names its first few files and the count; the full list stays in drift.json (`notReached`, the report tables).
const few = (list) => `${list.length} files, e.g. ${list.slice(0, 4).join(', ')}${list.length > 4 ? ', ...' : ''}`;

export function checkScope(manifest, prod, stats, { partial = false } = {}) {
  const problems = [];
  const rules = (manifest.rules ?? []).map((r) => {
    if (!RULE_STATUSES.includes(r.status)) problems.push(`scope manifest rule \`${r.glob}\` has status \`${r.status}\`; expected one of ${RULE_STATUSES.join(', ')}`);
    if (!String(r.reason ?? '').trim()) problems.push(`scope manifest rule \`${r.glob}\` has no reason`);
    if (r.status === 'measured' && !r.shard) problems.push(`measured rule \`${r.glob}\` names no shard`);
    return { ...r, re: globToRegExp(r.glob), files: [] };
  });
  const unclassified = [];
  const ruleOf = new Map();
  for (const file of [...prod.keys()].sort()) {
    const rule = rules.find((r) => r.re.test(file));
    if (rule) { rule.files.push(file); ruleOf.set(file, rule); } else unclassified.push(file);
  }
  if (unclassified.length) problems.push(`${unclassified.length} production files match no scope manifest rule: ${unclassified.slice(0, 5).join(', ')}${unclassified.length > 5 ? ', ...' : ''}`);
  for (const r of rules.filter((x) => x.status === 'measured' && !x.files.length)) problems.push(`measured rule \`${r.glob}\` matches no production file`);

  const measured = [...ruleOf].filter(([, r]) => r.status === 'measured').map(([f]) => f);
  const noMutants = [];
  const unreached = [];
  const unexpected = [];
  const reachedNow = [];
  if (!partial) {
    for (const f of measured) {
      const st = stats.get(f) ?? ZERO();
      const rule = ruleOf.get(f);
      if (judged(st) === 0) {
        if (!rule.expectNoMutants) noMutants.push(`${f} (${st.generated} generated, ${st.ignored} ignored)`);
      } else if (rule.expectNoMutants) unexpected.push(f);
      else if (st.killed + st.survived + st.timedOut === 0) { if (!rule.expectUnreached) unreached.push(f); }
      else if (rule.expectUnreached) reachedNow.push(f);
    }
    if (noMutants.length) problems.push(`measured files with no judged mutants (mark them expectNoMutants if they hold no logic): ${few(noMutants)}`);
    if (unexpected.length) problems.push(`files declared expectNoMutants now have mutants: ${few(unexpected)}`);
    if (unreached.length) problems.push(`measured files whose mutants no test reaches (all no coverage; list them as expectUnreached): ${few(unreached)}`);
    if (reachedNow.length) problems.push(`files declared expectUnreached are now reached by tests (remove the flag): ${few(reachedNow)}`);
    const stray = [...stats.keys()].filter((f) => prod.has(f) && ruleOf.get(f)?.status !== 'measured');
    if (stray.length) problems.push(`files mutated although the manifest does not mark them measured: ${few(stray)}`);
  }

  const lines = (files) => files.reduce((t, f) => t + (prod.get(f) ?? 0), 0);
  const summary = ['measured', 'excluded', 'deferred'].map((status) => {
    const files = rules.filter((r) => r.status === status).flatMap((r) => r.files);
    return { status, files: files.length, lines: lines(files) };
  });
  const bySub = new Map();
  for (const f of measured) {
    const sub = ruleOf.get(f).subsystem ?? ruleOf.get(f).shard;
    const row = bySub.get(sub) ?? { subsystem: sub, shard: ruleOf.get(f).shard, files: 0, lines: 0, ...ZERO() };
    row.files++; row.lines += prod.get(f) ?? 0; add(row, stats.get(f) ?? ZERO());
    bySub.set(sub, row);
  }
  const subsystems = [...bySub.values()].map((r) => ({ ...r, score: scoreOf(r) })).sort((a, b) => a.subsystem.localeCompare(b.subsystem));
  const mutated = (st) => st.generated > 0;
  const unreachedFiles = measured.filter((f) => ruleOf.get(f).expectUnreached);
  const unreachedMutants = unreachedFiles.reduce((t, f) => t + (stats.get(f)?.noCoverage ?? 0), 0);
  return {
    problems,
    summary,
    subsystems,
    measuredFiles: measured.length,
    filesWithoutMutants: measured.filter((f) => ruleOf.get(f).expectNoMutants).length,
    unreachedFiles: unreachedFiles.length,
    unreachedMutants,
    unreachedList: unreachedFiles,
    rules: rules.filter((r) => r.files.length).map((r) => ({ glob: r.glob, status: r.status, reason: r.reason, files: r.files.length, lines: lines(r.files), shard: r.shard })),
  };
}

// A baseline needs a full, trustworthy run of both stacks; a partial or failed one never qualifies.
export const isComplete = ({ problems, partial, stacks }) => problems.length === 0 && !partial && stacks.length === 2;

// Run-level checks: a stack that is absent, empty or mostly runner errors must not read as a pass.
export function runProblems(scopes) {
  const problems = [];
  for (const [st, label] of Object.entries(STACKS)) {
    const sc = scopes.find((x) => x.stack === st);
    if (!sc) { problems.push(`${label}: no mutation report was produced`); continue; }
    problems.push(...applyRunPolicy({
      killed: sc.killed, survived: sc.survived, noCoverage: sc.noCoverage, timeout: sc.timedOut, runErrors: sc.runErrors ?? 0,
      unresolvedTimeouts: sc.unresolvedTimeouts ?? 0,
    }).problems.map((p) => `${label}: ${p}`));
  }
  return problems;
}

const n = (v) => (v === null ? '—' : v.toLocaleString('en-US'));

const STACKS = { stryker: 'frontend', pitest: 'backend' };

function renderScope(scopes) {
  const row = (s) => `| ${s.label} | ${s.engine} ${s.version} | ${s.files.map((f) => `\`${f.replace(s.root, '')}\``).join('<br>') || 'none'} ` +
    `| ${n(s.files.length)} of ${n(s.totalFiles)} | ${n(s.sourceLines)} of ${n(s.totalLines)} | ${n(s.generated)} | ${n(s.ignored)} | ${n(s.killed)} ` +
    `| ${n(s.timedOut)} | ${n(s.survived)} | ${n(s.noCoverage)} | ${s.score === null ? 'n/a' : `${s.score.toFixed(2)} %`} = ${s.formula} |`;
  // A stack without a report still gets a row, so "not measured" cannot be mistaken for "left out".
  const rows = Object.keys(STACKS).map((st) => {
    const sc = scopes.find((x) => x.stack === st);
    return sc ? row(sc) : `| ${STACKS[st]} | no report this run | — | — | — | — | — | — | — | — | — | — |`;
  });
  const excluded = scopes.map((s) => (s.excluded
    ? `- ${s.label}: ${s.excluded.length ? s.excluded.join(', ') : 'none'} (${s.ignored} mutants ignored)`
    : `- ${s.label}: every PIT mutator except ${s.activeMutators ? `these enabled ones: ${s.activeMutators.join(', ')}` : 'those configured in build.gradle.kts'}`));
  return [
    '## Mutation scope and score', '',
    'These figures cover only the production scope stated in each row, not the repository. Source lines are physical lines of production code (tests excluded).', '',
    '| Stack | Engine | Production scope | Source files in scope | Source lines in scope | Generated | Ignored | Killed | Timed out | Survived | No coverage | Score |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '',
    'Ignored and non-viable mutants are not scored. Excluded mutators:', '', ...excluded, '',
  ];
}

function renderManifest(m) {
  if (!m) return [];
  const row = (x) => `| ${x.status} | ${n(x.files)} | ${n(x.lines)} |`;
  // 300 rules do not fit a summary: one row per status and reason.
  const groups = new Map();
  for (const r of m.rules) {
    const g = groups.get(`${r.status}|${r.reason}`) ?? { status: r.status, reason: r.reason, files: 0, lines: 0 };
    g.files += r.files; g.lines += r.lines; groups.set(`${r.status}|${r.reason}`, g);
  }
  const sub = (x) => `| ${x.subsystem} | ${x.shard} | ${n(x.files)} | ${n(x.lines)} | ${n(x.generated)} | ${n(x.ignored)} | ${n(x.killed)} | ${n(x.timedOut)} | ${n(x.survived)} | ${n(x.noCoverage)} | ${n(x.runErrors)} | ${x.score === null ? 'n/a' : `${x.score.toFixed(2)} %`} |`;
  return ['## Scope manifest', '',
    'Every production file is measured, excluded with a reason, or deferred. Deferred files are **not measured yet**; SQL and JPQL strings are never measured by PIT.', '',
    '| Status | Files | Lines |', '|---|---|---|', ...m.summary.map(row), '',
    `Measured files declared to hold no mutable code (data classes, enums, interfaces): ${n(m.filesWithoutMutants ?? 0)} of ${n(m.measuredFiles ?? 0)}.`, '',
    `**Measured but not reached by any test of their shard: ${n(m.unreachedFiles ?? 0)} files, ${n(m.unreachedMutants ?? 0)} mutants, all counted as no coverage.** Their behaviour is exercised only by integration tests, which no shard runs, or by no test at all.`, '',
    ...(m.unreachedList?.length ? [`<details><summary>Unreached files</summary>\n\n${m.unreachedList.map((f) => `- \`${f.replace(/^backend\/src\/main\/kotlin\/com\/chessprobe\//, '')}\``).join('\n')}\n\n</details>`, ''] : []),
    '| Status | Reason | Files | Lines |', '|---|---|---|---|',
    ...[...groups.values()].sort((a, b) => a.status.localeCompare(b.status) || b.files - a.files).map((g) => `| ${g.status} | ${g.reason} | ${n(g.files)} | ${n(g.lines)} |`), '',
    ...(m.subsystems?.length ? ['### Measured subsystems', '',
      '| Subsystem | Shard | Files | Lines | Generated | Ignored | Killed | Timed out | Survived | No coverage | Runner errors | Score |',
      '|---|---|---|---|---|---|---|---|---|---|---|---|', ...m.subsystems.map(sub), ''] : [])];
}

function renderShards(sh) {
  if (!sh) return [];
  const lines = [];
  if (sh.shards?.length) {
    lines.push('### Shards', '', '| Shard | Stack | Result | Files | Mutants | Minutes |', '|---|---|---|---|---|---|',
      ...sh.shards.map((x) => `| ${x.id} | ${x.stack} | ${x.status} | ${n(x.files?.length ?? 0)} | ${n(x.mutants ?? 0)} | ${x.minutes ?? '—'} |`), '');
  }
  if (sh.notReached?.length) lines.push(`**Files not reached because their shard failed or is missing (${sh.notReached.length}):** ${sh.notReached.slice(0, 20).map((f) => `\`${f}\``).join(', ')}${sh.notReached.length > 20 ? ', ...' : ''}`, '');
  if (sh.inlinedDropped) lines.push(`${sh.inlinedDropped} mutants in code Kotlin inlined from outside the repository (for example stdlib \`Comparisons.kt\`) were removed from every count.`, '');
  return lines;
}

function renderProblems(problems, partial) {
  if (!problems) return [];
  return ['## Run completeness', '', ...(partial ? ['**Partial run: dispatch filters were used, so the scope below was not fully measured. It never becomes a baseline.**', ''] : []), ...(problems.length
    ? ['**This run is not a trustworthy measurement:**', '', ...problems.map((p) => `- ${p}`)]
    : ['All stacks reported, and the scope manifest covers every production file.']), ''];
}

// PIT's lineNumber refers to the file named by sourceFile, not the mutated class: inlined Kotlin code (Comparisons.kt, or lines past
// the end of the class's own file) is labelled so a reader does not look for a line that is not there.
function renderSurvivorsByFile(survivors, scopes = []) {
  const lineCount = (file) => scopes.flatMap((sc) => Object.entries(sc.fileLines ?? {})).find(([f]) => f === file)?.[1];
  const byFile = new Map();
  for (const s of survivors) {
    const file = s.stack === 'pitest' ? `${PITEST_ROOT}${s.mutatedClass.split('.').slice(0, -1).join('/')}/${s.file}` : `${STRYKER_ROOT}${s.file}`;
    const known = lineCount(file);
    byFile.set(`${s.stack}|${file}`, [...(byFile.get(`${s.stack}|${file}`) ?? []), known !== undefined && s.line > known ? `${s.line} (inlined)` : s.line]);
  }
  const rows = [...byFile].sort(([a], [b]) => a.localeCompare(b)).map(([k, lines]) => {
    const [stack, file] = k.split('|');
    const unique = [...new Set(lines)].sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    return `| ${stack} | \`${file.replace(PITEST_ROOT, '').replace(STRYKER_ROOT, '')}\`${stack === 'pitest' && lineCount(file) === undefined ? ' (inlined code, not in scope)' : ''} | ${lines.length} | ${unique.join(', ')} |`;
  });
  return ['### Unkilled mutants by file (survived or no coverage)', '', ...(rows.length
    ? ['| Stack | File | Count | Lines |', '|---|---|---|---|', ...rows] : ['None.']), ''];
}

function ledgerEntryMatches(entry, s) {
  const file = entry.file || entry.mutatedClass;
  const line = Number(entry.line || entry.lineNumber);
  if (!file || !line || line !== s.line) return false;
  if (entry.mutator && entry.mutator !== s.mutator && !s.mutator.endsWith(`.${entry.mutator}`)) return false;
  if (entry.replacement && entry.replacement !== s.detail) return false;
  // Ledger paths may be repo-relative ("frontend/src/...") while Stryker reports frontend-relative paths.
  return [s.file, `frontend/${s.file}`, s.mutatedClass].includes(file);
}

/**
 * current/previous: { stacks: string[], survivors: Survivor[] } ; previous may be null (no baseline).
 * Only stacks present in both runs are diffed, so a failed stack does not look like "everything killed".
 */
export function computeDrift(current, previous, ledger = []) {
  buildLedgerIndex(ledger); // reuse the evaluator's ledger validation
  const isEquivalent = (s) => ledger.some((e) => ledgerEntryMatches(e, s));
  const both = previous ? current.stacks.filter((st) => previous.stacks.includes(st)) : [];
  // A different file list changes the denominator, so the score is not comparable with the baseline's, and every survivor
  // of the new files would read as a regression. Such a stack is not diffed; this run replaces its baseline.
  const files = (r, st) => JSON.stringify(r?.scopes?.find((x) => x.stack === st)?.files);
  const scopeChanged = both.filter((st) => previous.scopes && files(previous, st) !== files(current, st));
  const comparable = both.filter((st) => !scopeChanged.includes(st));
  const inScope = (list) => list.filter((s) => comparable.includes(s.stack));
  // Multiset difference: the same mutation can survive in several places of one method/file.
  const minus = (a, b) => {
    const left = new Map();
    for (const s of b) left.set(s.key, (left.get(s.key) || 0) + 1);
    return a.filter((s) => (left.get(s.key) > 0 ? (left.set(s.key, left.get(s.key) - 1), false) : true));
  };
  const prev = inScope(previous?.survivors || []);
  const cur = inScope(current.survivors);

  const newSurvivors = previous ? minus(cur, prev).filter((s) => !isEquivalent(s)) : [];
  const newlyKilled = minus(prev, cur);
  const ledgerStatus = ledger.map((e) => ({
    entry: e.mutantId || `${e.file || e.mutatedClass}:${e.line || e.lineNumber}${e.mutator ? `:${e.mutator}` : ''}`,
    type: e.type,
    status: current.survivors.some((s) => ledgerEntryMatches(e, s)) ? 'still surviving' : 'not observed',
  }));

  const count = (list, st) => list.filter((s) => s.stack === st).length;
  const perStack = Object.keys(STACKS).map((st) => !current.stacks.includes(st) ? { stack: st, current: null, baseline: null, added: 0, killed: 0 } : ({
    stack: st,
    current: count(current.survivors, st),
    baseline: comparable.includes(st) ? count(prev, st) : null,
    added: count(newSurvivors, st),
    killed: count(newlyKilled, st),
  }));
  return {
    hasBaseline: Boolean(previous),
    scopes: current.scopes ?? [],
    manifest: current.manifest,
    problems: current.problems,
    partial: current.partial,
    complete: current.complete,
    shards: current.shards,
    perStack,
    scopeChanged,
    comparedStacks: comparable,
    survivors: current.survivors,
    totalSurvivors: current.survivors.length,
    unauditedSurvivors: current.survivors.filter((s) => !isEquivalent(s)).length,
    newSurvivors,
    newlyKilled,
    ledgerStatus,
  };
}

export function renderMarkdown(drift) {
  // Escape backslashes before pipes, and flatten multi-line replacements, so a cell can't break the table.
  const cell = (v) => String(v).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const row = (s) => `| ${s.stack} | \`${s.mutatedClass || s.file}\` | ${s.line} | ${s.status ?? ''} | ${s.mutator} | ${cell(s.detail)} |`;
  const table = (title, items) =>
    [`### ${title} (${items.length})`, '', ...(items.length
      ? ['| Stack | Location | Line | Status | Mutator | Detail |', '|---|---|---|---|---|---|', ...items.map(row)]
      : ['None.']), ''];
  const lines = [
    ...(drift.scopes?.length ? renderScope(drift.scopes) : []),
    ...renderManifest(drift.manifest),
    ...renderProblems(drift.problems, drift.partial),
    ...renderShards(drift.shards),
    '## Surviving mutant drift',
    '',
    `Unkilled mutants this run (survived or no coverage): ${drift.totalSurvivors} (${drift.unauditedSurvivors} not in the verified-equivalents ledger). ` +
      'Persistent tracking: [#550](https://github.com/NathanZK/ChessProbe/issues/550).',
    '',
  ];
  if (!drift.hasBaseline) {
    lines.push('No previous baseline found; this run becomes the baseline for the next one.', '');
  } else {
    lines.push(`Compared stacks: ${drift.comparedStacks.join(', ') || 'none'}`, '');
    if (drift.scopeChanged?.length) lines.push(`**Scope changed since the baseline for: ${drift.scopeChanged.join(', ')}. Scores are not comparable and survivors are not diffed; the next complete scheduled run replaces the baseline for them.**`, '');
    lines.push(...table('Newly introduced survivors (potential regression)', drift.newSurvivors));
    lines.push(...table('Newly killed mutants (hardening)', drift.newlyKilled));
  }
  lines.push('### Change since the baseline, per stack', '', '| Stack | Unkilled now | Baseline | New | Newly killed |', '|---|---|---|---|---|',
    ...(drift.perStack ?? []).map((p) => p.current === null ? `| ${p.stack} | no report this run | — | — | — |` : `| ${p.stack} | ${p.current} | ${p.baseline ?? 'none'} | ${p.baseline === null ? '—' : p.added} | ${p.baseline === null ? '—' : p.killed} |`), '');
  lines.push(...renderSurvivorsByFile(drift.survivors ?? [], drift.scopes));
  lines.push('### Verified-equivalents ledger status', '');
  lines.push(...(drift.ledgerStatus.length
    ? ['| Entry | Type | Status |', '|---|---|---|', ...drift.ledgerStatus.map((l) => `| \`${l.entry}\` | ${l.type} | ${l.status} |`)]
    : ['Ledger is empty.']));
  return `${lines.join('\n')}\n`;
}

function main() {
  const opts = Object.fromEntries(
    process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
      const [k, ...v] = a.slice(2).split('=');
      return [k, v.join('=')];
    })
  );
  if ('help' in opts) {
    console.log(`Usage: node scripts/mutation-drift.mjs --stryker=<mutation.json> --pitest=<mutations.xml>
  --ledger=<verified-equivalents.json> --baseline=<previous survivors.json> --out-dir=<dir> [--repo-root=<dir>] [--manifest=<mutation-scope.json>] [--partial]
Missing report or baseline files are tolerated in the output but make the run exit 1, as do an unclassified production file,
an empty stack and runner errors above the limit. Writes survivors.json, drift.json and drift.md to --out-dir.`);
    return;
  }
  const read = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const current = { stacks: [], survivors: [], scopes: [] };
  // Default to the repository this script lives in, so the cwd cannot silently empty the production scope.
  const repoRoot = opts['repo-root'] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const prod = productionFiles(repoRoot);
  if (!prod.size) throw new Error(`No production source found under ${repoRoot}; pass --repo-root=<checkout>.`);
  const ledger = JSON.parse(read(opts.ledger) ?? '[]');
  const stryker = read(opts.stryker);
  if (stryker) current.stacks.push('stryker'), current.survivors.push(...strykerSurvivors(stryker)), current.scopes.push(strykerScope(stryker, prod, ledger));
  let pitest = read(opts.pitest);
  let inlinedDropped = 0;
  if (pitest) ({ xml: pitest, dropped: inlinedDropped } = filterPitestToProduction(pitest, prod));
  if (pitest) {
    const gradle = read(path.join(repoRoot, 'backend/build.gradle.kts')) ?? '';
    current.stacks.push('pitest'), current.survivors.push(...pitestSurvivors(pitest)), current.scopes.push(pitestScope(pitest, gradle, prod, ledger));
  }
  const baseline = read(opts.baseline);
  const manifestText = read(opts.manifest ?? path.join(repoRoot, 'config/mutation-scope.json'));
  if (!manifestText) throw new Error('config/mutation-scope.json not found; pass --manifest=<file>.');
  const stats = new Map();
  if (stryker) for (const [f, st] of fileStats('stryker', stryker, ledger)) stats.set(f, st);
  if (pitest) for (const [f, st] of fileStats('pitest', pitest, ledger)) stats.set(f, st);
  const aggregate = JSON.parse(read(opts.aggregate) ?? 'null');
  const partial = 'partial' in opts || Boolean(aggregate?.partial);
  const manifest = checkScope(JSON.parse(manifestText), prod, stats, { partial });
  current.manifest = { summary: manifest.summary, rules: manifest.rules, subsystems: manifest.subsystems, measuredFiles: manifest.measuredFiles, filesWithoutMutants: manifest.filesWithoutMutants, unreachedFiles: manifest.unreachedFiles, unreachedMutants: manifest.unreachedMutants, unreachedList: manifest.unreachedList };
  // The aggregator decides whether every expected shard arrived and succeeded; its findings are part of the run's verdict.
  current.problems = [...runProblems(current.scopes), ...manifest.problems, ...(aggregate?.problems ?? [])];
  current.partial = partial;
  current.shards = aggregate ? { shards: aggregate.shards, notReached: aggregate.notReached, inlinedDropped: aggregate.inlinedDropped ?? inlinedDropped } : { inlinedDropped };
  current.complete = isComplete(current);

  const drift = computeDrift(current, baseline ? JSON.parse(baseline) : null, ledger);
  const outDir = opts['out-dir'] || '.';
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'survivors.json'), `${JSON.stringify(current, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'drift.json'), `${JSON.stringify(drift, null, 2)}\n`);
  const md = renderMarkdown(drift);
  fs.writeFileSync(path.join(outDir, 'drift.md'), md);
  console.log(md);
  // The report is written first so a failing run still explains itself; the exit code keeps it from reading as green.
  if (current.problems.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}
