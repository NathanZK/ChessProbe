# Operating the desktop app

`scripts/student.mjs` clones the installed `/Applications/ChessProbe.app` into `~/.chessprobe-student`, gives the clone its own name and data directory, and drives its real window. macOS only. It needs `frontend/node_modules` (Playwright) in this checkout or the main one, and `sqlite3`.

Run it from the repository root, one command at a time:

```bash
node .claude/skills/chessprobe-customer/scripts/student.mjs start --db /path/to/chessprobe.db
```

| Command | Does |
|---|---|
| `start --db FILE` | first time: a student with the games in that database. Without `--db`: an empty app |
| `start` | later sessions: the same student. It returns when the window is ready, about 45 s, and prints how much of that was ChessProbe |
| `status` | whether it runs, and its last log lines |
| `do 'await look(); await shot("01-first-screen")'` | acts in the window |
| `engine 'FEN' 18 e2e4` | best three lines, then the move you ask about |
| `stop` | quits the app, keeps the data |

Later sessions use plain `start`: the student's data is kept, so reviews on a later day and progress are real. For a second student set `CHESSPROBE_STUDENT_HOME`, and its own `CHESSPROBE_STUDENT_PORT` to run both. To test another build than the installed one, set `CHESSPROBE_APP` to its `ChessProbe.app` on every command, `engine` included. If `start` prints a WARNING about its port, do as it says: the app would seem to have forgotten the player's place. Do not put a home in Documents or Desktop, where macOS asks permission for the clone. The database given to `--db` is only read.

With no database to start from, ask the user for one, or import an account they name (`start --chesscom https://api.chess.com`).

**First run.** To meet the app as a new player without contacting Chess.com, serve games from a database on this computer, and start an empty second student:

```bash
node .claude/skills/chessprobe-customer/scripts/archive.mjs /path/to/chessprobe.db 25
```

It prints the player's name to type in the app and the address for `start --chesscom`. Run it in the background and stop it at the end. It keeps the newest 25 games per month and speed, so counts will differ from the real account.

## Inside `do`

The code is the body of an async function. Each call reconnects; the app and its page stay as they were.

| Tool | Does |
|---|---|
| `look()` | prints the text and controls inside the window. `[x]` is something to press, `<...>` a field |
| `shot(name)` | saves `evidence/<date>/<name>.png`. Open it with Read: `look()` cannot tell you what is ugly, hidden or badly placed |
| `press(name, n)` | presses the visible button or tab with that name (the exact name if there is one, else a part of it), or says it is disabled. `n` counts from 0. The name can be longer than the text on it: "Next" is `Next Puzzle` |
| `drag(from, to, n)`, `click(from, to, n)` | plays a move the two ways a person can; `n` picks the board, from 0 |
| `board(n)` | the pieces drawn on the board, as the first field of a FEN |
| `note(text)` | adds a line to the notebook |
| `page` | the Playwright page, for typing, selecting, scrolling and waiting. To scroll, first `page.mouse.move(700, 600)`, then `page.mouse.wheel(0, 400)` |

`look()` also prints what a header or dialog covers, so trust the picture when they differ. `engine` needs a full FEN: add the side to move and castling rights to what `board()` gives.

**Links that leave the app**, such as "View game", open Chess.com in the user's own browser, which no setting here prevents. Do not press them unless the user allowed it; write down where they are.

Act through the window. Do not call the app's API or set its state from `page`: a customer cannot, and it hides the very friction you are here to find. Reading the student's own database is fine when you check a number, after you have met it on screen: `sqlite3 -readonly ~/.chessprobe-student/data/chessprobe.db`, while the app is running.

To time a wait, take `Date.now()` before the press, then `page.waitForFunction` for the result, and print what the screen says every few seconds.

A verdict can arrive seconds after the reply it belongs to. Before you write that the app said nothing, look again after 5 s. If `do` cannot connect, the window may be frozen rather than closed: `status` shows whether it still runs, and a freeze is a finding.

## Which tool for what

| Approach | Works for | Does not |
|---|---|---|
| **This script** (Playwright over Chromium's debugging port) | everything inside the window: real mouse and keyboard input, screenshots, the board | native menus, system dialogs, the window frame |
| **Computer use** on "ChessProbe Student" | the menu bar (`app_menu`), native dialogs, a second opinion on what the window looks like | needs the user's approval each session; macOS sometimes refuses to picture the window, and then clicks are refused too |
| Playwright `_electron.launch` | builds made with `npm run package:journeys` (`desktop/` and `frontend/journeys/desktop`, on the `desktop/local-application` branch) | the shipped app: its `EnableNodeCliInspectArguments` fuse is off |

For computer use, request `io.github.nathanzk.chessprobe.student`, never plain "ChessProbe", which is the user's own app.

While the student runs, its debugging port is open to other programs on this computer. It reaches only the copy; `stop` closes it.

A browser pointed at the backend is not the desktop app. If that is all you managed, say so in the report.
