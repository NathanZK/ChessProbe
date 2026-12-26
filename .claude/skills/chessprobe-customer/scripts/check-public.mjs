#!/usr/bin/env node
// Looks for whose games these are in files meant for publication: names, email, game ids, profile links. Exit 1 = do not publish.
// Positions and moves may be published. It cannot read pictures: the app shows the account name at the top right.
// Usage: check-public.mjs STUDENT.db FILE...
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const [database, ...files] = process.argv.slice(2);
if (!files.length) throw new Error('usage: check-public.mjs STUDENT.db FILE...');
if (realpathSync(database).startsWith(join(homedir(), 'Library') + sep)) throw new Error("use the student's copy, not the original database");
const db = new DatabaseSync(`file:${encodeURI(realpathSync(database))}?${existsSync(`${database}-wal`) ? 'mode=ro' : 'immutable=1'}`, { readOnly: true });

const lower = (values) => new Set(values.filter(Boolean).map((v) => String(v).toLowerCase()));
const games = db.prepare('select platform_game_id id, white_username white, black_username black from game').all();
if (!games.length) throw new Error('this database holds no games, so there is nothing to check against');
const own = lower([...db.prepare('select username v from chess_account').all(), ...db.prepare('select email v from app_user').all()].map((r) => r.v));
const names = lower(games.flatMap((g) => [g.white, g.black]));
const ids = lower(games.map((g) => String(g.id).split('/').at(-1)));

let bad = false;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const found = [];
  if (text.includes('\0')) found.push('not text: look at it yourself, and crop or cover every name');
  else text.toLowerCase().split('\n').forEach((row, i) => {
    const words = row.match(/[\w-]+/g) ?? [];
    // Says which kind of trace is where, never the trace: this output may be copied too.
    const at = (kind) => found.push(`line ${i + 1}: ${kind}`);
    if ([...own].some((v) => row.includes(v))) at("the player's own account or email");
    if (words.some((w) => names.has(w))) at('the name of someone in the games');
    if (words.some((w) => ids.has(w)) || /chess\.com\/(?:member|game|live|analysis|pub\/player)\//.test(row)) at('a game id or a profile or game link');
  });
  bad ||= found.length > 0;
  console.log(`${found.length ? 'STOP ' : 'clear'} ${file}${found.map((f) => `\n      ${f}`).join('')}`);
}
process.exitCode = bad ? 1 : 0;
