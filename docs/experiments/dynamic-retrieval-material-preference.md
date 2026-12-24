# Dynamic Retrieval: Material Preference

Experiment record for `MaterialPreference`, the step added after `DynamicInvertedIndex` in dynamic similar-position search.
Data, answer key and metrics are those of the [recorded baseline](dynamic-retrieval-baseline.md) (#823), unchanged.

## Outcome

The first 40 candidates are still plain BM25. After that, a candidate ranks by its share of the best BM25 score, less 0.03
per pawn of material difference from the query (Q 9, R 5, B 3, N 3, P 1, own and enemy pieces counted apart).

Frozen 250 queries, N = 100 (production's budget):

| | Main before | Main after | Second before | Second after |
|---|---:|---:|---:|---:|
| TargetRecall@10 | 9.64 % | **12.36 %** (+2.72 pp, +28 %) | 15.44 % | **18.72 %** (+3.28 pp, +21 %) |
| MRR@1 | 0.0179 | 0.0184 (within noise) | 0.0299 | 0.0307 |
| MAP@100 | 0.0144 | 0.0158 | 0.0280 | 0.0298 |
| Swap lift@100 (below) | 7.35 pp | 10.13 pp | 10.97 pp | 14.27 pp |
| Queries better / worse | | 68 / 26 | | 84 / 41 |
| Postings read per query | 64,774 | 64,774 | 31,524 | 31,524 |

TargetRecall@10 at every budget:

| N | Main before | Main after | Second before | Second after |
|---:|---:|---:|---:|---:|
| 50 | 6.28 % | 7.28 % | 9.84 % | 10.88 % |
| 80 | 7.96 % | 10.56 % | 13.40 % | 15.72 % |
| 100 | 9.64 % | 12.36 % | 15.44 % | 18.72 % |
| 200 | 16.12 % | 21.12 % | 23.56 % | 30.28 % |
| 500 | 27.56 % | 34.96 % | 40.64 % | 49.32 % |
| 1000 | 42.72 % | 51.28 % | 61.24 % | 68.44 % |

Reproducibility digests after the change: main `1cd9a1739e74ce03d3db8fb12173719f5d50eb78117b2eb409f81c11f10eee6c`,
second `864f0274e02a91d53bd832f2e47a71c8d5a103d9a3f87de9076553b8a4804451`.

Every other corpus position also has a Depth-16 line and can serve as a query. Paired differences at N = 100 with bootstrap
95 % intervals:

| | Main, 9,750 other positions | Second, 4,750 other positions (used for tuning) |
|---|---|---|
| TargetRecall@10 | +2.56 pp [2.37, 2.74] | +3.38 pp [3.07, 3.69] |
| MRR@1 | +0.0006 [0.0005, 0.0007] | +0.0009 [0.0007, 0.0010] |
| MAP@100 | +0.0013 [0.0012, 0.0014] | +0.0020 [0.0018, 0.0022] |
| Swap lift@100 | +2.61 pp [2.42, 2.79] | +3.46 pp [3.15, 3.77] |

## Where the gain comes from

**It is a gain in positions with similar material, not in closer agreement with the query's own line.** Swap lift compares
with random queries, which mostly have other material. Compared instead with the 10 queries nearest in material (counting
only right answers they do not share with the query; the frozen queries plus every fourth other position), recall@100 rises
for both:

| | Main before | Main after | Second before | Second after |
|---|---:|---:|---:|---:|
| The query's own right answers | 10.30 % | 12.75 % (+2.46 pp) | 15.81 % | 19.14 % (+3.32 pp) |
| Right answers of its neighbours in material | 5.68 % | 8.63 % (+2.95 pp) | 9.59 % | 13.91 % (+4.32 pp) |
| Own / neighbours' | 1.81 | 1.48 | 1.65 | 1.38 |

The Depth-16 tokens name piece types, so the answer key itself favours similar material. Filling the places after 40 by
material alone, without BM25, already gives half to two thirds of the gain. The rule is worth having only if similar
material is part of what "similar" should mean.

The gain is also uneven. Positions with at most 16 pieces are 10 % of main and gain about 10 pp; those with 25 to 32 are
61 % and gain 1.1 pp.

## What it costs

- **Same-motif matches further down.** In the motif pools (#607; 32 queries, 640 matches, 200 puzzles each) the first 40
  places are unchanged, but later ones hold fewer puzzles with the query's motif: 357 → 348 in the first 50 and 516 → 443
  in the first 100. A motif can occur with any material; the Depth-16 answer key favours similar material. Hit@1/5/10 and
  MRR cannot change by construction, so they are no evidence either way.
- **The loss can reach the results a player sees.** Simulated for the 32 motif queries: a random share of the first 100
  passes the mistake filter, the rest is ranked again on depth-14 lines (these puzzles have no Depth-16 ones) and 20 are
  kept. Same-motif results of 640 go from 132 to 126 when 37 % pass, 85 to 75 at 20 % and 37 to 33 at 10 %; with no filter
  219 → 223 is within noise. Right answers among the 20 rise by about 0.1 to 0.25 per search on the corpora.
- **About 0.4 ms per query on main.** Both versions in one warm JVM, alternating, 20 timed passes of 250 queries, three
  JVMs: p50 4.0-4.8 → 4.4-5.3 ms (+10 %), p95 6.1-7.3 → 6.6-7.9 ms (+7 to +8 %). On second p50 is 2.0 → 2.3 ms (+14 %)
  and p95 3.0 → 3.3 ms (+9 %), one JVM; an independent rerun gave +16 % and +10 %.
  With 100,000 positions (main ten times over) both take 61 ms.
  A search whose query line is not stored still waits far longer for the engine.

## Method

- **Baseline check.** The depth-10 lines were never committed, so they were generated again with the same Stockfish 19
  (`bench` 2497913). Both recorded digests came out identical.
- **Tuning.** Only on second, outside its 250 frozen queries, with one lapse: a sweep in the first review also printed the
  frozen 250 of second for about 20 penalty variants, among them 0.03, before the rule was chosen. 0.05 did better there
  (19.52 against 19.08 %, head of 10) and was not taken, but those 250 are not an untouched test set. The evolutionary search tuned on one half of those and was
  checked on the other. The motif pools were a constraint while tuning, so they are not independent proof.
- **Swap lift.** A fixed list of the positions that are most often right answers, ignoring the query, reaches 13.7 % and
  22.0 % recall at N = 100. Recall alone can therefore rise without better matches. Swap lift is recall against the
  query's own right answers minus recall against other queries' right answers; the fixed list scores 0.
- **Dense games.** Real accounts hold neighbouring positions of one game, and the benchmark corpora do not. 1,500 second
  positions plus those 2, 4 and 6 plies along their engine line stood in for games, with the query's own game excluded and
  one position per game counted, as production does.

## Experiments

Second corpus, 4,750 queries, baseline recall@100 15.67 %, MRR 0.0318. "Head" is the number of protected BM25 places.

| Family | Recall@100 | MRR@1 | Decision |
|---|---:|---:|---|
| BM25 `k1`/`b` grid, query term counts | ≤ 15.72 | ≤ 0.0321 | No effect |
| BM25+ (δ 0.5, 1) | 15.58, 15.48 | 0.0309, 0.0294 | Worse |
| Dirichlet language model | ≤ 14.13 | 0.0273 | Worse recall, best motif coverage |
| Language model with a material prior, head 10 | 16.47 | 0.0322 | Small gain |
| Relevance feedback (RM3) | 16.15 | 0.0264 | MRR falls |
| Nearest-neighbour document expansion | ≤ 15.72 | ≤ 0.0293 | MRR falls |
| Low-rank factors (LSA), head 10 | 15.61 | 0.0317 | No effect |
| Linear autoencoder (EASE) with material, head 10 | 16.32 | 0.0320 | Small gain |
| Rank fusion of BM25 and a material model | 18.89 | 0.0263 | MRR falls |
| BM25F: line split into early, late and extension plies | ≤ 15.99 | 0.0310 | No real gain |
| BM25F: material as a field | 17.25 | 0.0297 | MRR falls |
| Depth-16 tokens predicted by a trained model | 21.60 | 0.0259 | MRR falls |
| The same, blended half and half with the observed tokens | 20.69 | 0.0341 | Good, but trained weights would have to be shipped and kept up to date with the engine; not tried on main |
| Token weights smoothed towards the same material, no head | 19.52 | 0.0318 | Rejected on main: MRR −0.0024 [−0.0041, −0.0008] |
| The same, head 10 | 19.73 | 0.0337 | Rejected in review: motif coverage falls from rank 11 |
| The same with attack maps, piece squares or similar boards, head 10 | ≤ 19.61 | ≤ 0.0337 | No better than material |

The last round was an evolutionary search over all of these parts plus a material penalty: 943 variants, and 205 more limited to parts that are cheap to build, rewarded for swap
lift and penalised for losing MRR or motif matches. On the half of the queries it did not tune on (baseline 15.79 %):

| Variant | Recall@100 | Motif matches in first 50 | Note |
|---|---:|---:|---|
| Best overall | 20.53 % | 55.2 % | Needs neighbour search and 870 features at every index build |
| Best cheap one (smoothing, penalty and other BM25 constants, head 40) | 20.30 % | 54.8 % | Regression model in the index |
| Plain BM25 | 15.79 % | 55.3 % | |

The final choice was between the cheap one and the penalty alone, by a rule fixed before scoring: keep the simple rule
unless the other gains at least 1 pp on dense games. There, plain BM25 reaches 12.25 %, the simple rule 15.18 % and the
cheap evolved one 16.12 % (+0.94 pp), so the simple rule was kept. It was close: the evolved one had the higher recall in
every comparison, at the price of a regression model and five more constants.

## Gates

Written down before any depth-10 candidate was scored, and not moved. Missed:

- At least +3 pp recall@100 on both frozen sets: main gives +2.72 pp.
- Recall@100 above the fixed list built from Depth-16 answers (13.72 % and 22.04 %). Production has no such answers; the
  same list built from depth-10 data reaches 3.6 % and 6.4 %.
- At most 10 % more latency: main is on the line (+9.8, +9.8 and +10.5 % at p50), second is over (+14 to +16 %).

Added after the first review: motif matches in the first 50 at most 1 pp below plain BM25 (55.3 → 54.4 %, averaged over
queries). As 40 of those places are protected, this gate sees only ten changed ones; in the first 100 the share falls from
80.6 to 69.2 %.

Main was looked at once for each of the three candidates that reached confirmation, and also in the review, which tried the
penalty with a head of 10. No corpus is left that played no part.

## Limits of the benchmark

- MRR@1 on 250 queries is mostly noise: in the main baseline three queries supply two thirds of it.
- p50 latency is not summarised, though it can be computed from the per-query file. One sample per query on shared runners
  cannot resolve a 10 % difference; the comparison above needs both versions in one JVM.
- Index build, query analysis and the final Depth-16 ranking are not timed.
- No workflow enforces retrieval quality; `retrieval-benchmark.yml` is started by hand and has no thresholds.
- Whether users find the extra candidates better was not measured.

## Not part of this change

Measured on second only, with the smoothing index rather than the final rule. The first two were later measured on both
corpora: [dynamic-retrieval-alternative-lines.md](dynamic-retrieval-alternative-lines.md).

- **BM25F over alternative engine lines** (#816; depth-10 MultiPV 3, weight 0.25): recall@100 19.7 → 21.9 %, and the first
  motif result is right for 20 of 32 puzzles instead of 13. Needs another search and stored tokens for every position.
- **Tokens for unresolved lines:** recall@100 19.7 → 21.3 %, and the 6 % of queries that return nothing would answer.
- **Depth-12 lines throughout:** recall@100 19.7 → 23.0 %.
