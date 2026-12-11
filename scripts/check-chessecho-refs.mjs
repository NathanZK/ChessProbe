// Fails when a tracked file mentions "chessecho" outside .chessecho-allowlist. Run: node scripts/check-chessecho-refs.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const rules = readFileSync('.chessecho-allowlist', 'utf8').split('\n')
  .filter((l) => l && !l.startsWith('#')).map((l) => l.split('\t'));
const paths = rules.filter((r) => r[0] === 'path').map((r) => r[1]);
const lines = rules.filter((r) => r[0] === 'line').map((r) => new RegExp(r[1]));

let hits = [];
try {
  hits = execFileSync('git', ['grep', '-n', '-I', '-i', 'chessecho'], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter(Boolean);
} catch { /* exit 1 = no matches */ }

const bad = hits.filter((h) => {
  const [file, , ...rest] = h.split(':');
  return !paths.some((p) => file.startsWith(p)) && !lines.some((re) => re.test(rest.join(':')));
});
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
console.log(`ok: ${hits.length} chessecho references, all allow-listed`);
