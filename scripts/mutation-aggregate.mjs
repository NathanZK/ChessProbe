#!/usr/bin/env node
// Merges the per-shard reports of one weekly run into one Stryker report and one PIT report, and decides whether every
// expected shard is present and succeeded. A missing, failed or empty shard is a problem, never a smaller run.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterPitestToProduction, productionFiles } from './mutation-drift.mjs';
import { shardFiles } from './mutation-plan.mjs';

const REPORT = { frontend: 'mutation.json', backend: 'mutations.xml' };

export function readShards(inDir) {
  const found = new Map();
  if (!fs.existsSync(inDir)) return found;
  for (const name of fs.readdirSync(inDir)) {
    const meta = path.join(inDir, name, 'shard.json');
    if (fs.existsSync(meta)) found.set(JSON.parse(fs.readFileSync(meta, 'utf8')).id, { dir: path.join(inDir, name), ...JSON.parse(fs.readFileSync(meta, 'utf8')) });
  }
  return found;
}

/**
 * expected: shard ids this run must contain; manifest/prod: to check each shard measured the files the manifest assigns it.
 * Returns the merged reports and the verdict; nothing is read from outside inDir.
 */
export function aggregate({ inDir, expected, manifest, prod, partial = false }) {
  const present = readShards(inDir);
  const problems = [];
  const shards = [];
  const notReached = [];
  const stryker = { files: {} };
  const pit = [];
  const pitClasses = new Map();
  const wrong = new Set();

  for (const id of expected) {
    const stack = id.startsWith('frontend') || id.startsWith('custom-frontend') ? 'frontend' : 'backend';
    const assigned = id.startsWith('custom-') ? [] : shardFiles(manifest, prod, id);
    const sh = present.get(id);
    if (!sh) {
      problems.push(`shard ${id} is missing: no artifact was uploaded (job cancelled, timed out or never started)`);
      shards.push({ id, stack, status: 'missing', files: assigned });
      notReached.push(...assigned);
      continue;
    }
    const entry = { id, stack: sh.stack, status: sh.status, files: assigned, minutes: sh.minutes, mutants: 0 };
    shards.push(entry);
    if (sh.status !== 'success') {
      problems.push(`shard ${id} ended as ${sh.status}`);
      notReached.push(...assigned);
      continue;
    }
    const report = path.join(sh.dir, REPORT[sh.stack]);
    if (!fs.existsSync(report)) {
      problems.push(`shard ${id} succeeded but uploaded no ${REPORT[sh.stack]}`);
      notReached.push(...assigned);
      continue;
    }
    const text = fs.readFileSync(report, 'utf8');
    if (sh.stack === 'frontend') {
      const data = JSON.parse(text);
      for (const [file, obj] of Object.entries(data.files ?? {})) {
        if (!id.startsWith('custom-') && !assigned.includes(`frontend/${file}`)) problems.push(`shard ${id} mutated ${file}, which the manifest assigns to another shard`);
        if (stryker.files[file]) problems.push(`${file} was mutated by two shards`);
        stryker.files[file] = obj;
        entry.mutants += obj.mutants?.length ?? 0;
      }
      for (const k of Object.keys(data)) if (k !== 'files' && !(k in stryker)) stryker[k] = data[k];
    } else {
      for (const m of text.matchAll(/<mutation\s[^>]*>[\s\S]*?<\/mutation>/g)) {
        const cls = /<mutatedClass>([^<]+)</.exec(m[0])?.[1];
        const owner = pitClasses.get(cls);
        if (owner && owner !== id) problems.push(`class ${cls} was mutated by shards ${owner} and ${id}`);
        pitClasses.set(cls, id);
        const src = /<sourceFile>([^<]+)</.exec(m[0])?.[1];
        const file = cls && src && `backend/src/main/kotlin/${cls.split('.').slice(0, -1).join('/')}/${src}`;
        // Inlined code has no repository file; it is dropped later. A repository file must belong to this shard.
        if (!id.startsWith('custom-') && file && prod.has(file) && !assigned.includes(file) && !wrong.has(file)) { wrong.add(file); problems.push(`shard ${id} mutated ${file}, which the manifest assigns to another shard`); }
        pit.push(m[0]);
        entry.mutants++;
      }
    }
    if (entry.mutants === 0) problems.push(`shard ${id} produced no mutants`);
  }
  for (const id of present.keys()) if (!expected.includes(id)) problems.push(`unexpected shard ${id} in the artifacts`);

  const filtered = filterPitestToProduction(`<mutations>\n${pit.join('\n')}\n</mutations>\n`, prod);
  return {
    stryker: shards.some((s) => s.stack === 'frontend') ? stryker : null,
    pitestXml: shards.some((s) => s.stack === 'backend') ? filtered.xml : null,
    summary: { expected, partial, shards, problems, notReached: [...new Set(notReached)].sort(), inlinedDropped: filtered.dropped },
  };
}

function main() {
  const opts = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => { const [k, ...v] = a.slice(2).split('='); return [k, v.join('=')]; }));
  const repo = opts['repo-root'] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, 'config/mutation-scope.json'), 'utf8'));
  const expected = String(opts.expected ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!expected.length) throw new Error('--expected=<shard ids> is required');
  const r = aggregate({ inDir: opts.in, expected, manifest, prod: productionFiles(repo), partial: 'partial' in opts });
  const out = opts.out || '.';
  fs.mkdirSync(path.join(out, 'frontend'), { recursive: true });
  fs.mkdirSync(path.join(out, 'backend'), { recursive: true });
  if (r.stryker) fs.writeFileSync(path.join(out, 'frontend/mutation.json'), JSON.stringify(r.stryker));
  if (r.pitestXml) fs.writeFileSync(path.join(out, 'backend/mutations.xml'), r.pitestXml);
  fs.writeFileSync(path.join(out, 'aggregate.json'), `${JSON.stringify(r.summary, null, 2)}\n`);
  for (const p of r.summary.problems) console.error(`PROBLEM: ${p}`);
  console.log(`${r.summary.shards.filter((s) => s.status === 'success').length} of ${expected.length} shards succeeded`);
  if (r.summary.problems.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
