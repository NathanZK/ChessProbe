package com.chessprobe.service.similarity

import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.DynamicAnalysisOptions
import com.chessprobe.service.EngineCapacityException
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.StockfishService
import com.chessprobe.similarity.CandidateContinuation
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.ScoredCandidate
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import java.util.UUID

/**
 * What one dynamic search selects from its ranked corpus.
 *
 * @property accountId whose occurrences and mistakes count.
 * @property queryFen the validated query FEN.
 * @property query the query's resolved tokens and line.
 * @property playerColor the colour to move in [queryFen] (`WHITE` or `BLACK`); only its occurrences count.
 * @property preparationDepth depth, in plies, of the corpus' own lines.
 * @property configHash configuration whose move verdicts say what a mistake is: the corpus' own.
 * @property targetDepth depth, in plies, a rerank line needs.
 * @property shortlistSize how many of the best ranked positions are reranked.
 * @property limit most matches returned.
 * @property maxPositionsPerGame most matches drawing on one game; 0 or less disables the cap.
 * @property excludeGameId a game whose occurrences do not count.
 */
data class DynamicSelectionRequest(
    val accountId: UUID,
    val queryFen: String,
    val query: QueryTokens,
    val playerColor: String,
    val preparationDepth: Int,
    val configHash: String,
    val targetDepth: Int,
    val shortlistSize: Int,
    val limit: Int,
    val maxPositionsPerGame: Int,
    val excludeGameId: UUID?,
)

/**
 * A ranked position with the score and line that ordered it.
 *
 * @property positionId id of the position.
 * @property canonicalFen its 4-field canonical FEN.
 * @property score the rerank score, or the index score when it was not reranked.
 * @property status status of the line that ordered it.
 * @property achievedDepth depth, in plies, of that line.
 * @property principalVariations the rerank line; empty when it was not reranked.
 */
data class OrderedCandidate(
    val positionId: UUID,
    val canonicalFen: String,
    val score: Double,
    val status: SearchStatus,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariation> = emptyList(),
)

/**
 * A selected position and the account's mistakes in it.
 *
 * @property candidate the position and what ordered it.
 * @property occurrences the account's qualifying times there; never empty.
 */
data class DynamicMatch(
    val candidate: OrderedCandidate,
    val occurrences: List<PositionOccurrence>,
)

/**
 * Result of [DynamicCandidateRanking.select].
 *
 * @property matches best first.
 * @property mistakePositionsInCorpus ranked positions the account has a mistake in.
 * @property fallbackReason why the shortlist kept its first-stage order; `null` when it did not need to.
 * @property queryStatus the query search status to report.
 * @property engineCompletedCount candidate searches the engine completed.
 */
data class DynamicSelection(
    val matches: List<DynamicMatch>,
    val mistakePositionsInCorpus: Int,
    val fallbackReason: String? = null,
    val queryStatus: SearchStatus = SearchStatus.COMPLETED,
    val engineCompletedCount: Int = 0,
)

/**
 * Second half of a dynamic similarity search: reranks the best ranked positions with deeper lines, then keeps those
 * where the account made a mistake.
 *
 * The shortlist is reranked unfiltered, because the rerank scores depend on the pool they are computed over. The
 * mistake filter comes last and reads the preparation verdicts, never the deeper analysis.
 */
