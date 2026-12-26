# What the research supports

Checked on 2026-12-26, mostly from abstracts. **Established**: reviews or large studies. **Some**: a few studies, or another field. **Ours**: a design choice or a guess.

## Nine dimensions, five pressures

The nine proposed dimensions describe one person's states and their causes, not nine kinds of user. Several name the same thing at different moments, so findings use five:

| Pressure | Covers | What the evidence says | In the skill |
|---|---|---|---|
| **Too much at once** | cognitive overload; part of mental exhaustion | Established: working memory holds [three to five items](https://doi.org/10.1017/s0140525x01003922), and [new material](https://doi.org/10.1007/s10648-019-09465-5) must pass through it. Some: [79% of test users scanned a new page](https://www.nngroup.com/articles/how-users-read-on-the-web/) (1997) | notice three or four things, then act |
| **Not knowing what to do** | uncertainty; low technical confidence | Contested: more options have [almost no average effect](https://doi.org/10.1086/651235), but do harm when the choice is [complex, preferences are unclear and the aim is little effort](https://doi.org/10.1016/j.jcps.2014.08.002), which is this player. Some: [belief in one's computer skill](https://doi.org/10.2307/249688) shapes use | first plausible option; unknown words stay unknown |
| **Lost thread** | interrupted attention | Some: suspended goals fade and [need cues to come back](https://doi.org/10.1207/s15516709cog2601_2). Interrupted people may finish [just as well, but with more stress](https://doi.org/10.1145/1357054.1357072), so finishing does not show it was easy | a new agent with a vague memory |
| **Doubt** | low learning confidence; distrust | Established: over a third of [feedback interventions made performance worse](https://doi.org/10.1037/0033-2909.119.2.254), more so as attention moves from the task to the self. Some: people [learn less from their own failure](https://doi.org/10.1177/0956797619881133) than from success, and [lose trust in an algorithm quickly](https://doi.org/10.1037/xge0000033) after seeing it err | `bad-run`; criterion 4 |
| **Not worth it** | exhaustion, frustration, impatience, declining motivation | Some: effort behaves like [a running judgement of cost and benefit](https://doi.org/10.1017/s0140525x12003196). Frustrating events took [over a third of computer time](https://doi.org/10.1207/s15327590ijhc1703_3) in one 2004 study. [Dropping out is normal](https://doi.org/10.2196/jmir.7.1.e11) in self-help software. Competence and autonomy [support motivation](https://doi.org/10.1037/0003-066x.55.1.68) | "is this still worth it?"; leaving is a result |

They reinforce each other: not knowing what to do costs time, a wait then feels worse, and one unexplained miss ends the evening. That chain is ours, and it is why scenes are evenings, not pressures.

**What we changed from the brief**

- *No battery that drains with each decision.* Two large replications found [almost](https://doi.org/10.1177/1745691616652873) [no](https://doi.org/10.1177/0956797621989733) general loss of self-control after effort, and a large field study found [no decision fatigue](https://doi.org/10.1038/s44271-025-00207-8). Being tired is real, but the learner's willingness moves with what the screen gives and takes.
- *Fewer choices is not always better.* Count choices the player had no basis for, not all choices.
- *Easy is not the aim.* Learners [feel they learn less](https://doi.org/10.1073/pnas.1821936116) from active work that teaches more, and [misjudge their own learning](https://doi.org/10.1146/annurev-psych-113011-143823). Effort spent on the chess is wanted; effort spent on the program is not. Never report a hard puzzle as load.
- *The name.* "Low-bandwidth" describes the evening, not the person. The product should never use it for a player.

Waiting: about [10 seconds](https://www.nngroup.com/articles/response-times-3-important-limits/) is the usual limit for keeping attention, and people accept waits better when they [see the work being done](https://doi.org/10.1287/mnsc.1110.1376). Reading at 4 words a second follows the [average of about 240 a minute](https://doi.org/10.1016/j.jml.2019.104047). Five seconds per press and the puzzle times are ours. For cognitive accessibility the reference is W3C's [COGA note](https://www.w3.org/TR/coga-usable/): a tired evening overlaps with those needs but does not represent disabled people.

## What an AI learner gets wrong

| Distortion | Evidence | What the skill does | What remains |
|---|---|---|---|
| Too patient and agreeable | 31 simulators against 451 people: [too cooperative, too uniform, no realistic frustration](https://arxiv.org/abs/2603.11245) | time limit, one retry, leaving allowed | still likely to stay longer than people |
| Too able | in walkthroughs, models [finished more, by better routes, and saw fewer failure points](https://arxiv.org/abs/2512.03568) | lists its guesses; the director questions smooth passages | under-reports difficulty |
| A persona adds belief, not accuracy | [3,431 first clicks](https://arxiv.org/abs/2605.18302): personas did not bring models closer to people | limits information, memory and time instead of prescribing mood | where it clicks is not where people click |
| Invents problems | an AI review matched [21% of experts' issues and added false ones](https://arxiv.org/abs/2506.16345); [another found more than experts did](https://arxiv.org/abs/2507.02306) | quote or no change; rested check; two runs | two runs of one model share its habits |
| Knows chess and software words | ours | unknown words stay unknown | cannot unlearn them; it may understand too much |
| Forgets too cleanly | ours | the director asks whether a person who recognised the screen would also be lost | people recognise what they cannot recall |
| Does not know "its" games | ours | the director judges whether weaknesses fit the games | a real player remembers some games, and cares which ones are shown |
| Has nothing at stake | [NN/g](https://www.nngroup.com/articles/synthetic-users/): shallow, too favourable | reports what the screen asked, not feelings | shame, boredom, pride and relief are missing |

The memory barrier is a rule, not a lock. The learner gets no project instructions, but it does get recent commit titles from Git and could open files. The director checks its commands.

## Why the user's own games

Ours, from what the product promises: whether a weakness is real, recurring and worth practising can only be judged against a real history. Invented games contain the mistakes we thought of, and a stranger's games test another player. But one history is one player: it can show that something fails, not how often it fails for others.

**A simulation can show:** what the screen says or leaves out, what must be remembered, how many steps and seconds something takes, whether state survives, whether a miss is explained.

**A simulation cannot settle:** whether a person would leave, how it feels to fail here, what catches the eye, whether they come back next week, whether the thresholds are right, and whether anyone plays better. These depend on feeling, perception and learning over time, which the learner does not have, so feedback from real players would eventually be worth more than another simulated run. That is a limit on what a report may claim, not a step this skill requires or plans.

## What the first validation changed

On 2026-12-26 both skills ran on one packaged build with one player's games, at three strengths each: Opus at high effort, Sonnet at medium, Haiku at low. One session per cell for the customer and two evenings for the learner, so this is a trial, not a measurement.

- **The setup can invent a finding.** Two learners lost their place after a restart. The students had been sharing a port; with one each, the place was kept. Hence the port in `student.mjs` and the table of setup causes in `reporting.md`.
- **Strong models find more, and weaker ones notice different things.** The light model noticed a cost that the others had passed over. But most of what it alone reported was its own misreading.
- **Agents were less blind than intended.** Hence `audit.mjs`.
