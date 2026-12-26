# Which skill does what

| | `chessprobe-customer` | `chessprobe-low-bandwidth` |
|---|---|---|
| Question | Can an ordinary player discover, understand and use it? | What does it cost that player when they have little to spare, and when do they leave? |
| Who uses the app | the main session, in and out of character | a separate agent that knows only the card and the screen |
| Between sessions | a notebook keeps goals, mistakes and beliefs | nothing but a vague sentence or two: the app must remember |
| Attention | everything on screen, then every area by the end | what was noticed first; areas never reached stay unreached |
| Time | about 40 minutes; waits are timed | 10 to 15 minutes, split into waiting, operating and chess |
| Ends when | the aim and the gaps are covered | the learner has had enough |
| Finds | defects, teaching failures, friction, missing features | effort that a rested player absorbs without noticing |

The customer is already short of time and unsure. What it cannot show is forgetting, not noticing and leaving, because it keeps a notebook, reads the whole screen and is told to cover the gaps.

**Shared, owned by `chessprobe-customer`:** `student.mjs`, `archive.mjs`, isolation, safety limits, evidence folders, labels, kinds, severities, the finding and report formats, the learning principles in `learning.md`, and [data.md](../../chessprobe-customer/references/data.md) with `check-public.mjs`, on copying the user's history and what may be published.

**Only here:** the learner agent, the scenes, handing on a memory, `audit.mjs`, the time split, the rested check and the acceptance criteria.

## Using both

1. Customer first, on a new build. Fix what ends the journey.
2. Then this skill, on the same build, for one or two scenes.
3. A problem the rested check also hits is general: report it once, and look in the customer's report before calling it new.
4. After a fix for a bandwidth finding, repeat that scene. After any other fix, repeat the customer.

Keep separate student homes. The learner never sees either skill's reports. The director may read them after the scene.

## Keeping them from drifting apart

- Link to the shared files; do not copy from them. The card quotes `desktop.md` when it is written, so it follows changes by itself.
- Change how the app is run, isolated or reported in `chessprobe-customer`, then check that this skill still reads correctly. It relies on `CHESSPROBE_STUDENT_HOME`, `CHESSPROBE_STUDENT_PORT`, the "First run" and "Inside `do`" sections of `desktop.md`, and the `game` columns `archive.mjs` reads.
- A behaviour that would help any player belongs there. One that matters only when attention, memory or patience runs out belongs here.

`chessprobe-customer` does not depend on this skill. To remove it, delete `.claude/skills/chessprobe-low-bandwidth`, `.claude/agents/low-bandwidth-learner.md` and their line in `docs/PROJECT_MAP.md`.