@Component
class DynamicCandidateRanking(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val verdictRepository: PositionMoveVerdictRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val stockfishService: StockfishService,
    private val concurrencyManager: SimilarityConcurrencyManager,
    private val dynamicScorer: DynamicTacticalScorer,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Walks [ranking] (the whole ranked corpus, best first), with its shortlist reranked, until
     * [DynamicSelectionRequest.limit] positions hold a mistake. No engine runs when none of them does.
     */
    fun select(
        request: DynamicSelectionRequest,
        ranking: List<ScoredCandidate>,
    ): DynamicSelection {
        val mistakes =
            verdictRepository
                .findPlayedMistakes(
                    request.accountId,
                    request.playerColor,
                    request.configHash,
                    EvaluationLossPolicy.THRESHOLD_INACCURACY,
                ).groupBy({ it.positionId }, { it.move })
        val mistakePositions = ranking.count { it.positionId in mistakes }
        if (mistakePositions == 0) return DynamicSelection(emptyList(), 0)

        val shortlist = ranking.take(request.shortlistSize)
        val reranked = rerank(request, shortlist)
        val rest = ranking.drop(shortlist.size).map { it.inFirstStageOrder(request, SearchStatus.COMPLETED) }
        return DynamicSelection(
            matches = walk(request, reranked.ordered + rest, mistakes),
            mistakePositionsInCorpus = mistakePositions,
            fallbackReason = reranked.fallbackReason,
            queryStatus = reranked.queryStatus,
            engineCompletedCount = reranked.engineCompletedCount,
        )
    }

    private data class Rerank(
        val ordered: List<OrderedCandidate>,
        val fallbackReason: String? = null,
        val queryStatus: SearchStatus = SearchStatus.COMPLETED,
        val engineCompletedCount: Int = 0,
    )

    private fun walk(
        request: DynamicSelectionRequest,
        ordered: List<OrderedCandidate>,
        mistakes: Map<UUID, List<String>>,
    ): List<DynamicMatch> {
        val cap = PerGameCap(request.maxPositionsPerGame)
        return ordered
            .asSequence()
            .filter { it.positionId in mistakes }
            .chunked(OCCURRENCE_CHUNK)
            .flatMap { chunk ->
                val occurrences =
                    occurrenceRepository
                        .findAllByChessAccountIdAndPositionIdIn(request.accountId, chunk.map { it.positionId })
                        .groupBy { it.position.id }
                chunk.asSequence().mapNotNull { candidate ->
                    val own =
                        occurrences[candidate.positionId].orEmpty().filter {
                            it.game.id != request.excludeGameId &&
                                it.playerColor.equals(request.playerColor, ignoreCase = true) &&
                                it.movePlayed in mistakes.getValue(candidate.positionId)
                        }
                    if (own.isEmpty()) null else cap.take(own)?.let { DynamicMatch(candidate, it) }
                }
            }.take(request.limit)
            .toList()
    }

    private fun rerank(
        request: DynamicSelectionRequest,
        shortlist: List<ScoredCandidate>,
    ): Rerank {
        // Lines prepared this deep already say what a rerank at the target depth would.
        if (request.preparationDepth >= request.targetDepth) {
            return Rerank(shortlist.map { it.inFirstStageOrder(request, SearchStatus.COMPLETED) })
        }
        // A failed read is an error: it must not look like "nothing stored".
        val analyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(shortlist.map { it.positionId }.toSet())
                .associateBy { it.position.id }
        val (cached, uncached) = partition(shortlist, analyses, request.targetDepth)
        // shortcut: more searches than this would likely hit the batch watchdog and be thrown away; 5 is a guess,
        // revisit it when the search cost is measured.
        if (uncached.size > MAX_UNCACHED_RERANK) {
            return Rerank(shortlist.map { it.inFirstStageOrder(request, SearchStatus.COMPLETED) }, RERANK_SKIPPED)
        }

        val resolution = resolve(request, cached, uncached)
        if (resolution.fallbackReason != null) {
            val status = resolution.queryStatus ?: SearchStatus.INTERRUPTED
            return Rerank(
                ordered = shortlist.map { it.inFirstStageOrder(request, status) },
                fallbackReason = resolution.fallbackReason,
                queryStatus = status,
                engineCompletedCount = resolution.engineCompletedCount,
            )
        }
        return Rerank(order(request, shortlist, resolution.continuations), engineCompletedCount = resolution.engineCompletedCount)
    }

    private fun order(
        request: DynamicSelectionRequest,
        shortlist: List<ScoredCandidate>,
        continuations: Map<UUID, ContinuationResult>,
    ): List<OrderedCandidate> {
        val pool =
            shortlist.map {
                CandidateContinuation(
                    positionId = it.positionId,
                    fen = it.canonicalFen,
                    canonicalFen = it.canonicalFen,
                    staticRank = 0,
                    staticScore = 0.0,
                    continuationResult = continuations[it.positionId] ?: ContinuationResult(SearchStatus.FAILED, 0, emptyList()),
                )
            }
        return dynamicScorer.rank(request.queryFen, request.query.moves, pool).map {
            OrderedCandidate(
                positionId = it.positionId,
                canonicalFen = it.canonicalFen,
                score = it.dynamicScore,
                status = it.continuationResult.status,
                achievedDepth = it.continuationResult.achievedDepth,
                principalVariations = it.continuationResult.principalVariations,
            )
        }
    }

    /** A match the rerank did not order: it keeps its index score, and its line is the preparation one. */
    private fun ScoredCandidate.inFirstStageOrder(
        request: DynamicSelectionRequest,
        status: SearchStatus,
    ): OrderedCandidate = OrderedCandidate(positionId, canonicalFen, score, status, request.preparationDepth)

    /** Stored deep-enough lines by position, and the (position, FEN) pairs that still need a search. */
    private fun partition(
        shortlist: List<ScoredCandidate>,
        analyses: Map<UUID, EngineAnalysis>,
        targetDepth: Int,
    ): Pair<Map<UUID, ContinuationResult>, List<Pair<UUID, String>>> {
        val cached = mutableMapOf<UUID, ContinuationResult>()
        val uncached = mutableListOf<Pair<UUID, String>>()
        for (candidate in shortlist) {
            val analysis = analyses[candidate.positionId]
            val bestMove = analysis?.bestMove
            if (analysis != null && analysis.depth >= targetDepth && !bestMove.isNullOrBlank()) {
                val line = PrincipalVariation(1, listOf(bestMove), analysis.depth)
                cached[candidate.positionId] = ContinuationResult(SearchStatus.COMPLETED, analysis.depth, listOf(line))
            } else {
                uncached.add(candidate.positionId to candidate.canonicalFen)
            }
        }
        return cached to uncached
    }

    private data class Resolution(
        val continuations: Map<UUID, ContinuationResult>,
        val fallbackReason: String? = null,
        val queryStatus: SearchStatus? = null,
        val engineCompletedCount: Int = 0,
    )

    private fun resolve(
        request: DynamicSelectionRequest,
        cached: Map<UUID, ContinuationResult>,
        uncached: List<Pair<UUID, String>>,
    ): Resolution {
        if (uncached.isEmpty()) return Resolution(cached)

        val queryPv = PrincipalVariation(1, request.query.moves, request.query.depth)
        var batchError = CAPACITY_EXCEEDED
        val batchResult =
            concurrencyManager.withPermitOrFallback(
                onPermitAcquired = {
                    batchError = "ENGINE_FAILED"
                    runCatching {
                        stockfishService.batchResolveContinuations(
                            queryFen = request.queryFen,
                            candidates = uncached,
                            options =
                                DynamicAnalysisOptions(
                                    depth = request.targetDepth,
                                    multiPv = 1,
                                    watchdogTimeoutMs = BATCH_WATCHDOG_TIMEOUT_MS,
                                ),
                            knownQueryResult = ContinuationResult(SearchStatus.COMPLETED, request.query.depth, listOf(queryPv)),
                        )
                    }.onFailure {
                        // No engine ran: report busy, not a failed engine.
                        if (it is EngineCapacityException) batchError = CAPACITY_EXCEEDED
                        log.warn("Candidate continuation batch failed", it)
                    }.getOrNull()
                },
                onCapacityExceeded = { null },
            ) ?: return Resolution(
                continuations = cached,
                fallbackReason = batchError,
                queryStatus = if (batchError == CAPACITY_EXCEEDED) SearchStatus.COMPLETED else SearchStatus.FAILED,
            )

        if (batchResult.fallbackReason != null) {
            return Resolution(
                continuations = cached,
                fallbackReason = batchResult.fallbackReason,
                queryStatus = batchResult.queryResult.status,
                engineCompletedCount = batchResult.engineCompletedCount,
            )
        }
        return Resolution(cached + batchResult.candidateResults, engineCompletedCount = batchResult.engineCompletedCount)
    }

    /** Limits of the rerank and of the walk. */
    companion object {
        /** Watchdog timeout, in milliseconds, for the batched candidate continuation engine run. */
        const val BATCH_WATCHDOG_TIMEOUT_MS = 5000L

        /** Most shortlist positions without a stored deep line for which the rerank still runs. */
        const val MAX_UNCACHED_RERANK = 5

        /** `fallbackReason` when the shortlist had more than [MAX_UNCACHED_RERANK] unsearched positions. */
        const val RERANK_SKIPPED = "RERANK_SKIPPED"

        internal const val CAPACITY_EXCEEDED = "CAPACITY_EXCEEDED"

        /** Positions whose occurrences are loaded at once while walking the ranking. */
        private const val OCCURRENCE_CHUNK = 100
    }
}
