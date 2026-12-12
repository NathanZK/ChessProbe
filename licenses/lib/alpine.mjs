// The licence notices of the Alpine packages in the Docker image (#1018), read from the image's own package database
// (/lib/apk/db/installed) and checked against the reviewed licenses/alpine.json. Everything fails closed:
//  - a package that is installed but not in the policy, or in the policy but not installed, or at another version or
//    with another declared licence, fails;
//  - a licence identifier the policy does not cover fails (no identifier is assumed permissive);
//  - an identifier covered by `text` needs its canonical text file, unchanged; one covered by `packageNotice` needs
//    every origin that uses it to carry the upstream notice files, or to be marked `unresolved` (which the generated
//    notices then report); one covered by `none` needs a justification and its evidence file;
//  - every notice file named in the policy must exist and match its recorded SHA-256.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');

/** The packages of an apk database (`/lib/apk/db/installed`): `{ P, V, L, o, U, c, T }` for each. */
export function parseApkDb(text) {
  const packages = [];
  for (const block of text.replace(/\r\n/g, '\n').split(/\n\n+/).filter((b) => b.trim())) {
    const fields = {};
    for (const line of block.split('\n')) if (/^[A-Za-z]:/.test(line) && !(line[0] in fields)) fields[line[0]] = line.slice(2);
    for (const key of ['P', 'V', 'L', 'o']) if (!fields[key]) throw new Error(`an apk database record has no ${key}: field: ${block.slice(0, 80)}`);
    packages.push(fields);
  }
  return packages;
}

/** The licence identifiers of an SPDX-like expression (`A AND B OR C`, parentheses ignored). */
export const licenceIds = (expression) => expression.split(/\s+(?:AND|OR)\s+/).map((id) => id.replace(/[()]/g, '').trim()).filter(Boolean);

const COPYLEFT = /^(GPL|LGPL|AGPL|MPL|EPL|CDDL|GFDL|EUPL|OSL|CC-BY-SA|CPL|SSPL|OFL)/;

