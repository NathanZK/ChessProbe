#!/usr/bin/env node
// Turns config/mutation-scope.json and config/mutation-shards.json into the commands and matrix of the weekly run:
// which production classes PIT mutates and which tests it runs for a shard, and which files Stryker mutates.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { globToRegExp, productionFiles } from './mutation-drift.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KOTLIN_MAIN = 'backend/src/main/kotlin/';
const KOTLIN_TEST = 'backend/src/test/kotlin/';

// Top-level declarations of a Kotlin file become PIT class patterns. `pkg.Name*` would also match `pkg.NameOther`,
// so a class is targeted as `pkg.Name` plus `pkg.Name$*`; top-level functions and properties live in `pkg.FileKt`.
export function kotlinClasses(file, text) {
  const pkg = /^package\s+([\w.]+)/m.exec(text)?.[1];
  if (!pkg) throw new Error(`No package declaration in ${file}`);
  const names = new Set();
  for (const m of text.matchAll(/^(?:(?:public|internal|private|data|sealed|abstract|open|enum|annotation|value|inline|fun)\s+)*(?:class|object|interface)\s+(\w+)/gm)) names.add(m[1]);
  if (/^(?:(?:private|internal|public|inline|suspend|tailrec|operator)\s+)*(?:fun|val|var|const val)\s/m.test(text)) {
    names.add(`${path.basename(file, '.kt')}Kt`);
  }
  return { pkg, names: [...names] };
}

export function pitClassPatterns(file, text) {
  const { pkg, names } = kotlinClasses(file, text);
  return names.flatMap((n) => [`${pkg}.${n}`, `${pkg}.${n}$*`]);
}

// unit: no Spring; slice: @WebMvcTest, no database; integration: boots the application context or a Postgres container.
export function testTier(text) {
  if (/@SpringBootTest|@DataJpaTest|@JdbcTest|AbstractIntegrationTest|@Testcontainers|SpringExtension/.test(text)) return 'integration';
  if (/@WebMvcTest|@AutoConfigureMockMvc/.test(text)) return 'slice';
  return 'unit';
}

// Splits a Kotlin file into one text segment per top-level class: from the closing brace of the previous top-level declaration
// (ktlint keeps it at column 0) to the closing brace of its own, so multi-line annotations above the class are included.
export function classSegments(text) {
  const decl = /^(?:(?:public|internal|private|data|sealed|abstract|open|enum|annotation|value|inline)\s+)*(?:class|object|interface)\s+(\w+)/gm;
  const found = [...text.matchAll(decl)].map((m) => ({ name: m[1], at: m.index }));
  const out = new Map();
  found.forEach((d, i) => {
    const prevClose = text.lastIndexOf('\n}\n', d.at);
    const start = prevClose >= 0 && prevClose + 3 <= d.at ? prevClose + 3 : 0;
    const nextClose = text.indexOf('\n}\n', d.at);
    const end = nextClose >= 0 ? nextClose + 3 : text.length;
    out.set(d.name, text.slice(start, end).replace(/^(?:import|package)\s.*$/gm, ''));
  });
  return out;
}

