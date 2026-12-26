# Dynamic FEN Similarity Architecture

## Overview

The dynamic mode of arbitrary-FEN similarity retrieval (`GET /api/positions/similar?mode=DYNAMIC`, `PositionSimilarityService`) ranks positions by BM25 over tokens of engine-resolved tactical continuations, reranks the best with deeper lines, and then keeps those where the player made a mistake. It never falls back to structural retrieval.

## Query Tokens

`DynamicQueryResolver` builds the query the way the corpus is built, so a position scores the same as a query and as a candidate.

- A `position_continuation_artifact` that is `COMPLETED` and fully resolved under the current configuration hash is read as it is; no engine and no permit.
- Anything else is resolved live (depth-10 nominal search plus forcing continuation) under the row's lease and saved to the shared `position` row, created for a FEN never seen (4-field canonical FEN plus `0 1`).
- A second search for the same position waits for the lease holder, holding no permit.
- The user-search claim ignores the retry limit, does not change the retry count and never downgrades a `COMPLETED` row.
- A line that stays incomplete gives no tokens and is resolved again by the next search.
- The corpus side comes from the same artifacts: after each completed import `SimilarityPreparationService` seeds a `PENDING` row for every position of the account and queues them on `DynamicContinuationCoordinator`, whose recovery sweep retries failures. While that preparation runs, each search rebuilds the index from the prepared positions only (it is cached once preparation has settled), and the response carries the progress.

## Background Preparation

- One worker thread does it all, lines first. A verdict batch runs only when no line is queued or recoverable, and ends as soon as one is queued.
- The line pass also stores the nominal search's score (`best_eval_cp` / `best_eval_mate`, side to move).
- The verdict pass (`MoveVerdictService`) writes `position_move_verdict` for each move played from a prepared position: the best move loses 0.0 with no search, any other gets one `searchmoves <uci>` search at preparation depth. A row without a best score gets one unrestricted search first, once. Failed searches are retried up to 3 times. Each move is committed on its own, and work is found from the database, so a restart resumes. It never writes `engine_analysis`. How accurate depth-10 verdicts are is not established; the evidence is limited. Verdicts at deeper preparation settings have not been measured either.
- The worker waits while an engine permit is held, except background permits (account analysis), which do not block it.
- After start-up, every account with a position lacking a row for its depth's configuration hash is prepared again (engine or timeout change).
- Progress: `state` and `preparedPositions` cover lines; `checkedPositions` counts positions whose every played move is judged; `depth` is the preparation depth.
- Preparation depth is a per-account setting (`chess_account.preparation_depth`): 10 (default), 12, 14, 16, 18 or 20, changed with `PUT /api/accounts/{accountId}/preparation-depth`. Each depth has its own configuration hash (depth 10's is what rows already carry), so lines, verdicts, corpus, query and clusters of one account use one depth, and rows of other depths are kept for switching back.
- A search's time budget is four times `precompute-timeout-ms` at depth 10, times `1 + (depth - 10) / 2`; the lease is at least 60 s and twice the budget. A search that runs out is a failed line. The sweep and the verdict pass work only on depths some account has selected.
- A cluster build cannot run together with a depth change. A new build waits until the new depth is settled; earlier clusters keep their own depth's verdicts. Moves imported after switching away are not judged at the old depth.
- The time cost and the accuracy of depths above 10 have not been measured.

## Retrieval Pipeline

`PositionSimilarityService` ranks, `DynamicCandidateRanking` does the rest.

1. **Stage 1: rank the whole corpus**
   - Ranks every prepared position of the side to move that shares a token with the query, using `DynamicInvertedIndex` (built by `PersonalDynamicCorpusProvider`) and BM25. There is no cut, and no mistake, occurrence-count or depth-16 condition.

2. **Stage 2: depth-16 rerank of the shortlist**
   - The shortlist is the first `chess.similarity.dynamic.candidate-budget` (default 100) positions, unfiltered, so the rerank statistics do not depend on the player's mistakes.
   - Stored results (`EngineAnalysisRepository`) of depth $\ge 16$ with a best move are used as they are. If more than 5 shortlist positions have none, the rerank is skipped (`RERANK_SKIPPED`): the batch would likely hit its watchdog and be thrown away. The limit of 5 is a guess, not a measurement.
   - Otherwise the rest are searched in one batch (Depth 16, MultiPV 1) under a `SimilarityConcurrencyManager` permit.
   - `DynamicTacticalScorer` scores rank 1 of each line with BM25; order is score descending, then `canonicalFen` and `positionId`.
   - On a skip, engine failure, watchdog or capacity exhaustion, the shortlist keeps its stage-1 order, with `fallbackReason`.
   - Skipped, with no `fallbackReason`, when the account's preparation depth is already at least the rerank's target depth: the stage-1 order stands.
   - The other positions of the ranking follow in stage-1 order.

3. **Stage 3: mistake filter, last**
   - Keeps positions with an occurrence of the query's colour whose played move has a verdict (`position_move_verdict`, under the corpus' configuration hash) losing at least 0.30 pawns. `engine_analysis` is not consulted.
   - Walks down the combined ranking until `limit` positions pass the filter, `excludeGameId` and the per-game cap. The mistake set is one query; occurrences are loaded in chunks of 100 positions as the walk proceeds.
   - When no ranked position holds a mistake, no engine runs.

