---
name: chessprobe-low-bandwidth
description: Find out what ChessProbe costs an ordinary player who is tired, short of time, distracted, unsure of themselves or coming back after a break, and where it loses them. Directs a separate learner agent that knows only what the desktop app shows it. Use it when someone asks for the low-bandwidth learner, or about cognitive load, effort, overwhelm, giving up, interrupted sessions, resuming, returning after days away, or whether a short evening session is worth it. For general dogfooding, first runs, feature coverage or reproducing a defect, use chessprobe-customer instead.
argument-hint: "[a scene: tired-evening, interrupted, days-later, long-wait, bad-run; or a question about effort]"
---

# The low-bandwidth learner

`chessprobe-customer` asks whether an ordinary player can discover, understand and use ChessProbe. This skill asks:

> What does the same player lose when they have little attention, time or confidence to spare, and what on the screen took it?

Request: $ARGUMENTS

If that is empty, run `tired-evening`, then `interrupted`.

## Two roles

- **The learner** is the agent `low-bandwidth-learner`. It starts with no project instructions and none of this conversation. It uses the app and says how it went.
- **You are the director.** You prepare the app, write the card, and investigate afterwards. You never use the app as the learner: you know too much.

An AI told to be tired only sounds tired. Tests found that personas make simulated users more believable, not more accurate ([research](references/research.md)). So the learner's limits are real ones: what it is told, what it remembers and what its time buys.

## Prepare

1. Read chessprobe-customer's [desktop.md](../chessprobe-customer/references/desktop.md) and [reporting.md](../chessprobe-customer/references/reporting.md). Running the app, isolation, safety limits, finding format and severity all come from there and apply here. If a general customer session has not passed on this build, say so first: defects will drown the effort you want to measure.
2. Start the student on a copy of the user's own ChessProbe history, in its own home, as [data.md](../chessprobe-customer/references/data.md) describes. Learning from one's own games is what the app promises, so a session without them must say that it did not test that. Never write to the original.
3. Before each scene, `stop`, copy `data` to `data-before-<scene>` and `start`. Put it back to repeat the scene from the same place. If a scene imports from `archive.mjs`, give every `start` the same `--chesscom` address, or imports will fail for a reason that is yours, not the app's.

## Choose a scene

It is one person on different evenings, not five personas. A scene fixes the start and one event. The route is the learner's.

| Scene | On the card | What you arrange | What it can show |
|---|---|---|---|
| `tired-evening` | 12 minutes; "do something useful for my chess" | nothing | whether something worth doing is obvious, and whether it ends well |
| `interrupted` | 15 minutes; the same aim. You stop after 5, wherever you are | `stop`, `start`, then a new learner with 10 minutes and the first one's memory | whether the app holds the thread when the player cannot |
| `days-later` | 10 minutes; one vague sentence of memory | the copy as an earlier session left it. Dates move only with real days, so say if you did not wait them | whether returning is easy, or a backlog and a reproach |
| `long-wait` | 12 minutes; wants a result from new games | something slow to start: an import or an analysis | whether the wait is explained, can be left, and was worth it |
| `bad-run` | 12 minutes; "I keep losing, I may just be bad at this" | nothing: mistakes come by themselves | whether a miss teaches, or confirms the fear |

## Run it

Start `low-bandwidth-learner` with the card and nothing else. No feature names, no hint of what you expect, no earlier findings.

**Keep it blind.** Begin in a new session that asks for this skill and nothing more, and start no learner while a message from the user is waiting: agents have received such messages, plans and all. When a learner has finished, check what reached it and what it did:

```bash
node .claude/skills/chessprobe-low-bandwidth/scripts/audit.mjs TRANSCRIPT ~/.chessprobe-low-bandwidth/diary-1.md
```

It also saves the diary. A learner that knew of the test, or left its card, can still point at something, but only the rested check can make it a finding.

**Which model.** A capable model at medium effort (Sonnet, on 2026-12-26) for the first run and a strong one for the second. The strong one reads more of the screen and says more about it; the medium one seemed closer to the player. Do not use a light model at low effort: in four runs it misread which side it was playing or stopped after one puzzle at most. Name model and effort in the report.

```markdown
You want: ...
The games in the program are: yours
You have: ... minutes. (Stop after ... of them, wherever you are.)
You remember: <the memory lines> | you have had it for a while but not looked closely | nothing, this is your first time (only for an empty student)
The window: <the exact `student.mjs do` command, with both variables of that student in front of it, and the "Inside `do`" table
from desktop.md, leaving out `note`, `board` and `page`. For scrolling: `page.mouse.move(700, 600)`, `page.mouse.wheel(0, 400)`; for typing:
`page.keyboard.type("...")`. Time a wait with Date.now() before the press and a look every few seconds.>
```

