// Loads a built or deployed site and fails when a page or an asset it references returns an error (#986).
// Usage: node scripts/verify-site.mjs --url=https://host/Repo/            (a deployed site)
//        node scripts/verify-site.mjs --dir=build/_site --base=/Repo      (a build, served locally under /Repo)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PAGES = ['', 'demo/', 'third-party-notices/'];

// shortcut: regex scan of href/src on the root and demo pages only; CSS url(), srcset and other pages are not followed. Upgrade if a miss ships.
export function referencedUrls(html, pageUrl) {
  const found = new Set();
  for (const [, , value] of html.matchAll(/\b(href|src)=["']([^"'#]+)/g)) {
    if (/^(mailto:|tel:|data:|javascript:)/.test(value)) continue;
    const url = new URL(value, pageUrl);
    if (url.origin === new URL(pageUrl).origin) found.add(url.href);
  }
  return [...found];
}

export async function verify(root) {
  root = root.endsWith('/') ? root : `${root}/`;
  const failures = [];
  const checked = new Set();
  const get = async (url) => {
    try {
      return await fetch(url);
    } catch (e) {
      return { ok: false, status: e.message };
    }
  };
  for (const page of PAGES) {
    const pageUrl = new URL(page, root).href;
    const res = await get(pageUrl);
    if (!res.ok) {
      failures.push(`${res.status} ${pageUrl}`);
      continue;
    }
    for (const url of referencedUrls(await res.text(), pageUrl)) {
      if (checked.has(url)) continue;
      checked.add(url);
      const r = await get(url);
      if (!r.ok) failures.push(`${r.status} ${url} (referenced by ${pageUrl})`);
    }
  }
  return { failures, checked: checked.size };
}

// Serves dir under base the way GitHub Pages does: /x, /x.html and /x/index.html.
export function serve(dir, base) {
  const server = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const rel = p.startsWith(base + '/') || p === base ? p.slice(base.length) : null;
    const file =
      rel !== null &&
      [rel, `${rel}.html`, path.join(rel, 'index.html')]
        .map((r) => path.join(dir, r))
        .find((f) => f.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile());
    if (!file) return res.writeHead(404).end();
    res.writeHead(200).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  let server;
  let root = arg('url');
  if (!root) {
    const base = arg('base') ?? '';
    server = await serve(path.resolve(arg('dir')), base);
    root = `http://127.0.0.1:${server.address().port}${base}/`;
  }
  const { failures, checked } = await verify(root);
  server?.close();
  if (failures.length) {
    console.error(`::error title=Site failed to load::${failures.length} request(s) failed under ${root}`);
    failures.forEach((f) => console.error(f));
    process.exit(1);
  }
  console.log(`${root}: ${checked} referenced files loaded.`);
}