## Concurrency Control

- `SimilarityConcurrencyManager` manages engine session capacity with an in-memory `Semaphore`.
- Configuration: `chess.similarity.dynamic.max-concurrent-sessions` (default 2, must be >= 1).
- Permit acquisition and release is managed strictly inside `try ... finally` in `withPermitOrFallback()`.
- The live query and the candidate batch each take their own permit.
- Without a permit, a query that needs the engine returns nothing with `CAPACITY_EXCEEDED`; matches that could not be reranked are returned in stage-1 order with the same reason. Dynamic never becomes structural.
- A permit is work admission, not a process. `StockfishService` also limits live engine processes (`chess.stockfish.max-processes`, default 4). When no process slot is free in time, the live query or the batch reports the same `CAPACITY_EXCEEDED`, and a batch restart that finds no slot returns the results gathered so far with that reason.

## Watchdog & Recovery Lifecycle

- Search limit: depth-driven (`go depth`); the requested `depth` (4..12) is raised to `DYNAMIC_TARGET_DEPTH` = 16, so dynamic searches run at depth 16.
- Per-position watchdog: `BATCH_WATCHDOG_TIMEOUT_MS` = 5,000 ms per search (the `DynamicAnalysisOptions` default of 500 ms is not used here).
- When watchdog triggers:
  1. Issues UCI `stop` to Stockfish.
  2. Waits up to 200ms to drain `bestmove`.
  3. If `bestmove` received, marks candidate as `INTERRUPTED`; only `COMPLETED` searches are scored, so it scores 0.0 and is ordered by the tie-breaks.
  4. If drain times out or engine hangs, terminates subprocess and spawns at most 1 replacement process per batch.
  5. If the replacement fails too, the batch stops with `ENGINE_UNRESPONSIVE` and the matches are returned in stage-1 order. A query whose tokens cannot be resolved returns nothing (`ENGINE_FAILED`, `NO_QUERY_PV` or `NO_DYNAMIC_TOKENS`).
- Subprocess is guaranteed destroyed upon batch completion in a `finally` block.

## API Contracts

- `GET /api/positions/similar`:
  - `mode`: `STRUCTURAL` (default) or `DYNAMIC`.
  - `depth`: integer in `4..12` (default 8); dynamic mode raises it to 16.
  - `multiPv`: integer in `1..5` (default 1); validated but unused, dynamic mode always searches one line.
- Response exposes:
  - `queryTokensSource` (`STORED`, `ENGINE` or `null`).
  - `corpusSize`, `mistakePositionsInCorpus`, `checkedPositions`.
  - `candidatesEvaluated`, `shortlistedCandidatesCount`, `engineCompletedCount`.
  - `mode`, `dynamicSimilarityApplied`, `fallbackReason`.
  - `preparationState`, `preparedPositions`, `totalPositions` (dynamic searches that read the stored corpus).
  - `queryStatus`, `queryAchievedDepth`, `queryPrincipalVariations`.
  - Per-position `status`, `achievedDepth`, `principalVariations`.
