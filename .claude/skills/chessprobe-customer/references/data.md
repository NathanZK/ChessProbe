# The user's own games: copy, isolate, anonymise

ChessProbe promises to learn from a player's own games, so `chessprobe-customer` and `chessprobe-low-bandwidth` both test it on the user's real history. Other games test another player. The history is copied, never touched, and what is published does not say whose it is.

Commands run from the repository root. Set the variables on every command, because they do not carry over.

## The copy

```bash
SOURCE="$HOME/Library/Application Support/ChessProbe/chessprobe.db"
export CHESSPROBE_STUDENT_HOME=~/.chessprobe-student CHESSPROBE_STUDENT_PORT=9333   # another home and port for each further student
mkdir -p -m 700 "$CHESSPROBE_STUDENT_HOME" && shasum "$SOURCE"
node .claude/skills/chessprobe-customer/scripts/student.mjs start --db "$SOURCE" && shasum "$SOURCE"
```

If the sums differ and the user's ChessProbe was closed, stop and tell the user. If it was open, it may have written the change itself.

**Copied:** one file, `chessprobe.db`, whole: games with their PGN and player names, positions, engine results, weaknesses, practice and progress, and also the account's email address, password hash and session records. Settings, logs, browser storage and backups are not copied.

**Where:** `data/chessprobe.db` in the student's home, which only the user's account can open. Screenshots, diaries and reports stay in the same home. Deleting that folder removes everything.

**What keeps it apart:** `student.mjs` reads the original through SQLite's backup, opened read-only. It runs a renamed copy of the app whose data folder is fixed inside it, so migrations and practice change only the copy. It refuses a home inside `~/Library` and a second `--db` over an existing copy, and it does not contact Chess.com unless told to.

**An import with the user's games:** serve a copy with `archive.mjs`, never the original, and start with `--chesscom` and the address it prints.

## What may be published

Publishing still needs the user's request. Then:

| | |
|---|---|
| Fine | positions, moves, evaluations and screenshots from real games, when they help to show the problem |
| Remove | the user's name and email, opponents' names, game ids, profile and game links, and anything else that points to a person |
| Avoid | a whole game, or its date: the moves can be looked up and lead back to the account. Quote the position, or the few moves that matter |

A synthetic reproduction is optional. Build one when it makes the problem smaller or easier to repeat, and say which of the two the evidence is.

```bash
node .claude/skills/chessprobe-customer/scripts/check-public.mjs ~/.chessprobe-student/data/chessprobe.db FILE...
```

This stops on names, email, game ids and links in text. It cannot read pictures: the app shows the account name at the top right of every screen and players' names beside a game, so crop or cover them and look at each picture yourself.