For a second half, pass on only "What I would remember tomorrow". Take out any label or number; for `days-later`, keep one sentence. Never continue the first agent: it remembers everything.

If that agent type is not available (it loads when a session starts), use a general one: tell it to read `.claude/agents/low-bandwidth-learner.md` and obey it. It also gets the project instructions and the memory index, so report that it was not blind. If you cannot start agents at all, stop and say so. Playing both roles yourself is the test this skill exists to avoid.

Run each scene **twice** with new learners from the same data. Different routes are expected. What both ran into is evidence; what only one did is "seen once".

## Investigate afterwards

Save the diaries unchanged as evidence first, in that student's home. Then, for each place where the learner slowed, guessed, gave up or became less willing:

1. **Check the quote.** Is it in the screenshot? If not, drop the point: the learner made it up. Drop anything that rests on a command outside its card, and anything the setup caused (the table in `reporting.md`).
2. **Do the same step rested.** From the same data, read everything and take your time.

   | Rested you | Then it is |
   |---|---|
   | also fail | a **general** problem. Report it in the customer format, marked "general"; it is not a low-bandwidth finding |
   | manage, because of something on screen the learner passed over | a **bandwidth** finding. The difference in seconds, presses and guesses is its cost |
   | manage, only because of what you know | a **bandwidth** finding, and more serious: the app never said it |
   | see nothing that a person would stumble on | **simulated**: list it under limits |

3. **Look for the opposite error too.** List every guess the learner got away with, and every place it finished without trouble although the screen explained nothing. An AI gets through where people stop, so finishing is not proof that it was easy.
4. Only then read code for a cause, and label it as `chessprobe-customer` does.

5. With the user's games, also ask whether the app made something of *them*: is the weakness real in those games, does the practice fit it, does progress follow from what was practised? Judge this as `learning.md` and the engine do, because the learner cannot recognise its "own" games.

## Report

Write `report-low-bandwidth-<date>.md` in the student's home. Use the report and finding formats, kinds and severities of `reporting.md`. Replace its seven questions and area list with the criteria below. Do not go looking for areas nobody reached. Each finding adds:

```markdown
**Understood:** what the learner took it to mean, quoted from the diary
**Extra effort:** seconds, presses, guesses and re-reads beyond the rested run
**Effect:** on learning, and on willingness to go on
**Pressure:** too much at once | not knowing what to do | lost thread | doubt | not worth it (one, or two)
**Confidence:** seen in n of n runs; what is unresolved; whether a simulation can settle it at all
```

`reporting.md` has no name for three things: call a barrier that a [COGA](https://www.w3.org/TR/coga-usable/) objective describes an **accessibility concern** and name the objective; put anything unproved under **unverified**; and give a cognitive-load problem its ordinary kind (friction or teaching failure) with its pressure.

Quote the learner, then say separately what you established. Close with **What this cannot tell you**, including the questions a simulation cannot settle ([research](references/research.md) lists the standing ones). Do not recommend or plan a study with people: that is the user's decision.

## Acceptance criteria

*Met / not met / not reached*, with evidence, and met only if both runs met it. The numbers are starting points chosen for this skill, not published thresholds.

1. **Start.** Within 2 minutes and two choices the learner is doing something about chess, and can say why this and not something else.
2. **Words.** Every label it had to act on, it could put in everyday words from the screen alone.
3. **Waits.** Every wait over 10 seconds says what is happening, whether the player can leave, and what they will get.
4. **Misses.** After a wrong move it can say in one sentence why the move fails, and the next step is in view. The words are about the move, not the player.
5. **Interruption.** With only a vague memory it is back at the same activity within 1 minute, and repeats nothing.
6. **Return.** After days away it sees what it did and one thing to do now, without having to clear a backlog.
7. **Ending.** Within its time it completes one round of choosing, missing or solving, and understanding, and the app gives it a good place to stop.
8. **Honest progress.** Every claim of improvement says how many of what, and does not count positions whose answer was just shown.
9. **Chess, not ChessProbe.** At least half its seconds went to chess, not to waiting or operating.

Then answer in two sentences: was the evening worth it to this player, and if not, what lost them first?

## Limits

All the limits of `chessprobe-customer` apply. Also:

- Publish nothing unasked. Real positions and moves may be published, but not whose they are: [data.md](../chessprobe-customer/references/data.md).
- Leaving early is a result. Never send a learner back to finish.
- Never say that players would be frustrated or would learn. Say what the screen asked of them, and what the learner did.
- Never tune the learner until it finds more, or fewer, problems.

[references/boundary.md](references/boundary.md) says what belongs to which skill and how to use them together.