// A test inherits the tier of its base classes: a test that extends AbstractIntegrationTest through two helpers still starts Postgres.
export function backendTests(repoRoot = REPO) {
  const dir = path.join(repoRoot, KOTLIN_TEST);
  const classes = new Map();
  for (const rel of fs.readdirSync(dir, { recursive: true })) {
    const p = String(rel).split(path.sep).join('/');
    if (!p.endsWith('.kt')) continue;
    const text = fs.readFileSync(path.join(dir, p), 'utf8');
    const { pkg, names } = kotlinClasses(p, text);
    // A file can hold a unit class and a Spring class, so the tier comes from each class's own annotations and body.
    const segments = classSegments(text);
    for (const n of names) {
      const own = segments.get(n) ?? '';
      const supers = [...(/^[^{]*?\)?\s*:\s*([^{]+)/.exec(own.slice(own.search(new RegExp(`class\\s+${n}\\b`)) + n.length + 6)) ?.[1] ?? '').matchAll(/([A-Z]\w*)\s*[(,{<]?/g)].map((m) => m[1]).filter((x) => x !== n);
      // Only the class's own body counts, so a helper class in a test file is not mistaken for a test.
      const holds = /@(?:Test|ParameterizedTest|Property|TestFactory|RepeatedTest)\b/.test(own);
      const isAbstract = new RegExp(`abstract\\s+class\\s+${n}\\b`).test(own);
      classes.set(n, { fqn: `${pkg}.${n}`, file: `${KOTLIN_TEST}${p}`, tier: testTier(own), supers, holdsOwn: holds, isAbstract: isAbstract || n.endsWith('Kt') });
    }
  }
  const rank = { unit: 0, slice: 1, integration: 2 };
  const tierOf = (n, seen = new Set()) => {
    const c = classes.get(n);
    if (!c || seen.has(n)) return 'unit';
    seen.add(n);
    return c.supers.map((x) => tierOf(x, seen)).reduce((t, x) => (rank[x] > rank[t] ? x : t), c.tier);
  };
  const holdsTests = (n, seen = new Set()) => {
    const c = classes.get(n);
    if (!c || seen.has(n)) return false;
    seen.add(n);
    return c.holdsOwn || c.supers.some((x) => holdsTests(x, seen));
  };
  return [...classes.entries()].filter(([n, c]) => !c.isAbstract && holdsTests(n)).map(([n, c]) => ({ fqn: c.fqn, file: c.file, tier: tierOf(n) }));
}

/**
 * shard: { tiers: ['unit', 'slice'], includeTests: ['com.chessprobe.service.*'] }
 * Returns exact test class names. PIT runs every test that covers a mutant until one fails, so a survivor costs the sum of all
 * covering tests: a shard therefore runs the tests of its own subsystem, not the end-to-end ones that touch everything.
 */
export function selectTests(tests, shard, unselected = []) {
  if (!shard.includeTests?.length) throw new Error(`Shard ${shard.id} declares no includeTests`);
  const included = shard.includeTests.map((g) => globToRegExp(g.replace(/\./g, '/')));
  const skipped = unselected.map((u) => globToRegExp(u.glob.replace(/\./g, '/')));
  return tests.filter((t) => shard.tiers.includes(t.tier) && !skipped.some((re) => re.test(t.fqn.replace(/\./g, '/'))) && included.some((re) => re.test(t.fqn.replace(/\./g, '/')))).map((t) => t.fqn).sort();
}

/**
 * Every unit and slice test must be selected by a shard or listed in `unselectedTests` with a reason, so a test that
 * would exercise production code cannot be left out silently. Returns the test classes that are neither.
 */
export function unaccountedTests(tests, shards) {
  const selected = new Set(shards.backend.flatMap((s) => selectTests(tests, s, shards.unselectedTests)));
  const skipped = (shards.unselectedTests ?? []).map((u) => ({ re: globToRegExp(u.glob.replace(/\./g, '/')), ok: Boolean(String(u.reason ?? '').trim()) }));
  return tests.filter((t) => t.tier !== 'integration' && !selected.has(t.fqn) && !skipped.some((u) => u.ok && u.re.test(t.fqn.replace(/\./g, '/')))).map((t) => t.fqn);
}

export function shardFiles(manifest, prod, shardId) {
  const rules = manifest.rules.map((r) => ({ ...r, re: globToRegExp(r.glob) }));
  return [...prod.keys()].sort().filter((f) => rules.find((r) => r.re.test(f))?.shard === shardId);
}

export function backendShardArgs(manifest, shards, shardId, repoRoot = REPO) {
  const shard = shards.backend.find((s) => s.id === shardId);
  if (!shard) throw new Error(`Unknown backend shard ${shardId}`);
  const prod = productionFiles(repoRoot);
  const files = shardFiles(manifest, prod, shardId);
  if (!files.length) throw new Error(`Backend shard ${shardId} has no measured files in config/mutation-scope.json`);
  const classes = files.flatMap((f) => pitClassPatterns(f, fs.readFileSync(path.join(repoRoot, f), 'utf8')));
  const tests = selectTests(backendTests(repoRoot), shard, shards.unselectedTests);
  if (!tests.length) throw new Error(`Backend shard ${shardId} selects no tests`);
  return { files, classes, tests };
}

export function frontendShardFiles(manifest, shards, shardId, repoRoot = REPO) {
  if (!shards.frontend.some((s) => s.id === shardId)) throw new Error(`Unknown frontend shard ${shardId}`);
  const files = shardFiles(manifest, productionFiles(repoRoot), shardId);
  if (!files.length) throw new Error(`Frontend shard ${shardId} has no measured files in config/mutation-scope.json`);
  return files.map((f) => f.replace(/^frontend\//, ''));
}

/**
 * The shards one run executes. A scheduled run is the full set. Any dispatch input narrows it, and a narrowed run is
 * `partial`: it states what it left out and can never become a baseline.
 */
export function planMatrix(shards, { shardIds = '', customClasses = '', customTests = '', customMutate = '' } = {}) {
  const all = { backend: shards.backend.map((s) => s.id), frontend: shards.frontend.map((s) => s.id) };
  const asked = String(shardIds).split(',').map((x) => x.trim()).filter(Boolean);
  const unknown = asked.filter((id) => ![...all.backend, ...all.frontend].includes(id));
  if (unknown.length) throw new Error(`Unknown shard ids: ${unknown.join(', ')}`);
  if (Boolean(customClasses) !== Boolean(customTests)) throw new Error('backend_target_classes and backend_target_tests must be given together');
  const custom = Boolean(customClasses || customMutate);
  let backend = all.backend;
  let frontend = all.frontend;
  if (asked.length) { backend = backend.filter((id) => asked.includes(id)); frontend = frontend.filter((id) => asked.includes(id)); }
  if (custom) {
    // Custom targets replace the configured shards of their stack; the other stack runs only when shard ids ask for it.
    backend = customClasses ? ['custom-backend'] : (asked.length ? backend : []);
    frontend = customMutate ? ['custom-frontend'] : (asked.length ? frontend : []);
  }
  return { backend, frontend, expected: [...backend, ...frontend], partial: custom || asked.length > 0 };
}

export function shardMeta(manifest, shards, { id, status, minutes }, repoRoot = REPO) {
  const stack = id.includes('frontend') ? 'frontend' : 'backend';
  const files = id.startsWith('custom-') ? [] : shardFiles(manifest, productionFiles(repoRoot), id);
  return { id, stack, status, minutes, files };
}

function main() {
  const [cmd, stack, id] = process.argv.slice(2);
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'config/mutation-scope.json'), 'utf8'));
  const shards = JSON.parse(fs.readFileSync(path.join(REPO, 'config/mutation-shards.json'), 'utf8'));
  if (cmd === 'gradle-args' && stack === 'backend') {
    const s = backendShardArgs(manifest, shards, id);
    console.log([`-Ppitest.targetClasses=${s.classes.join(',')}`, `-Ppitest.targetTests=${s.tests.join(',')}`].join('\n'));
  } else if (cmd === 'files' && stack === 'frontend') {
    console.log(frontendShardFiles(manifest, shards, id).join(','));
  } else if (cmd === 'tier' && stack === 'frontend') {
    console.log(shards.frontend.find((s) => s.id === id)?.tier ?? 'logic');
  } else if (cmd === 'check-tests') {
    const missing = unaccountedTests(backendTests(), shards);
    if (missing.length) { console.error(`Tests selected by no shard and not listed in unselectedTests: ${missing.join(', ')}`); process.exit(1); }
    console.log('every unit and slice test is selected by a shard or listed with a reason');
  } else if (cmd === 'matrix') {
    const e = process.env;
    const m = planMatrix(shards, { shardIds: e.SHARDS, customClasses: e.CUSTOM_CLASSES, customTests: e.CUSTOM_TESTS, customMutate: e.CUSTOM_MUTATE });
    const out = { backend: JSON.stringify(m.backend), frontend: JSON.stringify(m.frontend), expected: m.expected.join(','), partial: String(m.partial) };
    for (const [k, v] of Object.entries(out)) console.log(`${k}=${v}`);
  } else if (cmd === 'shard-meta') {
    const [, shardId, status, minutes] = process.argv.slice(2);
    console.log(JSON.stringify(shardMeta(manifest, shards, { id: shardId, status, minutes: Number(minutes) })));
  } else {
    console.error('Usage: mutation-plan.mjs gradle-args backend <shard> | files frontend <shard> | tier frontend <shard> | check-tests | matrix | shard-meta <id> <status> <minutes>');
    process.exit(2);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
