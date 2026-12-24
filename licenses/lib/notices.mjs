// Generates the third-party notices for the distributions of ChessProbe (the desktop application, the Docker image, the
// website and the demo) and checks what ships against the reviewed
// licenses/policy.json. Every check fails the build rather than guessing:
//  - Java libraries are read from the staged backend jar itself; one that is not in the policy, a changed version, a second
//    version of the same library, a policy entry for something that no longer ships, a licence the project has not reviewed,
//    or a library with no licence text all fail. Classes found in two jars (shaded or embedded code) must be acknowledged.
//  - The interface (npm packages, vendored code, fonts, assets) is checked by npm-inventory.mjs; its limits are stated there.
// An unknown licence is never turned into a permissive one: the policy must say what it is.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkExport, checkNpmInventory } from './npm-inventory.mjs';
import { readZip } from './zip.mjs';

const NESTED = /^BOOT-INF\/lib\/[^/]+\.jar$/;
const LICENCE_LIKE = /(licen[cs]e|notice|copying|copyright)/i;
const MAX_FILE = 300_000;
const STANDARD = { 'Apache-2.0': 'Apache-2.0.txt', 'EPL-2.0': 'EPL-2.0.txt', 'OFL-1.1': 'OFL-1.1.txt', 'LGPL-2.1': 'LGPL-2.1-hibernate-orm-6.5.3.txt' };

