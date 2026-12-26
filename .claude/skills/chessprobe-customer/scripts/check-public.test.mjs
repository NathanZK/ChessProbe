// Run: node --test .claude/skills/chessprobe-customer/scripts/check-public.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'check-public-'));
const database = join(dir, 'student.db');
const db = new DatabaseSync(database);
db.exec(`create table game (platform_game_id text, white_username text, black_username text);
  create table chess_account (username text); create table app_user (email text);
  insert into chess_account values ('Hidden_Owner'); insert into app_user values ('owner@mail.test');
  insert into game values ('https://www.chess.com/game/live/987654321', 'Hidden_Owner', 'Rival-77')`);
db.close();

function check(content) {
  const file = join(dir, 'report.md');
  writeFileSync(file, content);
  const r = spawnSync('node', [join(import.meta.dirname, 'check-public.mjs'), database, file], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr };
}

test('positions and moves from real games pass', () => {
  const r = check('White played 9. Nb3 in rn1qkb1r/1p3pp1/p2pbn2/4p2p/4P3/1NN1BP2/PPP3PP/R2QKB1R w kq - 0 9');
  assert.equal(r.status, 0, r.out);
});

for (const [what, text, reason] of [
  ['own account', 'signed in as hidden_owner', /own account or email/],
  ['email', 'to OWNER@mail.test', /own account or email/],
  ['opponent', 'lost to rival-77.', /someone in the games/],
  ['game id', 'see 987654321?tab=review', /game id/],
  ['profile link', 'https://www.chess.com/member/somebody', /profile or game link/],
  ['a picture', 'PNG\0', /look at it yourself/],
]) {
  test(`stops on ${what}, without repeating it`, () => {
    const r = check(`# Report\n${text}`);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, reason);
    assert.doesNotMatch(r.out, /hidden_owner|rival-77|987654321/i);
  });
}