/** Problems found, the unresolved origins and the origins whose source needs the analysis of #1023. */
export function checkAlpine({ packages, policy, textsDir }) {
  const problems = [];
  const read = (rel) => {
    const file = join(textsDir, rel);
    return existsSync(file) ? readFileSync(file) : undefined;
  };
  const installed = new Map();
  for (const p of packages) {
    if (installed.has(p.P)) problems.push(`the package ${p.P} is listed twice in the apk database`);
    installed.set(p.P, p);
  }
  if (installed.size === 0) problems.push('the apk database lists no package');

  const listed = new Map();
  for (const [origin, entry] of Object.entries(policy.origins)) {
    for (const [pkg, licence] of Object.entries(entry.packages)) {
      if (listed.has(pkg)) problems.push(`${pkg} is listed under two origins in licenses/alpine.json`);
      listed.set(pkg, { origin, licence, version: entry.version });
    }
  }
  for (const p of installed.values()) {
    const want = listed.get(p.P);
    if (!want) problems.push(`the package ${p.P} ${p.V} is installed but not in licenses/alpine.json: review its licence (${p.L}) and notices and add it`);
    else {
      if (want.origin !== p.o) problems.push(`${p.P} comes from the origin ${p.o}, but the policy lists it under ${want.origin}`);
      if (want.version !== p.V) problems.push(`${p.P} is ${p.V} in the image but the policy reviewed ${want.version}: review the new version's licence and notices`);
      if (want.licence !== p.L) problems.push(`${p.P} declares the licence ${JSON.stringify(p.L)} but the policy reviewed ${JSON.stringify(want.licence)}`);
    }
  }
  for (const pkg of listed.keys()) if (!installed.has(pkg)) problems.push(`licenses/alpine.json lists ${pkg}, which is not installed: remove or update it`);

  // Every identifier in use must be covered, in a way that carries evidence.
  const used = new Map();
  for (const p of installed.values()) for (const id of licenceIds(p.L)) used.set(id, [...(used.get(id) ?? []), p.o]);
  for (const [id, origins] of used) {
    const cover = policy.licences[id];
    if (!cover) { problems.push(`the licence identifier ${JSON.stringify(id)} (used by ${[...new Set(origins)].join(', ')}) is not covered by licenses/alpine.json: add its text or justify why none is needed`); continue; }
    const kinds = ['text', 'packageNotice', 'none'].filter((k) => cover[k]);
    if (kinds.length !== 1) problems.push(`${id}: a coverage entry must have exactly one of text, packageNotice and none`);
    if (cover.text) {
      const bytes = read(cover.text);
      if (!bytes || bytes.length < 200) problems.push(`${id}: the licence text ${cover.text} is missing or empty`);
      else if (sha256(bytes) !== cover.sha256) problems.push(`${id}: ${cover.text} does not match its recorded SHA-256`);
      if (!cover.source) problems.push(`${id}: the licence text has no recorded source`);
    }
    if (cover.packageNotice && !cover.reason) problems.push(`${id}: packageNotice needs the reason`);
    if (cover.none) {
      if (!cover.none.justification || !cover.none.evidence) problems.push(`${id}: coverage \`none\` needs a justification and evidence`);
      else if (!read(cover.none.evidence)) problems.push(`${id}: the evidence file ${cover.none.evidence} is missing`);
      if (COPYLEFT.test(id)) problems.push(`${id}: a copyleft licence cannot be covered by \`none\``);
    }
    if (COPYLEFT.test(id) && !cover.text) problems.push(`${id}: a copyleft licence needs its text`);
  }

  const unresolved = [];
  const sourceAnalysis = [];
  const present = new Set([...installed.values()].map((p) => p.o));
  for (const [origin, entry] of Object.entries(policy.origins)) {
    if (!present.has(origin)) continue;
    const ids = new Set(Object.values(entry.packages).flatMap(licenceIds));
    for (const n of entry.notices) {
      const bytes = read(n.file);
      if (!bytes || bytes.length === 0) problems.push(`${origin}: the notice file ${n.file} is missing or empty`);
      else if (sha256(bytes) !== n.sha256) problems.push(`${origin}: ${n.file} does not match its recorded SHA-256`);
      if (!n.from || !n.member) problems.push(`${origin}: ${n.file} has no recorded provenance (from, member)`);
      if (!Array.isArray(n.covers)) problems.push(`${origin}: ${n.file} needs a covers list (empty when it covers no identifier by itself)`);
      for (const id of n.covers ?? []) if (!ids.has(id)) problems.push(`${origin}: ${n.file} claims to cover ${id}, which no package of the origin declares`);
    }
    // Per identifier, not per origin: every licence that names the copyright holder needs a notice that covers it.
    for (const id of ids) {
      if (!policy.licences[id]?.packageNotice) continue;
      const covered = entry.notices.some((n) => (n.covers ?? []).includes(id));
      const open = entry.unresolved?.[id];
      if (covered && open) problems.push(`${origin}: ${id} is both covered by a notice and marked unresolved: it is either resolved or it is not`);
      else if (!covered && !open) problems.push(`${origin}: ${id} names the package's copyright holder, but no notice file covers it and it is not marked unresolved`);
      else if (open) unresolved.push(`${origin}:${id}`);
    }
    for (const id of Object.keys(entry.unresolved ?? {})) if (!ids.has(id) || !policy.licences[id]?.packageNotice) problems.push(`${origin}: ${id} is marked unresolved but no package of the origin declares a licence that needs a notice`);
    for (const [id, reason] of Object.entries(entry.unresolved ?? {})) if (!reason) problems.push(`${origin}: the unresolved ${id} needs a reason`);
    if (!entry.version || !entry.apkbuild || !entry.upstream) problems.push(`${origin}: the version, APKBUILD link and upstream URL are recorded`);
    const builds = new Set([...installed.values()].filter((p) => p.o === origin).map((p) => p.c));
    if (builds.size !== 1 || ![...builds][0] || [...builds][0] !== entry.commit) problems.push(`${origin}: the installed packages were built from the aports commit ${[...builds].join(', ') || 'unrecorded'} but the policy reviewed ${entry.commit}`);
    if (!entry.source && !/^alpine-/.test(origin)) problems.push(`${origin}: no verified source archive recorded`);
    for (const s of [entry.source, ...(entry.extraSources ?? [])].filter(Boolean)) if (!/^[0-9a-f]{128}$/.test(s.sha512 ?? '')) problems.push(`${origin}: a source archive has no recorded SHA-512`);
    if ([...ids].some((id) => COPYLEFT.test(id))) sourceAnalysis.push(origin);
  }
  for (const origin of Object.keys(policy.origins)) if (!present.has(origin)) problems.push(`licenses/alpine.json lists the origin ${origin}, which no installed package comes from`);
  // A licence text that refers to another text (the LGPL supplements the GPL) must bring it along.
  for (const id of used.keys()) for (const need of policy.licences[id]?.requires ?? []) if (!policy.licences[need]?.text) problems.push(`${id} requires ${need}, which has no text`);
  return { problems, unresolved, sourceAnalysis, used };
}

/** Files that must exist under /licenses/alpine of the image, for the installed packages. */
export function expectedFiles({ packages, policy }) {
  const files = new Set(['ALPINE-NOTICES.md']);
  const present = new Set(packages.map((p) => p.o));
  for (const p of packages) for (const id of licenceIds(p.L)) {
    if (policy.licences[id]?.text) files.add(`texts/${policy.licences[id].text}`);
    for (const need of policy.licences[id]?.requires ?? []) if (policy.licences[need]?.text) files.add(`texts/${policy.licences[need].text}`);
  }
  for (const [origin, entry] of Object.entries(policy.origins)) if (present.has(origin)) for (const n of entry.notices) files.add(n.file);
  return [...files].sort();
}

