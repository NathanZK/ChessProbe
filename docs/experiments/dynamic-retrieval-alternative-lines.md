# Dynamic Retrieval: Alternative Engine Lines and Unfinished Lines

Experiment record for #816: is it worth adding tokens from alternative engine lines to dynamic similar-position search?
Data, answer key and metrics are those of the [recorded baseline](dynamic-retrieval-baseline.md) (#823), unchanged.
"Before" is the search with [`MaterialPreference`](dynamic-retrieval-material-preference.md), which stays as it is.

## Outcome

- **Alternative lines: not adopted.** They help, but at weight 0.1 they gain less than the +2 pp set beforehand, at 0.25 they
  lose motif matches, and either way they need about four times today's engine work and 86 % more index entries.
- **Unfinished query lines: adopted.** About 4 % of positions (6 % of the frozen queries) have a line whose forcing part the
  engine did not finish. They gave no tokens, so the search returned nothing. `DynamicQueryResolver` now uses the line as far
  as it goes. The moves were already computed and stored, so this costs nothing, and no other query changes.

Frozen 250 queries, N = 100 (production's budget):

| | Main before | Main after | Second before | Second after |
|---|---:|---:|---:|---:|
| TargetRecall@10 | 12.36 % | **13.44 %** (+1.08 pp) | 18.72 % | **20.40 %** (+1.68 pp) |
| MRR@1 | 0.0184 | 0.0187 | 0.0307 | 0.0329 |
| MAP@100 | 0.0158 | 0.0171 | 0.0298 | 0.0336 |
| Swap lift@100 | 11.24 pp | 12.25 pp | 16.51 pp | 18.06 pp |
| Queries that return nothing | 15 | 0 | 14 | 0 |
| Queries better / worse | | 9 / 0 | | 13 / 0 |

Swap lift is defined in the material-preference record. Here a query is compared with all other queries, there only with those
of the same side to move, so the figures here are higher.

Over the 9,750 other main positions the gain is +0.70 pp recall [0.60, 0.81], +0.0013 MRR [0.0007, 0.0019] and +0.0010 MAP
[0.0007, 0.0012] (paired, bootstrap 95 %). The motif figures (#607) do not change: no motif query has an unfinished line.

Reproducibility digests after the change: main `5d9c9621eceec347353e4a6cbd5013b1de1d558895c9a6a717d03cfb3d38c253`,
second `1cf0033e0ba5cb0a763d9e26b108c643f2fbc3cb3ea56c5aa60794c60f3b0289`.

## Alternative lines

**Setup.** A depth-10 MultiPV 3 search of every position, each line continued through its forcing moves as production does.
The stored line keeps weight 1. The alternatives are the two lines whose first move differs from it, scored as a second BM25F
field (own length normalisation, `b` 0.75); a query term found only in alternatives gets the field's weight.

The table is the single look at main. All rows but the first two also use unfinished query lines. Recall is TargetRecall@10 at
N = 100; intervals are over the 9,750 other positions.

| | Recall, frozen | Recall gain, other positions | MRR gain, other positions | Motif matches in first 10 / 50 / 100 |
|---|---:|---:|---:|---:|
| Before | 12.36 % | | | 134 / 348 / 443 |
| Unfinished query lines only (adopted) | 13.44 % | +0.70 [0.60, 0.81] | +0.0013 [0.0007, 0.0019] | 134 / 348 / 443 |
| Alternatives, weight 0.1 (candidate) | 14.16 % | +1.59 [1.43, 1.74] | +0.0010 [−0.0004, 0.0025] | 150 / 378 / 458 |
| Alternatives, weight 0.25 | 14.60 % | +2.30 [2.10, 2.48] | +0.0014 [−0.0004, 0.0033] | 147 / 351 / 437 |
| All three MultiPV lines, weight 0.25 | 15.88 % | +2.98 [2.78, 3.17] | +0.0032 [0.0013, 0.0051] | 148 / 350 / 431 |
| MultiPV 3 replaces the stored line, weight 0.25 | 15.56 % | +2.64 [2.35, 2.92] | +0.0017 [−0.0010, 0.0043] | 143 / 343 / 430 |
| Control: only the *best* MultiPV line, weight 0.25 | 14.80 % | +1.82 [1.66, 1.98] | +0.0033 [0.0022, 0.0044] | 138 / 352 / 436 |
| Control: depth 12, one line, no alternatives | 14.96 % | +2.25 [1.98, 2.53] | +0.0059 [0.0036, 0.0082] | 131 / 332 / 427 |

Over the free fix for unfinished lines, the alternatives add +0.89 pp [0.76, 0.99] at weight 0.1 and +1.60 pp [1.43, 1.75] at
0.25, and no measurable MRR.

**What the gain is made of.**

- Part of it is the queries that returned nothing, which the free fix also answers.
- A second search's opinion of the *best* line, with no alternative move at all, gains +1.82 pp recall, between the two
  weights of the alternatives, and more MRR. Much of the recall gain is therefore a second sample of a noisy line.
- What only alternatives bring is the first motif match: it comes first for 21 (weight 0.1) or 23 (0.25) of 32 puzzles
  instead of 13. Users would rarely see this: the matches are ranked again by a depth-16 search, so what counts is which
  positions reach the first 100, and there weight 0.1 adds 15 of 640 matches and weight 0.25 loses 6.

## Cost per position

| | Search nodes (nominal + forcing) | Added nodes | Added time in production |
|---|---:|---:|---:|
| Today: depth 10, one line | 7,200 + 2,500 | | |
| Alternatives | + 25,600 + 4,900 | + 30,500 (4.1 times today's) | ≈ 420 ms (today ≈ 260 ms) |
| Depth 12, one line, instead of depth 10 | 18,700 + 2,500 | + 11,500 (2.2 times today's) | ≈ 25 ms |

- Nodes are exact averages over main; second is within 2 %. Times are medians of 40 main positions on an Apple laptop that was
  also doing other work, so read them as rough. Production starts one engine process per search and starting it takes about
  120 ms, so three more searches cost far more than one deeper one.
- Storage: two more lines of 91 characters together, next to 44 for the stored line, and 86 % more index entries. With
  depth 12 the stored line grows to 54 characters and the index by 15 %.
- Either would change the continuation configuration hash, so every stored line would be computed again.

## Tuning

Second corpus, the 4,750 positions outside its frozen queries; before: recall 19.06 %, MRR 0.0327, motif 134 / 348 / 443.
Unfinished lines give no tokens in this table.

| Alternatives | Recall | MRR | Motif matches in first 10 / 50 / 100 |
|---|---:|---:|---:|
| Weight 0.1 | 21.30 % | 0.0351 | 150 / 378 / 458 |
| Weight 0.25 | 22.12 % | 0.0359 | 147 / 351 / 437 |
| Weight 0.5 | 22.12 % | 0.0339 | 131 / 332 / 418 |
| Weight 1 | 20.82 % | 0.0264 | 89 / 265 / 385 |
| 0.25, in the corpus only | 20.30 % | 0.0306 | 144 / 381 / 460 |
| 0.25, in the query only | 20.85 % | 0.0344 | 121 / 328 / 425 |
| 0.25, strongest line instead of the sum | 22.05 % | 0.0355 | 142 / 354 / 443 |
| 0.25, weighted 1 / rank | 21.89 % | 0.0349 | 148 / 362 / 449 |
| 0.25, exponential in evaluation loss (λ 1, 2) | 21.67, 21.39 % | 0.0326, 0.0320 | 150 / 365 / 448, 147 / 366 / 450 |
| 0.25, linear in evaluation loss (λ 0.5, 1) | 21.45, 21.00 % | 0.0319, 0.0311 | 136 / 353 / 447, 134 / 349 / 443 |
| 0.25, only lines within 0.25, 0.5, 2 pawns | 20.35, 20.61, 21.70 % | 0.0308, 0.0297, 0.0321 | 134 / 349 / 445, 134 / 349 / 445, 135 / 350 / 446 |

Weighting by evaluation loss, #816's main hypothesis, gives less recall and MRR than a plain weight in every form tried: the
lines it discards carry signal. Quadratic and soft-threshold decay were not tried, as they lie between the forms above.

Unfinished lines, same queries:

| | Recall | MRR | Motif matches in first 10 / 50 / 100 |
|---|---:|---:|---:|
| Query only (adopted) | 20.11 % | 0.0345 | 134 / 348 / 443 |
| Query and corpus | 20.69 % | 0.0343 | 127 / 340 / 424 |
| Query only, without the forcing part | 20.10 % | 0.0344 | 134 / 348 / 443 |

In the corpus they push out same-motif matches, so an unfinished line is still no candidate.

## Gates

Written down before any score was seen; the weight-0.1 candidate was named after tuning and before main was scored:

1. at least +2 pp recall@100 on main's frozen queries, and an interval over the other positions above 0;
2. MRR@1 (up to noise) and swap lift@100 not lower over the other positions;
3. motif matches in the first 10, 50 and 100 not below today's;
4. no cheaper way to the same gain by searching one line deeper.

For unfinished lines, "recall not lower" replaced the +2 pp in gate 1. They pass all of them.
Alternatives at weight 0.1 miss gates 1 (+1.80 pp) and 4; at 0.25 they miss 3 (443 → 437) and 4. Gate 4 is weak evidence: the
cheaper way, depth 12, loses motif matches itself (443 → 427) and would fail gate 3. Gates 1 and 3 and the cost decide.

## Limits

- The answer key is a depth-16 line, so it favours anything closer to such a line, depth 12 above all. The motif pools are the
  only judge without that bias, and there depth 12 loses matches (443 → 427). This record is no case for depth 12.
- The 32 motif queries draw their pools from the same 220 puzzles, so they are not independent.
- Not tried: MultiPV 2, other depths, shared-motif fields and pairwise reranking (#816 stages 2 to 4).
- Lines came from a local Stockfish 19 build with the recorded `bench`, in long-lived processes with `ucinewgame` between
  searches. They reproduce both recorded material-preference digests exactly.
