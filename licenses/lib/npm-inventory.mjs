// What ships in the interface (the static export that the desktop application serves), checked against the reviewed
// licenses/policy.json. Package-level attribution of bundled JavaScript is not reliably possible from the shipped
// chunks (they are minified, carry no licence banners, and the bundler's source maps name some packages only by a relative
// path), so the checks are deterministic ones with stated limits:
//  1. every package in the *production* dependency closure of frontend/package-lock.json is either listed as shipped or
//     covered by a named exclusion rule with a reason, so a new production dependency (or a changed version of a listed
//     one) cannot appear unreviewed; development-only packages are not in the closure by construction;
//  2. the licence recorded in the lockfile must agree with the policy;
//  3. the export itself is scanned for licence banners, native binaries and media/font/image files, each of which must be
//     accounted for in the policy.
// What these checks cannot prove: that a *listed* package's code is really in the bundle, that an excluded package's code
// is not, or that a build tool's output (like the tailwindcss stylesheet) is detected (only through its banner).
// `listSourceMapPackages` supports re-deriving the exclusions from a build with source maps (see licenses/README.md).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readWoff2Names } from './woff2.mjs';

const nameOf = (key) => key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length);

/** The production dependency closure: dependencies, optional and peer dependencies, resolved as Node would. */
export function productionClosure(packages) {
  const resolve = (from, dep) => {
    let base = from;
    for (;;) {
      const candidate = `${base ? `${base}/` : ''}node_modules/${dep}`;
      if (packages[candidate]) return candidate;
      if (!base) return undefined;
      const i = base.lastIndexOf('/node_modules/');
      base = i < 0 ? '' : base.slice(0, i);
    }
  };
  const found = new Map();
  const queue = [''];
  while (queue.length > 0) {
    const key = queue.shift();
    const entry = packages[key];
    for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const dep of Object.keys(entry[kind] ?? {})) {
        const target = resolve(key, dep);
        if (!target || found.has(target)) continue;
        found.set(target, { name: nameOf(target), version: packages[target].version, license: packages[target].license, kind, via: key ? nameOf(key) : '(root)' });
        queue.push(target);
      }
    }
  }
  return found;
}

const matches = (rule, name) => (rule.endsWith('*') ? name.startsWith(rule.slice(0, -1)) : name === rule);

export function checkNpmInventory({ packages, policy }) {
  const problems = [];
  const closure = productionClosure(packages);
  const all = [...closure.entries()].map(([key, pkg]) => ({ key, ...pkg })).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  const names = new Set(all.map((p) => p.name));
  const rules = policy.npmExcluded ?? [];
  for (const rule of rules) {
    if (!rule.match || !rule.reason || !rule.evidence) problems.push(`npm exclusion ${JSON.stringify(rule.match)} needs a reason and its evidence`);
    if (![...names].some((n) => matches(rule.match, n))) problems.push(`npm exclusion ${rule.match} matches no production dependency any more: remove it`);
  }
  // Every installed copy is checked, not every name: a nested second version of a package is a different package.
  for (const pkg of all) {
    const listed = policy.npm[pkg.name];
    if (listed) {
      if (listed.version !== pkg.version) problems.push(`npm package ${pkg.name} ${pkg.version} (${pkg.key}) is in the production closure but the policy reviewed ${listed.version}: review its licence and update licenses/policy.json`);
      const want = listed.lockLicense ?? listed.spdx;
      if ((pkg.license ?? 'UNKNOWN') !== want) problems.push(`npm package ${pkg.name} (${pkg.key}): package-lock.json says ${pkg.license ?? 'no licence'} but the policy says ${want}: review it`);
      continue;
    }
    if (!rules.some((r) => matches(r.match, pkg.name))) {
      problems.push(`npm package ${pkg.name} ${pkg.version} (${pkg.key}; licence ${pkg.license ?? 'unknown'}, pulled in by ${pkg.via}) is a production dependency but is neither listed as shipped nor covered by an exclusion rule in licenses/policy.json: review whether it ships and add it`);
    }
  }
  for (const [name, entry] of Object.entries(policy.npm)) {
    if (!names.has(name) && !entry.buildTool) problems.push(`npm package ${name} is listed as shipped but is not a production dependency in package-lock.json: remove it or mark it as a build tool whose output ships`);
    if (entry.buildTool) {
      const lock = packages[`node_modules/${name}`];
      if (!lock) problems.push(`build tool ${name} is listed but not in package-lock.json`);
      else if (lock.version !== entry.version) problems.push(`build tool ${name} is ${lock.version} in package-lock.json but the policy reviewed ${entry.version}`);
    }
  }
  return problems;
}