export function renderAlpineNotices({ packages, policy, result, aportsCommits }) {
  const out = [
    '# Alpine system packages in this image',
    '',
    `This image is built on Alpine Linux ${policy.release} (${policy.aports}). The ${packages.length} packages below are installed; this file is generated while the image is built from the image's own package database (\`../alpine-packages.txt\`) and the reviewed \`licenses/alpine.json\` of the ChessProbe repository. The build fails if a package, a version, a licence declaration or a licence identifier is not covered there.`,
    '',
    'The licence of each package is the one Alpine declares for it. Licence texts are the canonical texts of the SPDX licence list; where a licence names the copyright holder (MIT, BSD and similar), the notice files of the upstream source archive are reproduced instead, because a generic text does not carry them. Neither is a legal opinion on what each licence requires.',
    '',
    '## Packages',
    '',
    '| Package | Version | Declared licence | Origin (aports) |',
    '|---|---|---|---|',
    ...[...packages].sort((a, b) => a.P.localeCompare(b.P)).map((p) => `| ${p.P} | ${p.V} | ${p.L} | ${p.o} |`),
    '',
    '## Licence texts',
    '',
    ...Object.entries(policy.licences).filter(([id]) => result.used.has(id)).map(([id, c]) => (c.text ? `- ${id}: \`texts/${c.text}\` (${c.source})` : c.none ? `- ${id}: no text is needed or carried: ${c.none.justification}` : `- ${id}: the upstream notice files of each package (below)`)),
    '',
    '## Package notices',
    '',
    'Upstream files reproduced verbatim from the source archive of each package (its SHA-512 is the one in the Alpine APKBUILD):',
    '',
  ];
  for (const [origin, e] of Object.entries(policy.origins)) {
    if (!packages.some((p) => p.o === origin)) continue;
    out.push(`### ${origin} ${e.version}`, '', `- Packages: ${Object.keys(e.packages).join(', ')}`, `- Upstream: <${e.upstream}>`, `- Alpine recipe: <${e.apkbuild}>`);
    if (e.source) out.push(`- Source archive: <${e.source.url}> (SHA-512 ${e.source.sha512}; ${e.source.sha512Verified})`);
    for (const x of e.extraSources ?? []) out.push(`- Further source archive: <${x.url}> (SHA-512 ${x.sha512}; ${x.sha512Verified})`);
    out.push(`- Alpine build commit of the installed packages: ${e.commit}`);
    for (const n of e.notices) out.push(`- Notice: \`${n.file}\`${n.covers.length ? ` (covers ${n.covers.join(', ')})` : ''}, from ${n.from} (SHA-256 ${n.sha256})${n.note ? `; ${n.note}` : ''}`);
    if (e.notices.length === 0 && !e.unresolved) out.push('- No notice file was found for this package by the search described under "Limits" below; that is not a finding that none is required.');
    for (const [id, reason] of Object.entries(e.unresolved ?? {})) out.push(`- Not resolved (${id}): ${reason}`);
    if (e.note) out.push(`- Note: ${e.note}`);
    out.push('');
  }
  out.push('## Not resolved', '');
  if (result.unresolved.length === 0) out.push('None.', '');
  else out.push('These packages need a copyright notice that could not be established from evidence. Nothing has been invented for them:', '', ...result.unresolved.map((u) => { const [o, id] = u.split(':'); return `- ${o} (${id}): ${policy.origins[o].unresolved[id]}`; }), '');
  out.push('## Limits', '', 'The notices were gathered from the licence-like files at the top of each source archive (up to two directories deep) and from the bundled-code notices named above. Other third-party code compiled into a package may exist; finding it needs a scan of the source of each package, which has not been done. The BSD-4-Clause and FreeType licences also bind advertising and documentation of products that use the code, beyond the files carried here. None of this is a legal opinion.', '', '## Corresponding source', '', 'The GPL, LGPL and MPL packages below are redistributed in binary form. This file records which source each came from (the source archive and Alpine recipe above, and the aports commit that built the installed package). It does not claim that naming a source location satisfies the source obligations of those licences; that analysis is tracked as issue #1023 of the ChessProbe repository and has not been done.', '',
    ...result.sourceAnalysis.map((o) => `- ${o} ${policy.origins[o].version}: ${Object.entries(policy.origins[o].packages).filter(([pkg]) => packages.some((p) => p.P === pkg)).map(([pkg, l]) => `${pkg} (${l})`).join(', ')}; Alpine build commit ${aportsCommits[o] ?? 'unrecorded'}`), '');
  return out.join('\n');
}
