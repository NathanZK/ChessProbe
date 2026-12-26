# From something that bothered you to a finding

## What kind is it?

Ask in this order and stop at the first yes.

1. **Defect:** it contradicts itself, chess, or its own words. Another screen disagrees, the engine disagrees by a wide margin, a control does nothing, data is missing. Someone who likes the design would still call it wrong.
2. **Teaching failure:** it works as built, and the player cannot learn from it: the answer is given away, a bad move goes unexplained, there is no way to retry, the next step is missing, the exercise does not match the weakness. It counts as much as a defect. Name the question or principle it fails.
3. **Friction:** it works and it teaches, but costs time, patience or a wrong turn. Say how much: seconds, presses, wrong screens.
4. **Trade-off:** you can state a good reason for it. Give the reason and the cost, and leave the choice to the owner.
5. **Preference:** only "I would like it better". One line, at the end.

A finding needs a second, independent occurrence or an exact repeat. Seen once and not again: list it as "seen once". Your own slip (a misread board, a wrong selector, a press before the page was ready) is not a finding, so rule that out first.

**Rule out the setup as well.** These looked like defects of the app and were not:

| It seemed that | Because | Check |
|---|---|---|
| the app forgot the player's place after a restart | another ChessProbe held its port, so it opened without its saved state | `start` printed no WARNING; repeat with one app running |
| Progress counted practice that never happened | the copy already held practice by its owner | what the copy held before you began |
| a button did nothing | the code pressed another element, or the board was read from the wrong side | the screenshot after the press |
| a wait was long | other work on the computer | time it again when it is quiet |

## Severity

How often a player meets it, how hard it is to get past, and whether it keeps happening.

| | |
|---|---|
| **S1** | teaches something false, loses work, or ends the journey |
| **S2** | an important part of the journey fails or misleads; the way round is not obvious |
| **S3** | slows or confuses; the player gets past it |
| **S4** | cosmetic |

One reviewer's severities are rough. Give the reason, so the owner can re-rate.

## Finding format

```markdown
### <n>. <what the player experiences, in one sentence>  (S?, defect | teaching failure | friction | trade-off)
**Wanted:** ...
**Steps:** from a named starting screen, numbered, exact enough to repeat
**Expected / Observed:** ... (screenshot or quoted text)
**Checked:** what you did to disprove it; Engine line if chess is involved; how many times seen
**Cost to the player:** ...
**Suspected cause:** optional, labelled, with file and line if you looked
**Direction:** optional, one line. Not a design.
```

## The player's seven questions

Answer each: *clearly / only by digging / not at all / wrongly*, with where you looked.

1. Where am I in my improvement?
2. What have I learned from my games?
3. What are my most important weaknesses?
4. Which one should I work on first?
5. Why is this the right exercise for it?
6. What do I do when I finish it?
7. Am I getting better, and what shows it?

## Areas to have visited by the end

Import and first result · my games and one game's review · weaknesses and the positions under them · similar positions · solving, failing and retrying a puzzle · analysing a line · challenge mode · blindfold · coming back to an old mistake · progress · what happens after closing and reopening the app.

## Report

```markdown
# ChessProbe as a customer: <date>
**Answer:** did the player end up understanding more and knowing what to do next? Two or three sentences.
**Session:** build, data (what, how many games), minutes, how the app was operated, what was directed rather than found.
**What worked**
**Findings** by severity, each in the format above
**The seven questions** as a table
**Waits** as a table: what, how long, what the screen said, worth it?
**Known problems asked about** reproduced / not reproduced / not testable, with evidence
**Seen once, trade-offs, preferences** one line each
**Not covered** and why
```
