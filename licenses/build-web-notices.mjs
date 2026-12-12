#!/usr/bin/env node
// Writes the third-party notices page of the website and the demo (#1019): the notices of what the interface ships, from
// the reviewed licenses/policy.json and the built demo export, as one static HTML page that works without JavaScript.
//
// Usage: node licenses/build-web-notices.mjs --ui=frontend/out --out=build/web-notices/index.html
// Needs `npm ci` in frontend/ and a demo build (NEXT_PUBLIC_DEMO_MODE=true npm run build). Fails when the notices report a problem.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateNotices } from './lib/notices.mjs';
import { MIT_STATEMENT, NON_AFFILIATION } from './lib/statements.mjs';

const REPOSITORY = 'https://github.com/NathanZK/ChessProbe';

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Escaped text with bare http(s) addresses made into links (an address ends at a space, `)`, `>` or a closing backtick). */
const inline = (text) =>
  escape(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/(https?:\/\/[^\s)<&]+(?:&amp;[^\s)<&]+)*)/g, (m) => `<a href="${m.replace(/[.,;]$/, '')}">${m.replace(/[.,;]$/, '')}</a>${/[.,;]$/.test(m) ? m.slice(-1) : ''}`);

/** The Markdown the generator writes (headings, bullet lists, indented blocks, paragraphs) as HTML. */
export function markdownToHtml(markdown) {
  const out = [];
  const lines = markdown.split('\n');
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (line.trim() === '') { i += 1; continue; }
    const heading = /^(#{2,3}) (.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const id = escape(heading[2].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
      out.push(`<h${level} id="${id}">${inline(heading[2])}</h${level}>`);
      i += 1;
    } else if (line.startsWith('    ')) {
      const block = [];
      while (i < lines.length && (lines[i].startsWith('    ') || lines[i].trim() === '')) { block.push(lines[i].slice(4)); i += 1; }
      out.push(`<pre>${escape(block.join('\n').replace(/\s+$/, ''))}</pre>`);
    } else if (line.startsWith('- ')) {
      const items = [];
      while (i < lines.length && lines[i].startsWith('- ')) { items.push(`<li>${inline(lines[i].slice(2))}</li>`); i += 1; }
      out.push(`<ul>${items.join('')}</ul>`);
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() !== '' && !/^(#{2,3} |- |    )/.test(lines[i])) { para.push(lines[i]); i += 1; }
      out.push(`<p>${inline(para.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

export function page(body) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Third-party notices: ChessProbe</title>
  <meta name="description" content="The licences and notices of the third-party components, artwork and fonts that the ChessProbe website and demo include.">
  <link rel="icon" href="../assets/site/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="../assets/site/site.css">
  <style>pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.8125rem; } main { padding-block: 2rem; }</style>
</head>
<body>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site-header"><div class="wrap"><a class="brand" href="../" aria-label="ChessProbe, home">ChessProbe</a></div></header>
  <main id="main"><div class="wrap">
<h1>Third-party notices</h1>
<p>${escape(MIT_STATEMENT)} Its text is in <a href="${REPOSITORY}/blob/main/LICENSE">LICENSE</a>. The components below keep their own licences; the MIT License does not replace or relicense them.</p>
<p>${escape(NON_AFFILIATION)}</p>
<p>This page lists what the ChessProbe website and demo include. <a href="../">Back to the ChessProbe website</a>.</p>
${body}
  </div></main>
</body>
</html>
`;
}

export function buildWebNotices({ root, ui }) {
  const policy = JSON.parse(readFileSync(join(root, 'licenses', 'policy.json'), 'utf8'));
  const { text, problems } = generateNotices({ frontendDir: join(root, 'frontend'), uiDir: ui, policy, textsDir: join(root, 'licenses', 'texts') });
  if (problems.length > 0) throw new Error(`the third-party notices are not complete:\n- ${problems.join('\n- ')}`);
  return page(markdownToHtml(text));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const out = resolve(arg('out', 'build/web-notices/index.html'));
  const html = buildWebNotices({ root, ui: resolve(arg('ui', join(root, 'frontend', 'out'))) });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, html);
  console.log(`wrote ${out} (${html.length} bytes)`);
}
