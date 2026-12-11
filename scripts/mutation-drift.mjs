#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLedgerIndex, parseStrykerJson, parsePitestXml } from './eval-mutation-score.mjs';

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
  const detected = row.killed + row.timedOut;
  const evaluated = detected + row.survived + row.noCoverage;
  return {
    ...row,
    sourceLines: lines,
    fileLines: Object.fromEntries(row.files.map((f) => [f, prod.get(f)])),
    notFound: row.files.filter((f) => !prod.has(f)),
    totalFiles: own.length,
    totalLines: own.reduce((n, [, l]) => n + l, 0),
    // Ignored and non-viable mutants are not scored. Every timeout counts as detected; the threshold gate (eval-mutation-score.mjs)
    // accepts only proven ones, so with an unproven timeout the gate can fail while this score looks fine.
    score: evaluated ? Math.round((detected / evaluated) * 10000) / 100 : null,
    formula: `(${row.killed} + ${row.timedOut}) / (${row.killed} + ${row.timedOut} + ${row.survived} + ${row.noCoverage})`,
  };
}

export function strykerScope(jsonString, prod) {
  const data = JSON.parse(jsonString);
  const c = parseStrykerJson(jsonString);
  const files = Object.keys(data.files || {}).sort().map((f) => `${STRYKER_ROOT}${f}`);
  return scopeRow({
    stack: 'stryker', label: 'frontend', engine: 'StrykerJS', version: data.framework?.version ?? 'unknown', root: STRYKER_ROOT, files,
    excluded: data.config?.mutator?.excludedMutations ?? [],
    generated: Object.values(data.files || {}).reduce((n, f) => n + (f.mutants?.length ?? 0), 0),
    ignored: c.ignored, killed: c.killed, timedOut: c.timeout, survived: c.survived, noCoverage: c.noCoverage,
  }, prod);
}

// buildGradle supplies what mutations.xml omits: the PIT version and the enabled mutators.
export function pitestScope(xmlString, buildGradle, prod) {
  const c = parsePitestXml(xmlString);
  const files = new Set();
  for (const [, body] of xmlString.matchAll(/<mutation\s[^>]*>([\s\S]*?)<\/mutation>/g)) {
    const cls = /<mutatedClass>([^<]+)</.exec(body)?.[1].trim();
    const src = /<sourceFile>([^<]+)</.exec(body)?.[1].trim();
    const file = cls && src && `${PITEST_ROOT}${cls.split('.').slice(0, -1).join('/')}/${src}`;
    // Inlined stdlib lambdas report a synthetic source file (Comparisons.kt) that is not repository code.
    const own = cls && `${cls.split('.').pop().split('$')[0].replace(/Kt$/, '')}.kt` === src;
    if (file && (own || prod.has(file))) files.add(file);
  }
  const mutators = /mutators\.set\(\s*setOf\(([\s\S]*?)\)/.exec(buildGradle)?.[1].match(/"([A-Z_]+)"/g)?.map((m) => m.slice(1, -1));
  return scopeRow({
    stack: 'pitest', label: 'backend', engine: 'PIT', version: /pitestVersion\.set\("([^"]+)"\)/.exec(buildGradle)?.[1] ?? 'unknown',
    root: PITEST_ROOT, files: [...files].sort(), excluded: null, activeMutators: mutators ?? null,
    generated: (xmlString.match(/<mutation\s/g) || []).length,
    ignored: null, killed: c.killed, timedOut: c.timeout, survived: c.survived, noCoverage: c.noCoverage,
  }, prod);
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
  const warnings = scopes.filter((s) => s.notFound.length).map((s) =>
    `- **${s.label}: not found in production source, so their lines are not counted: ${s.notFound.map((f) => `\`${f.replace(s.root, '')}\``).join(', ')}**`);
  return [
    '## Mutation scope and score', '',
    'These figures cover only the production scope stated in each row, not the repository. Source lines are physical lines of production code (tests excluded).', '',
    '| Stack | Engine | Production scope | Source files in scope | Source lines in scope | Generated | Ignored | Killed | Timed out | Survived | No coverage | Score |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, '',
    'Ignored and non-viable mutants are not scored. Excluded mutators:', '', ...excluded, '', ...(warnings.length ? [...warnings, ''] : []),
  ];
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
  const comparable = previous ? current.stacks.filter((st) => previous.stacks.includes(st)) : [];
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
  // A different file list changes the denominator, so the score is not comparable with the baseline's.
  const files = (r, st) => JSON.stringify(r?.scopes?.find((x) => x.stack === st)?.files);
  const scopeChanged = comparable.filter((st) => previous.scopes && files(previous, st) !== files(current, st));

  return {
    hasBaseline: Boolean(previous),
    scopes: current.scopes ?? [],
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
    if (drift.scopeChanged?.length) lines.push(`**Scope changed since the baseline for: ${drift.scopeChanged.join(', ')}. Scores are not comparable.**`, '');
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
  --ledger=<verified-equivalents.json> --baseline=<previous survivors.json> --out-dir=<dir> [--repo-root=<dir>]
Missing report or baseline files are tolerated. Writes survivors.json, drift.json and drift.md to --out-dir.`);
    return;
  }
  const read = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
  const current = { stacks: [], survivors: [], scopes: [] };
  // Default to the repository this script lives in, so the cwd cannot silently empty the production scope.
  const repoRoot = opts['repo-root'] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const prod = productionFiles(repoRoot);
  if (!prod.size) throw new Error(`No production source found under ${repoRoot}; pass --repo-root=<checkout>.`);
  const stryker = read(opts.stryker);
  if (stryker) current.stacks.push('stryker'), current.survivors.push(...strykerSurvivors(stryker)), current.scopes.push(strykerScope(stryker, prod));
  const pitest = read(opts.pitest);
  if (pitest) {
    const gradle = read(path.join(repoRoot, 'backend/build.gradle.kts')) ?? '';
    current.stacks.push('pitest'), current.survivors.push(...pitestSurvivors(pitest)), current.scopes.push(pitestScope(pitest, gradle, prod));
  }
  const baseline = read(opts.baseline);
  const ledger = JSON.parse(read(opts.ledger) ?? '[]');

  const drift = computeDrift(current, baseline ? JSON.parse(baseline) : null, ledger);
  const outDir = opts['out-dir'] || '.';
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'survivors.json'), `${JSON.stringify(current, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'drift.json'), `${JSON.stringify(drift, null, 2)}\n`);
  const md = renderMarkdown(drift);
  fs.writeFileSync(path.join(outDir, 'drift.md'), md);
  console.log(md);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main();
}