/** Packages named by node_modules paths in the `sources` of every .map file under `dir` (best effort, see the header). */
export function listSourceMapPackages(dir) {
  const found = new Set();
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith('.map')) {
        for (const s of JSON.parse(readFileSync(p, 'utf8')).sources ?? []) {
          const m = [...s.matchAll(/node_modules\/((?:@[^/]+\/)?[^/]+)/g)];
          if (m.length > 0) found.add(m[m.length - 1][1]);
          const c = /next\/dist\/compiled\/([^/]+)/.exec(s);
          if (c) found.add(`next/dist/compiled/${c[1]}`);
        }
      }
    }
  };
  walk(dir);
  return [...found].sort();
}

const CODE = new Set(['.js', '.css', '.html', '.txt', '.json']);
const NATIVE = new Set(['.node', '.so', '.dll', '.dylib', '.wasm', '.exe']);
const ext = (f) => (f.lastIndexOf('.') < 0 ? '' : f.slice(f.lastIndexOf('.')).toLowerCase());
const globMatch = (pattern, path) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`).test(path);

function walkFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk(dir);
  return out;
}

/** Fonts, banners, native binaries and other assets of the shipped interface against the policy. */
export function checkExport({ uiDir, policy }) {
  const problems = [];
  if (!existsSync(uiDir)) return [`the interface export ${uiDir} does not exist`];
  const files = walkFiles(uiDir);
  const fontsSeen = new Set();
  const assetRules = (policy.assets ?? []).map((a) => ({ ...a, used: false }));
  const known = [...Object.keys(policy.npm), ...(policy.embedded ?? []).map((e) => e.name)].map((n) => n.toLowerCase());
  for (const file of files) {
    const rel = relative(uiDir, file).split('\\').join('/');
    const e = ext(file);
    if (NATIVE.has(e)) { problems.push(`${rel}: a native or WebAssembly binary ships in the interface export; it is not covered by any notice`); continue; }
    if (e === '.woff2') {
      let names;
      try { names = readWoff2Names(readFileSync(file)); } catch (error) { problems.push(`${rel}: ${error.message}`); continue; }
      const font = policy.fonts.find((f) => f.family === names.family);
      if (!font) problems.push(`${rel}: font family ${JSON.stringify(names.family)} is not in licenses/policy.json`);
      else {
        fontsSeen.add(font.family);
        if (!names.version?.startsWith(font.versionPrefix)) problems.push(`${rel}: ${font.family} is ${names.version} but the policy reviewed ${font.versionPrefix}`);
        if (names.copyright !== font.copyrightInFont) problems.push(`${rel}: ${font.family} carries the copyright ${JSON.stringify(names.copyright)} but the policy reviewed ${JSON.stringify(font.copyrightInFont)}`);
      }
      continue;
    }
    if (CODE.has(e)) {
      if (e === '.js' || e === '.css') {
        const text = readFileSync(file, 'utf8');
        for (const m of text.matchAll(/\/\*[!*][\s\S]{0,600}?\*\//g)) {
          const banner = m[0].toLowerCase();
          if (/licen[cs]e|copyright|\(c\)/.test(banner) && !known.some((n) => banner.includes(n.split('/').pop().split(' ')[0]))) {
            problems.push(`${rel}: a licence or copyright comment names no package in licenses/policy.json: ${JSON.stringify(m[0].slice(0, 100))}`);
          }
        }
      }
      continue;
    }
    const rule = assetRules.find((a) => globMatch(a.pattern, rel));
    if (!rule) problems.push(`${rel}: an asset of type ${e || '(none)'} ships in the interface export but is not declared in licenses/policy.json (assets)`);
    else rule.used = true;
  }
  for (const f of policy.fonts) if (!fontsSeen.has(f.family)) problems.push(`font ${f.family} is in licenses/policy.json but no shipped font file carries that family`);
  for (const a of assetRules) if (!a.used && !a.optional) problems.push(`asset rule ${a.pattern} matches no shipped file: remove it or mark it optional`);
  return problems;
}