/** Licences the project has reviewed. A copyleft licence is accepted only as one alternative of an OR, or with an exception. */
const ACCEPTED = new Set(['Apache-2.0', 'Apache-1.1', 'MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'BSL-1.0', 'ISC', '0BSD', 'EPL-2.0', 'OFL-1.1', 'LGPL-2.1-or-later', 'LGPL-2.1-only', 'CC0-1.0']);
const COPYLEFT_OPTION = new Set(['GPL-2.0-only WITH Classpath-exception-2.0']);

const READ_FROM = {
  artifact: 'the licence files inside the library',
  upstream: "the project's repository at this release",
  sources: 'the headers of its published source files, which agree with the Maven metadata',
};

const plain = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha = (text) => createHash('sha256').update(text).digest('hex');
const norm = (text) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();

/** UTF-8, or ISO-8859-1 for a file that is not valid UTF-8 (the original characters are kept either way). */
function decode(buffer) {
  try {
    return norm(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
  } catch {
    return norm(buffer.toString('latin1'));
  }
}

/** A library used under the LGPL: its only licence, or the elected one. An LGPL option nobody took does not count. */
export function underLgpl(entry) {
  const licence = entry.election ?? entry.spdx;
  return !/\sOR\s/.test(licence) && /\bLGPL-2\.1-(only|or-later)\b/.test(licence);
}

/** What the look for a NOTICE file at the release tag found. The last two need a reason (`why`). */
const NOTICE_RESULTS = ['in jar', 'carried', 'none', 'not carried', 'not found'];

/** A NOTICE was reviewed for one version: a new one must be looked at again, even if the old texts still apply by name. */
function noticeReviewProblem(entry, version, jarHasNotice) {
  const n = entry.notice;
  if (!n) return 'the policy has no notice review (notice: { reviewed, result }): look for a NOTICE at the release tag and record what was found';
  if (n.reviewed !== version) return `the NOTICE was reviewed for ${n.reviewed} but ${version} ships: look for a NOTICE at the new release tag and re-read the entry's notices, textFile and embeds`;
  if (!NOTICE_RESULTS.includes(n.result)) return `notice.result ${JSON.stringify(n.result)} is not one of ${NOTICE_RESULTS.join(', ')}`;
  if (n.result === 'carried' && !(entry.notices?.length > 0)) return 'notice.result is "carried" but the entry has no notices';
  if (n.result === 'in jar' && !jarHasNotice) return 'notice.result is "in jar" but the jar has no NOTICE file';
  if (n.result.startsWith('not ') && !n.why) return `notice.result ${JSON.stringify(n.result)} needs why`;
  return undefined;
}

/** A problem with an SPDX expression, or undefined when every part is a licence the project has reviewed. */
export function licenceProblem(spdx) {
  if (!spdx || /^(unknown|noassertion|none|\?)$/i.test(spdx.trim())) return 'no licence is recorded';
  let accepted = 0;
  for (const orPart of spdx.split(/\s+OR\s+/)) {
    const alternative = orPart.trim();
    if (COPYLEFT_OPTION.has(alternative)) continue;
    const tokens = alternative.split(/\s+AND\s+/).map((t) => t.trim());
    const unreviewed = tokens.find((t) => !ACCEPTED.has(t));
    if (unreviewed) return `${JSON.stringify(unreviewed)} is not a licence the project has reviewed (add it to ACCEPTED in licenses/lib/notices.mjs only after a licence review)`;
    accepted += 1;
  }
  return accepted === 0 ? 'every alternative is copyleft: at least one reviewed, non-copyleft alternative is needed' : undefined;
}

/** Licence names in a jar's own metadata (Bundle-License, the POMs inside it), mapped to SPDX where the name is recognised. */
const NAME_TO_SPDX = [
  [/apache.*\b1\.1\b/i, 'Apache-1.1'], [/apache(?!.*\b1\.1\b)/i, 'Apache-2.0'], [/\bmit\b/i, 'MIT'], [/\bisc\b/i, 'ISC'],
  [/bsd[- ]?2|simplified bsd|2-clause/i, 'BSD-2-Clause'], [/bsd[- ]?3|new bsd|3-clause|eclipse distribution|\bedl\b|antlr\.org\/license/i, 'BSD-3-Clause'],
  [/\bbsd\b(?![- ]?[23])/i, 'BSD-unspecified'],
  [/epl[- ]?(1\.0|v10)|eclipse public license[^,]*(1\.0|v\.? ?1\b)/i, 'EPL-1.0'], [/eclipse public license[^,]*(2\.0|v\.? ?2)|\bepl[- ]?(2|v20)/i, 'EPL-2.0'],
  [/(lesser general public|\blgpl)[^,]*(3\.0|v ?3|-3)/i, 'LGPL-3.0'], [/(lesser general public|\blgpl)(?![^,]*(3\.0|v ?3|-3))/i, 'LGPL-2.1'],
  [/classpath|\bcpe\b/i, 'GPL-2.0-only WITH Classpath-exception-2.0'], [/\bgpl\b(?!.*(cpe|classpath))|(?<!lesser )general public licen[cs]e/i, 'GPL-unspecified'],
  [/cddl|common development and distribution/i, 'CDDL-1.1'], [/mozilla|\bmpl\b/i, 'MPL-2.0'], [/public domain|\bcc0\b/i, 'CC0-1.0'], [/boost/i, 'BSL-1.0'],
];
/** Licences a jar declares in its own metadata (Bundle-License, the POMs inside it), as SPDX tokens, plus names no rule recognises. */
export function metadataLicences(zip, read = (name) => zip.read(name).toString('utf8')) {
  const names = [];
  const manifest = zip.has('META-INF/MANIFEST.MF') ? read('META-INF/MANIFEST.MF').replace(/\r?\n /g, '') : '';
  for (const m of manifest.matchAll(/^Bundle-License: (.+)$/gm)) names.push(m[1].replace(/;.*$/, '').trim());
  for (const name of zip.names().filter((f) => /^META-INF\/maven\/.+\/pom\.xml$/.test(f))) {
    for (const m of read(name).matchAll(/<license>[\s\S]*?<name>([^<]+)<\/name>/g)) names.push(m[1].trim());
  }
  const found = new Set();
  const unknown = new Set();
  for (const label of names) {
    let any = false;
    for (const [re, spdx] of NAME_TO_SPDX) if (re.test(label)) { found.add(spdx); any = true; }
    if (!any) unknown.add(label);
  }
  found.unknown = unknown;
  return found;
}
const tokensOf = (spdx) => new Set(spdx.split(/\s+(?:AND|OR)\s+/).map((t) => t.trim().replace(/^(LGPL-\d\.\d)-(only|or-later)$/, '$1')));

/** `hibernate-core-6.5.3.Final.jar` -> artifact `hibernate-core`, version `6.5.3.Final`. */
export function splitJarName(file) {
  const m = /^(.+?)-(\d.*)\.jar$/.exec(file);
  if (!m) throw new Error(`cannot split the jar file name ${file} into artifact and version`);
  return { artifact: m[1], version: m[2] };
}

/** Every licence-like file in a jar: by name anywhere, and everything under licenses/ or META-INF/licenses/. */
function ownFiles(zip) {
  const found = [];
  const unread = [];
  for (const name of zip.names()) {
    if (name.endsWith('/') || /\.(class|java|sf|dsa|rsa|properties|xml|kotlin_module)$/i.test(name)) continue;
    const base = name.slice(name.lastIndexOf('/') + 1);
    const underLicenses = /^(META-INF\/)?licen[cs]es?\//i.test(name);
    if (!underLicenses && !LICENCE_LIKE.test(base)) continue;
    if (name.startsWith('META-INF/maven/') && !LICENCE_LIKE.test(base)) continue;
    const data = zip.read(name);
    if (data.length > 0 && data.length <= MAX_FILE) found.push({ name, text: decode(data) });
    else unread.push(name);
  }
  return { found, unread };
}

function standardIdsFor(spdx) {
  const ids = new Set();
  if (/\bApache-2\.0\b/.test(spdx)) ids.add('Apache-2.0');
  if (/\bEPL-2\.0\b/.test(spdx)) ids.add('EPL-2.0');
  if (/\bOFL-1\.1\b/.test(spdx)) ids.add('OFL-1.1');
  if (/\bLGPL-2\.1/.test(spdx)) ids.add('LGPL-2.1');
  return [...ids];
}

class Texts {
  constructor(textsDir) {
    this.textsDir = textsDir;
    this.items = []; // { id, label, sources, text, title }
    this.byHash = new Map();
  }
  /** `label` describes the kind of text; `source` names a component that carries or uses this exact text. */
  add(text, label, source) {
    const key = sha(text);
    let item = this.byHash.get(key);
    if (!item) {
      item = { id: `T${this.items.length + 1}`, label, sources: [], text, title: '' };
      this.items.push(item);
      this.byHash.set(key, item);
    }
    if (source && !item.sources.includes(source)) item.sources.push(source);
    item.title = item.sources.length === 0 ? item.label : `${item.label}: ${item.sources.slice(0, 6).join(', ')}${item.sources.length > 6 ? ` and ${item.sources.length - 6} more` : ''}`;
    return item.id;
  }
  standard(id, source) {
    const file = join(this.textsDir, STANDARD[id]);
    if (!existsSync(file)) throw new Error(`missing standard licence text ${STANDARD[id]}`);
    return this.add(decode(readFileSync(file)), `${id} (standard text${id === 'LGPL-2.1' ? '; the copy published with hibernate-orm 6.5.3' : ''}), used for`, source);
  }
  file(name, label, source) {
    const file = join(this.textsDir, name);
    if (!existsSync(file)) return undefined;
    return this.add(decode(readFileSync(file)), label, source);
  }
}

/** The Stockfish details of the hand-written notices, from the reviewed policy and engine.lock.json. */
export function stockfishNotice({ policy, lock, custom }) {
  const sf = policy.stockfish;
  if (sf.tag !== lock.tag) throw new Error(`licenses/policy.json describes Stockfish ${sf.tag} but engine.lock.json pins ${lock.tag}: review and update the policy`);
  const source = [`- Source code: <https://github.com/official-stockfish/Stockfish>, at the release tag \`${lock.tag}\` (commit \`${sf.commit}\`). Releases: <https://github.com/official-stockfish/Stockfish/releases>. The release archives contain the source (\`src/\`), \`Copying.txt\` and \`AUTHORS\`.`,
    `- The reference release embeds the neural-network file \`${sf.network.name}\` (SHA-256 \`${sf.network.sha256}\`). It is not part of the source archive; Stockfish publishes it at <${sf.network.urls[0]}> and in <${sf.network.urls[1]}>. Stockfish's own README describes how its networks were trained.`];
  if (custom) {
    return [...source, '- This package was built with a Stockfish binary supplied by whoever built it (`CHESSPROBE_ENGINE_BINARY`). Its version, source, network file and licence compliance are that builder\'s responsibility; the lines above describe the reference release only. A package built this way must not be distributed without the corresponding source and notices for the binary it contains.'].join('\n');
  }
  const assets = Object.entries(lock.assets).map(([key, a]) => `  - ${key}: \`${a.name}\`, SHA-256 \`${a.sha256}\``);
  return [...source, '- The binary is the official release asset for the platform, pinned and checksummed in the build:', ...assets,
    "- ChessProbe does not modify Stockfish. A release that is code-signed is the same program code re-signed (signing changes the file's bytes, not its code). The source archive and the network file are attached to the same GitHub release as the installers (<https://github.com/NathanZK/ChessProbe/releases>)."].join('\n');
}

/**
 * `backendJar` and `frontendDir` are each optional: without the jar only the interface (npm packages, fonts, artwork,
 * assets) is covered, which is what the website and the demo ship; without `frontendDir` only the Java libraries are,
 * which is what the Docker image ships. `profile` names the build ('desktop', 'docker'); a jar entry with `profiles` is
 * expected only in those builds.
 */
export function generateNotices({ backendJar, frontendDir, uiDir, policy: reviewed, textsDir, profile, archiveName = 'backend/chessprobe-backend.jar' }) {
  const policy = {
    ...reviewed,
    jars: backendJar ? Object.fromEntries(Object.entries(reviewed.jars).filter(([, e]) => !profile || !e.profiles || e.profiles.includes(profile))) : {},
    components: backendJar ? reviewed.components : [],
    acknowledgedOverlaps: backendJar ? reviewed.acknowledgedOverlaps : [],
  };
  const emptyArchive = { names: () => [], has: () => false, read: () => Buffer.alloc(0) };
  const problems = [];
  if (!backendJar && !frontendDir) problems.push('nothing to describe: pass a backend jar, a frontend directory or both');
  const gaps = [];
  const texts = new Texts(textsDir);
  const out = [];

  // ---- Java libraries -------------------------------------------------------------------------------------------
  const outer = backendJar ? readZip(readFileSync(backendJar)) : emptyArchive;
  const shipped = outer.names().filter((n) => NESTED.test(n)).map((n) => n.slice('BOOT-INF/lib/'.length)).sort();
  if (backendJar && shipped.length === 0) problems.push(`${backendJar} has no BOOT-INF/lib/*.jar entries`);
  for (const file of shipped) if (!policy.jars[file]) problems.push(`Java library ${file} ships but is not in licenses/policy.json: review its licence and add it`);
  for (const file of Object.keys(policy.jars)) if (!shipped.includes(file)) problems.push(`licenses/policy.json lists ${file}, which no longer ships: remove or update it`);
  const byArtifact = new Map();
  for (const file of shipped) {
    const { artifact } = splitJarName(file);
    byArtifact.set(artifact, [...(byArtifact.get(artifact) ?? []), file]);
  }
  for (const [artifact, files] of byArtifact) if (files.length > 1) problems.push(`two versions of ${artifact} ship (${files.join(', ')}): the notices cannot say which is used`);

  const classOwners = new Map();
  const jarSections = [];
  for (const file of shipped) {
    const entry = policy.jars[file];
    const { artifact, version } = splitJarName(file);
    const zip = readZip(outer.read(`BOOT-INF/lib/${file}`));
    for (const n of zip.names()) {
      if (!n.endsWith('.class') || n.startsWith('META-INF/') || n.endsWith('module-info.class')) continue;
      classOwners.set(n, [...(classOwners.get(n) ?? []), file]);
    }
    if (!entry) continue;
    const bad = licenceProblem(entry.spdx);
    if (bad) problems.push(`${file}: ${bad}`);
    if (entry.election) {
      if (!entry.spdx.split(/\s+OR\s+/).map((o) => o.trim()).includes(entry.election)) problems.push(`${file}: the election ${entry.election} is not one of the options the library offers (${entry.spdx})`);
      else if (licenceProblem(entry.election)) problems.push(`${file}: the election ${entry.election}: ${licenceProblem(entry.election)}`);
      if (!entry.electionEvidence) problems.push(`${file}: an election needs electionEvidence naming where the library offers that option`);
    }
    const have = tokensOf(entry.spdx ?? '');
    const declared = metadataLicences(zip);
    for (const label of declared.unknown) problems.push(`${file}: the jar declares the licence ${JSON.stringify(label)}, which no rule in notices.mjs recognises: map it (NAME_TO_SPDX) after reviewing it, then compare it with the policy`);
    for (const token of declared) {
      const covered = have.has(token);
      if (!covered) problems.push(`${file}: the jar's own metadata names ${token} but the policy says ${entry.spdx}: review which is right`);
    }
    if (!entry.group) problems.push(`${file}: the policy has no Maven group`);
    const { found: own, unread } = ownFiles(zip);
    for (const name of unread) problems.push(`${file}: ${name} looks like a licence file but is empty or larger than ${MAX_FILE} bytes and was not read`);
    const lines = [`### ${artifact} ${version}`, ''];
    lines.push(`- Licence: ${entry.spdx}${entry.election === null ? ' (the project has not yet chosen among these options, see issue #1026)' : entry.election ? ` (the project takes ${entry.election}${entry.electionEvidence ? `; ${entry.electionEvidence}` : ''})` : ''}`);
    lines.push(`- Read from: ${READ_FROM[entry.evidence] ?? 'the published Maven metadata only (the jar carries no licence file); not independently confirmed'}`);
    lines.push(`- Source: https://repo1.maven.org/maven2/${String(entry.group).replace(/\./g, '/')}/${artifact}/${version}/`);
    if (entry.copyright) lines.push(`- Copyright: ${entry.copyright} (from the headers of its source files)`);
    const refs = [];
    const notices = [];
    const bundled = [];
    for (const f of own) {
      if (/^notice/i.test(f.name.slice(f.name.lastIndexOf('/') + 1)) && !/^(META-INF\/)?licen[cs]es?\//i.test(f.name)) notices.push({ name: f.name, text: f.text });
      else refs.push(`${texts.add(f.text, 'Licence text as shipped inside', `${artifact} ${version}`)} (${f.name})`);
    }
    const stale = noticeReviewProblem(entry, version, notices.length > 0);
    if (stale) problems.push(`${file}: ${stale}`);
    if (entry.notice?.why) lines.push(`- NOTICE file ${entry.notice.result}: ${entry.notice.why}`);
    for (const extra of entry.notices ?? []) {
      const text = existsSync(join(textsDir, extra.file)) ? decode(readFileSync(join(textsDir, extra.file))) : undefined;
      if (text === undefined) problems.push(`${file}: licenses/texts/${extra.file} is missing`);
      else if (extra.appendix) bundled.push(`- Bundled code: ${texts.add(text, extra.label, `${artifact} ${version}`)} (${extra.label})`);
      else notices.push({ name: extra.label, text });
    }
    if (refs.length === 0 && entry.textFile) {
      const id = texts.file(entry.textFile, "Licence file of the project's repository at the release tag, for", `${artifact} ${version}`);
      if (id === undefined) problems.push(`${artifact} ${version}: licenses/texts/${entry.textFile} is missing`);
      else refs.push(`${id} (the project's own licence file at this release; the jar carries none)`);
    }
    if (refs.length === 0) {
      const ids = standardIdsFor(entry.election ?? entry.spdx).map((id) => texts.standard(id, `${artifact} ${version}`));
      if (ids.length) refs.push(...ids.map((id) => `${id} (standard text of the licence; the jar carries no ${entry.copyright ? 'licence file' : 'copyright notice'} of its own)`));
      else gaps.push(`${artifact} ${version} (${entry.spdx})`);
    }
    if (refs.length) lines.push(`- Licence text: ${refs.join('; ')}`);
    else lines.push('- Licence text: NOT BUNDLED. The jar carries none and no standard text is provided here; read it at the source above.');
    if (entry.election === null) for (const id of standardIdsFor(entry.spdx)) lines.push(`- Licence text of the option ${id}: ${texts.standard(id, `${artifact} ${version}`)} (standard text)`);
    lines.push(...bundled);
    for (const e of entry.embeds ?? []) {
      if (!zip.names().some((n) => n.startsWith(e.prefix))) problems.push(`${file}: the policy says it embeds ${e.name} (${e.prefix}) but no such classes are in the jar: update the policy`);
      lines.push(`- Embedded code: ${e.name} (${e.spdx}); ${e.note}`);
    }
    for (const n of notices) lines.push('', `NOTICE (${n.name}):`, '', ...n.text.split('\n').map((l) => `    ${l}`));
    if (underLgpl(entry)) texts.standard('LGPL-2.1', `${artifact} ${version}`);
    jarSections.push(lines.join('\n'));
  }
  for (const g of gaps) if (!(policy.acknowledgedGaps ?? []).includes(g)) problems.push(`${g} has no licence text: no file in the jar, no upstream text and no standard text; add one to licenses/texts/ and name it as textFile`);
  // Classes defined in two jars are shaded or embedded code: each pair must be acknowledged, and an acknowledged pair must still occur.
  const overlaps = new Map();
  for (const [name, owners] of classOwners) if (owners.length > 1) overlaps.set(owners.join(' + '), [...(overlaps.get(owners.join(' + ')) ?? []), name]);
  const acknowledged = new Set((policy.acknowledgedOverlaps ?? []).map((o) => [...o.jars].sort().join(' + ')));
  for (const [pair, classes] of overlaps) if (!acknowledged.has(pair)) problems.push(`${classes.length} classes are defined in both ${pair}: embedded or shaded code; add a policy record (embeds) and acknowledge the pair in acknowledgedOverlaps`);
  for (const pair of acknowledged) if (!overlaps.has(pair)) problems.push(`acknowledgedOverlaps lists ${pair}, which no longer overlap: remove it`);
  // The record that counts is one whose prefix covers every shared class, not one about some other code in either jar.
  for (const o of policy.acknowledgedOverlaps ?? []) if (!o.jars.some((j) => (policy.jars[j]?.embeds ?? []).some((e) => (overlaps.get([...o.jars].sort().join(' + ')) ?? []).every((c) => c.startsWith(e.prefix))))) problems.push(`acknowledgedOverlaps ${o.jars.join(' + ')} needs an embeds record on the jar that contains the other's classes, so the notices name the embedded code`);
  if (backendJar) out.push('## Java libraries inside the backend archive', '',
    `The ${shipped.length} libraries below are bundled, unmodified, inside \`${archiveName}\` (under \`BOOT-INF/lib/\`). Each entry names its licence, where that was read from and where its source is. A licence text is referenced by number (Appendix). Libraries offered under several licences are listed with all options; the project's own choice is recorded only where it has made one.`, '', jarSections.join('\n\n'));

  // ---- code at the root of the backend archive ------------------------------------------------------------------
  const manifest = outer.has('META-INF/MANIFEST.MF') ? decode(outer.read('META-INF/MANIFEST.MF')) : '';
  const componentSections = [];
  for (const c of policy.components ?? []) {
    const have = outer.names().some((n) => n.startsWith(c.prefix));
    const declared = new RegExp(`^${c.manifestVersion}: (.+)$`, 'm').exec(manifest)?.[1]?.trim();
    if (!have) problems.push(`${c.name}: no classes under ${c.prefix} in the backend archive: update the policy`);
    else if (declared !== c.version) problems.push(`${c.name} is ${declared ?? 'of unknown version'} in the backend archive but the policy reviewed ${c.version}: review it and update licenses/policy.json`);
    const bad = licenceProblem(c.spdx);
    if (bad) problems.push(`${c.name}: ${bad}`);
    componentSections.push([`### ${c.name} ${c.version}`, '', `- Licence: ${c.spdx}`, `- Read from: ${c.evidence === 'upstream' ? "the project's repository at this release" : 'published metadata only'}`, `- Source: ${c.source}`, `- Licence text: ${texts.standard(c.text, c.name)} (standard text of the licence); ${c.note}`].join('\n'));
  }
  // Everything else in the archive must be ChessProbe's own: code at the root outside the listed components, or in
  // BOOT-INF/classes outside the original roots, is third-party or unexplained code that no notice covers.
  const prefixes = (policy.components ?? []).map((c) => c.prefix);
  const unexplained = new Map();
  for (const name of outer.names()) {
    if (name.endsWith('/') || name.startsWith('META-INF/') || name.startsWith('BOOT-INF/lib/') || name === 'BOOT-INF/classpath.idx' || name === 'BOOT-INF/layers.idx') continue;
    let bad;
    if (name.startsWith('BOOT-INF/classes/')) bad = !(policy.originalClassRoots ?? []).some((r) => name.slice('BOOT-INF/classes/'.length).startsWith(r)) && 'in BOOT-INF/classes but not under a ChessProbe root (originalClassRoots) or a listed component';
    else bad = !prefixes.some((p) => name.startsWith(p)) && 'at the root of the backend archive but not covered by a component in licenses/policy.json';
    if (bad) {
      const group = name.split('/').slice(0, name.startsWith('BOOT-INF/') ? 5 : 4).join('/');
      const have = unexplained.get(`${group}|${bad}`) ?? { group, bad, count: 0, example: name };
      have.count += 1;
      unexplained.set(`${group}|${bad}`, have);
    }
  }
  for (const u of unexplained.values()) problems.push(`${u.count} file(s) like ${u.example} are ${u.bad}: third-party or unexplained code`);
  if (backendJar) out.push('', '## Code at the root of the backend archive', '', componentSections.join('\n\n'));

  // ---- npm packages in the interface export ---------------------------------------------------------------------
  // The interface (everything down to the generated media) is covered only when a frontend is given; the block is not
  // re-indented so the diff against the desktop branch's generator stays readable.
  if (frontendDir) {
  const lockFile = join(frontendDir, 'package-lock.json');
  const nm = join(frontendDir, 'node_modules');
  const npmSections = [];
  if (!existsSync(lockFile)) problems.push(`${lockFile} not found`);
  else {
    const lock = JSON.parse(readFileSync(lockFile, 'utf8')).packages;
    problems.push(...checkNpmInventory({ packages: lock, policy }));
  }
  const readPackage = (name) => {
    const dir = join(nm, name);
    if (!existsSync(join(dir, 'package.json'))) return undefined;
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const listing = readdirSync(dir);
    const file = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license.md', 'license', 'LICENCE', 'COPYING'].find((f) => listing.includes(f));
    return { version: pkg.version, text: file ? decode(readFileSync(join(dir, file))) : undefined, file };
  };
  for (const [name, want] of Object.entries(policy.npm).sort(([a], [b]) => plain(a, b))) {
    const bad = licenceProblem(want.spdx);
    if (bad) problems.push(`npm package ${name}: ${bad}`);
    const pkg = readPackage(name);
    if (!pkg) { problems.push(`npm package ${name} is in the policy but not installed under ${nm} (run npm ci in frontend/ before staging)`); continue; }
    if (pkg.version !== want.version) { problems.push(`npm package ${name} is ${pkg.version} but the policy reviewed ${want.version}: review its licence and update licenses/policy.json`); continue; }
    if (!pkg.text) { problems.push(`npm package ${name} has no licence file`); continue; }
    const note = want.buildTool ? `${want.note ?? ''}`.trim() : want.note;
    npmSections.push([`### ${name} ${want.version}`, '', `- Licence: ${want.spdx}${note ? ` (${note})` : ''}`, `- Licence text: ${texts.add(pkg.text, `Licence file (${pkg.file}) of the npm package`, `${name} ${want.version}`)} (${pkg.file} of the package)`].join('\n'));
  }
  for (const e of policy.embedded ?? []) {
    const bad = licenceProblem(e.spdx);
    if (bad) problems.push(`embedded component ${e.name}: ${bad}`);
    let id;
    if (e.textFile) id = texts.file(e.textFile, 'Licence text of an embedded component', e.name);
    else if (e.textPath && existsSync(join(nm, e.textPath))) id = texts.add(decode(readFileSync(join(nm, e.textPath))), 'Licence text of an embedded component', e.name);
    if (id === undefined) { problems.push(`embedded component ${e.name}: its licence text (${e.textFile ?? e.textPath}) was not found`); continue; }
    npmSections.push([`### ${e.name} ${e.version}`, '', `- Licence: ${e.spdx}`, `- Licence text: ${id}; ${e.note}`].join('\n'));
  }
  out.push('', '## Interface components', '', 'The interface is a web application built with the packages below, which are compiled into its JavaScript (some inlined into others). Their licences are the ones their own packages ship. The list is checked against the lockfile, the shipped files and the modules a production build compiles in (see licenses/README.md).', '', npmSections.join('\n\n'));
  if (policy.nextCompiled) {
    const nextDir = join(nm, 'next');
    const compiled = join(nextDir, 'dist', 'compiled');
    if (existsSync(compiled)) {
      const version = JSON.parse(readFileSync(join(nextDir, 'package.json'), 'utf8')).version;
      const dirs = readdirSync(compiled, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(plain);
      const added = dirs.filter((d) => !policy.nextCompiled.dirs.includes(d));
      const removed = policy.nextCompiled.dirs.filter((d) => !dirs.includes(d));
      if (version !== policy.nextCompiled.version || added.length > 0 || removed.length > 0) {
        problems.push(`next/dist/compiled changed (next ${version}, reviewed ${policy.nextCompiled.version}; added: ${added.join(', ') || 'none'}; removed: ${removed.join(', ') || 'none'}): Next.js vendors third-party code there, so review what of it is compiled into the interface (a production build names what 'embedded' does not cover) and update 'embedded' and 'nextCompiled' in licenses/policy.json`);
      }
    }
  }
  if (uiDir) problems.push(...checkExport({ uiDir, policy }));

  // ---- fonts ----------------------------------------------------------------------------------------------------
  const fontSections = policy.fonts.map((f) => [`### ${f.name} ${f.version}`, '', `- ${f.copyright}`, `- Licence: ${f.spdx}; used in: ${f.where}`, `- Licence text: ${texts.standard(f.text, f.name)}`].join('\n'));
  out.push('', '## Fonts', '', fontSections.join('\n\n'));

  // ---- artwork and generated media ---------------------------------------------------------------------------------
  const artworkSections = (policy.artwork ?? []).map((a) => {
    const bad = licenceProblem(a.spdx);
    if (bad) problems.push(`artwork ${a.name}: ${bad}`);
    const id = texts.file(a.textFile, `Licence text of ${a.name}, exactly as published at ${a.licenceSource}, retrieved ${a.retrieved}, for`, a.name);
    if (id === undefined) { problems.push(`artwork ${a.name}: licenses/texts/${a.textFile} is missing`); return ''; }
    return [`### ${a.name}`, '', `- Author: ${a.author}`, `- Used under: ${a.spdx}${a.option ? ` (${a.option})` : ''}${a.offered ? `; the file pages offer ${a.offered}` : ''}`, `- Source: ${a.source}`, `- Used in: ${a.where}`, `- Licence text: ${id}`, ...(a.note ? [`- ${a.note}`] : [])].join('\n');
  });
  if (artworkSections.length) out.push('', '## Artwork', '', artworkSections.join('\n\n'));
  const generatedSections = (policy.generated ?? []).map((g) => [`### ${g.name}`, '', `- Made by: \`${g.generator}\`, a committed deterministic script of this repository; ${g.note}`, `- Licence: ${g.spdx} (original ChessProbe material)`, `- Used in: ${g.where}`].join('\n'));
  if (generatedSections.length) out.push('', '## Generated media', '', generatedSections.join('\n\n'));
  }

  // ---- components of a platform package that no jar or npm package carries (the desktop application's Electron parts) ----
  const runtimeSections = (policy.runtimeComponents ?? []).filter((c) => !c.profiles || c.profiles.includes(profile)).map((c) => {
    const bad = licenceProblem(c.spdx);
    if (bad) problems.push(`runtime component ${c.name}: ${bad}`);
    let id;
    if (c.textFile) {
      id = texts.file(c.textFile, 'Licence file of a runtime component, as published at the pinned commit, for', c.name);
      const file = join(textsDir, c.textFile);
      if (!c.sha256) problems.push(`runtime component ${c.name}: a licence file needs its recorded SHA-256`);
      else if (id !== undefined && sha(readFileSync(file)) !== c.sha256) problems.push(`runtime component ${c.name}: ${c.textFile} does not match its recorded SHA-256`);
    } else if (c.standard) id = texts.standard(c.standard, c.name);
    if (id === undefined) { problems.push(`runtime component ${c.name}: its licence text was not found`); return ''; }
    return [`### ${c.name}`, '', `- Version: ${c.version}`, `- Licence: ${c.spdx}`, `- Licence text: ${id}${c.standard ? ' (standard text of the licence)' : ''}`, `- Source: ${c.source}`, `- Used in: ${c.where}`, `- Evidence: ${c.evidence}`].join('\n');
  });
  if (runtimeSections.length) out.push('', '## Runtime components outside the jars and packages above', '', runtimeSections.join('\n\n'));

  for (const a of policy.assets ?? []) if (a.status === 'pending' && !(policy.pending ?? []).some((p) => p.issue === a.issue)) problems.push(`asset rule ${a.pattern} is pending on issue #${a.issue} but no entry of pending names it, so the notices would not say it is unresolved`);
  // ---- items still being resolved --------------------------------------------------------------------------------
  const pending = policy.pending.filter((p) => (p.docker ? profile === 'docker' : p.java ? backendJar : frontendDir)); // an item marked `java` concerns only the Java libraries
  if (pending.length > 0) out.push('', '## Not yet resolved', '', 'The following ship in the application but their origin, licence or attribution is not final. They are not covered by the MIT License and no licence is claimed for them here.', '',
    ...pending.map((p) => `- ${p.item}: ${p.status} (issue #${p.issue}).`));

  // ---- appendix -------------------------------------------------------------------------------------------------
  out.push('', '## Appendix: licence texts', '');
  for (const t of texts.items) out.push(`### ${t.id}: ${t.title}`, '', ...t.text.split('\n').map((l) => `    ${l}`), '');
  if (gaps.length) out.splice(out.indexOf('## Appendix: licence texts'), 0, '## Libraries whose licence text is not bundled', '', ...gaps.map((g) => `- ${g}`), '');
  return { text: out.join('\n'), problems, gaps, shipped, texts: texts.items };
}
