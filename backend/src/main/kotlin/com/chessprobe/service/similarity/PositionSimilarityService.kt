package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.PositionDocument
import com.chessprobe.similarity.PositionInvertedIndex
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.PositionTokenExtractor
import com.chessprobe.similarity.RankedPositionMatch
import com.chessprobe.similarity.ScoredCandidate
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import java.time.Instant
import java.util.UUID

/**
 * Outcome of one similarity query against an account's own positions.
 *
 * Empty [results] with a `null` [fallbackReason] means nothing qualified; with a non-null reason the
 * dynamic search degraded (see [fallbackReason]).
 *
 * @property queryFen the validated, trimmed query FEN.
 * @property candidatesEvaluated candidates scored by the index before qualification (in dynamic mode, those
 *   similar enough to count: [corpusSize]); 0 when the search stopped early.
 * @property shortlistedCandidatesCount size of [results] after the per-game diversity cap and limit.
 * @property engineCompletedCount engine searches completed for this query (1 for the query position when
 *   [queryTokensSource] is `ENGINE`, plus any candidate searches) in dynamic mode; always 0 in structural mode and on
 *   early dynamic exits.
 * @property dynamicSimilarityApplied `true` whenever dynamic mode ran, including degraded results.
 * @property fallbackReason why dynamic results are degraded or empty: `CAPACITY_EXCEEDED`,
 *   `ENGINE_FAILED`, `NO_QUERY_PV`, `NO_DYNAMIC_TOKENS`, `RERANK_SKIPPED`, or a reason reported by the batch engine run
 *   (e.g. `ENGINE_UNRESPONSIVE`); `null` when not degraded.
 * @property queryStatus status of the query position's line; `null` in structural mode or when it was never
 *   resolved.
 * @property queryAchievedDepth depth (plies) of the nominal search behind the query line; 0 when there is none.
 * @property queryPrincipalVariations the query position's resolved line; empty in structural mode.
 * @property results matches best first (reranked shortlist matches, then the rest of the first-stage ranking), with [SimilarPositionMatch.rank] starting at 1.
 * @property mode `STRUCTURAL` or `DYNAMIC`, matching the requested [SimilarityRetrievalMode].
 * @property preparation how far the account's stored continuations had got when a dynamic search read its corpus, so
 *   a partial result can be told from a complete one; `null` in structural mode and when there was no engine permit
 *   for the query itself.
 * @property queryTokensSource `STORED` or `ENGINE`, the [QueryTokensSource] of the query's tokens, also when they
 *   turned out empty; `null` in structural mode and when the engine was needed and did not answer.
 * @property corpusSize positions a dynamic search ranked: the prepared ones of the side to move whose line
 *   reaches [PositionSimilarityService.MIN_DYNAMIC_SIMILARITY]; `null` in structural mode and when the search stopped before ranking.
 * @property mistakePositionsInCorpus how many of [corpusSize] the account has a mistake in; `null` with it.
 */
data class SimilarPositionsResult(
    val queryFen: String,
    val candidatesEvaluated: Int,
    val shortlistedCandidatesCount: Int,
    val engineCompletedCount: Int,
    val dynamicSimilarityApplied: Boolean,
    val fallbackReason: String?,
    val queryStatus: SearchStatus?,
    val queryAchievedDepth: Int,
    val queryPrincipalVariations: List<PrincipalVariation>,
    val results: List<SimilarPositionMatch>,
    val mode: String = "STRUCTURAL",
    val preparation: PreparationProgress? = null,
    val queryTokensSource: String? = null,
    val corpusSize: Int? = null,
    val mistakePositionsInCorpus: Int? = null,
)

/**
 * One similar position from the account's games, with the occurrences that qualified it.
 *
 * Scores are BM25 relevance values: non-negative, unbounded, and comparable only within one query.
 *
 * @property rank 1-based position in [SimilarPositionsResult.results].
 * @property score the ranking score: equals [staticScore] in structural mode and [dynamicScore] in
 *   dynamic mode.
 * @property staticScore structural token score; 0.0 in dynamic mode.
 * @property dynamicScore tactical-continuation score; 0.0 in structural mode. For a match that was not reranked
 *   (past the shortlist, or a degraded result) it is the index retrieval score, not comparable with rerank scores.
 * @property positionId id of the matched position.
 * @property fen the stored FEN in structural mode; the 4-field canonical FEN in dynamic mode.
 * @property canonicalFen FEN reduced to placement, side to move, castling and en passant.
 * @property searchStatus status of the line that ordered this match; `null` in structural mode.
 * @property achievedDepth depth (plies) of that line: the preparation depth when the match was not reranked, the
 *   rerank search's depth otherwise; 0 in structural mode.
 * @property principalVariations engine lines for this candidate; empty unless dynamic reranking ran.
 * @property occurrences the account's moves from this position, filtered to the side to move, a
 *   non-blank move, (in dynamic mode) a verdict loss of at least an inaccuracy and (when requested) a game other than
 *   the excluded one, then trimmed by the per-game diversity cap; never empty.
 * @property timesReached every time the account reached this position with the searched colour, whether or not
 *   that time qualified.
 * @property mistake whether one of [occurrences] was a mistake, by the measure of the Weakness Library.
 */
data class SimilarPositionMatch(
    val rank: Int,
    val score: Double,
    val staticScore: Double,
    val dynamicScore: Double,
    val positionId: UUID,
    val fen: String,
    val canonicalFen: String,
    val searchStatus: SearchStatus?,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariation>,
    val occurrences: List<SimilarOccurrenceDto>,
    val timesReached: Int = 0,
    val mistake: Boolean = false,
)

/**
 * A single time the account reached a similar position and the move it played there.
 *
 * @property id the position occurrence id.
 * @property platformGameId the game's id on its source platform.
 * @property playedMove the move the account played, as stored on the occurrence.
 * @property plyNumber ply index of the position within the game.
 * @property playerColor the account's color in that game (`WHITE` or `BLACK`).
 * @property playedAt when the game was played; `null` if unknown.
 * @property opponentUsername the other player's username; `null` if [playerColor] is unrecognized or the
 *   name is missing.
 * @property timeControl the game's time control as imported; `null` if unknown.
 * @property gameResult the result from the account's perspective (for example `Won by checkmate`), or the
 *   raw stored result when it cannot be normalized; `null` if unknown.
 * @property chessComUrl Chess.com link opening the game at [plyNumber]; `null` when none can be built
 *   (see [ChessComUrlBuilder.buildExactPlyUrl]).
 */
data class SimilarOccurrenceDto(
    val id: UUID,
    val platformGameId: String,
    val playedMove: String,
    val plyNumber: Int,
    val playerColor: String,
    val playedAt: Instant?,
    val opponentUsername: String?,
    val timeControl: String?,
    val gameResult: String?,
    val chessComUrl: String?,
)

/**
 * Finds positions in an account's own games that resemble a query position, in structural (static token)
 * or dynamic (tactical continuation) mode.
 *
 * Structural mode is read-only and uses the cached static index. Dynamic mode takes the query's tokens from
 * [DynamicQueryResolver], ranks the whole prepared corpus and leaves the rerank and the mistake filter to
 * [DynamicCandidateRanking]. It may run Stockfish, runs outside any transaction, and degrades to a result
 * with a [SimilarPositionsResult.fallbackReason] instead of throwing on engine failure or lack of capacity.
 * The first `chess.similarity.dynamic.candidate-budget` (default 100) positions of the ranking are reranked.
 */
@Service
class PositionSimilarityService(
    private val corpusProvider: PersonalPositionCorpusProvider,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val tokenExtractor: PositionTokenExtractor,
    private val scorer: PositionSimilarityScorer,
    private val urlBuilder: ChessComUrlBuilder,
    private val validator: FenPositionValidator,
    private val cache: PositionSimilarityCache,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    private val dynamicCache: DynamicSimilarityCache,
    private val personalDynamicCorpusProvider: PersonalDynamicCorpusProvider,
    private val candidateRanking: DynamicCandidateRanking,
    private val queryResolver: DynamicQueryResolver,
    @Value("\${chess.similarity.dynamic.candidate-budget:100}")
    private val candidateBudget: Int = MAX_ENGINE_SHORTLIST,
    private val preparationService: SimilarityPreparationService? = null,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Same as the full overload with [DEFAULT_ALPHA] and [DEFAULT_MAX_POSITIONS_PER_GAME].
     */
    fun findSimilarPositions(
        queryFen: String,
        account: ChessAccount,
        minScore: Double = 0.0,
        limit: Int = DEFAULT_LIMIT,
        depth: Int = DEFAULT_DEPTH,
        multiPv: Int = DEFAULT_MULTI_PV,
        mode: SimilarityRetrievalMode = SimilarityRetrievalMode.STRUCTURAL,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult =
        findSimilarPositions(
            queryFen = queryFen,
            account = account,
            minScore = minScore,
            limit = limit,
            depth = depth,
            multiPv = multiPv,
            mode = mode,
            alpha = DEFAULT_ALPHA,
            maxPositionsPerGame = DEFAULT_MAX_POSITIONS_PER_GAME,
            excludeGameId = excludeGameId,
        )

    /**
     * Returns up to [limit] (clamped to 1..[MAX_LIMIT]) positions from [account]'s games with the same side
     * to move as [queryFen], those with a mistake first: in structural mode among the closest [limit], in dynamic mode
     * from the whole ranking. Structural scoring never returns the query position itself; [includeQueryPosition] adds
     * it first, in structural mode only, when the account played it.
     *
     * Only occurrences where the account was the side to move and a move was recorded count, and in dynamic mode, for a
     * position with a mistake, only the times it was made (see [DynamicCandidateRanking]; an unchecked move is none). Games equal to
     * [excludeGameId] are skipped, and at most [maxPositionsPerGame] matches may draw from one game (0 or
     * less disables the cap). Structural-only inputs: [minScore], the minimum BM25 score kept, and [alpha],
     * the retrieval weight of pawn-structure tokens in [0.0, 1.0]. Dynamic-only input: [depth], in plies,
     * raised to at least [DYNAMIC_TARGET_DEPTH]. [multiPv] is currently unused; dynamic mode always searches
     * one line.
     *
     * @throws IllegalArgumentException when [queryFen] is not a valid orthodox FEN (see
     *   [FenPositionValidator.validateOrthodoxFen]) or, in structural mode, [alpha] is outside [0.0, 1.0].
     */
    fun findSimilarPositions(
        queryFen: String,
        account: ChessAccount,
        minScore: Double = 0.0,
        limit: Int = DEFAULT_LIMIT,
        depth: Int = DEFAULT_DEPTH,
        multiPv: Int = DEFAULT_MULTI_PV,
        mode: SimilarityRetrievalMode = SimilarityRetrievalMode.STRUCTURAL,
        alpha: Double = DEFAULT_ALPHA,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
        includeQueryPosition: Boolean = false,
    ): SimilarPositionsResult {
        val validFen = validator.validateOrthodoxFen(queryFen)
        val resolvedLimit = limit.coerceIn(1, MAX_LIMIT)
        val result =
            when (mode) {
                SimilarityRetrievalMode.STRUCTURAL ->
                    findStructuralSimilarPositions(validFen, account, minScore, resolvedLimit, alpha, maxPositionsPerGame, excludeGameId)
                SimilarityRetrievalMode.DYNAMIC ->
                    findDynamicSimilarPositions(validFen, account, resolvedLimit, depth, maxPositionsPerGame, excludeGameId)
            }
        val color = if (validFen.split(Regex("\\s+"))[1] == "w") "WHITE" else "BLACK"
        val listed =
            if (includeQueryPosition && mode == SimilarityRetrievalMode.STRUCTURAL) {
                withQueryPosition(result, account, validFen, color, resolvedLimit, excludeGameId)
            } else {
                result
            }
        return withTimesReached(listed, account, color)
    }

    /** Puts the searched position first when the account has played it: the structural scorer never returns it. */
    private fun withQueryPosition(
        result: SimilarPositionsResult,
        account: ChessAccount,
        validFen: String,
        color: String,
        limit: Int,
        excludeGameId: UUID?,
    ): SimilarPositionsResult {
        val occurrences =
            occurrenceRepository
                .findAllByChessAccountIdAndPositionHash(account.id, validator.positionHash(validFen))
                .filter { occ ->
                    (excludeGameId == null || occ.game.id != excludeGameId) &&
                        occ.playerColor.equals(color, ignoreCase = true) &&
                        occ.movePlayed.isNotBlank()
                }
        val position = occurrences.firstOrNull()?.position ?: return result
        // The best of them, which need not come first.
        val score = result.results.maxOfOrNull { it.score } ?: 0.0
        val mistakes = playedMistakes(account, color)[position.id].orEmpty()
        val same =
            SimilarPositionMatch(
                rank = 1,
                score = score,
                staticScore = score,
                dynamicScore = 0.0,
                positionId = position.id,
                fen = position.fen,
                canonicalFen = PositionDocument.canonicalizeFen(position.fen),
                searchStatus = null,
                achievedDepth = 0,
                principalVariations = emptyList(),
                occurrences = occurrences.map { mapOccurrence(it) },
                mistake = occurrences.any { it.movePlayed in mistakes },
            )
        val results = (listOf(same) + result.results).take(limit).mapIndexed { index, match -> match.copy(rank = index + 1) }
        return result.copy(results = results, shortlistedCandidatesCount = results.size)
    }

    private fun playedMistakes(
        account: ChessAccount,
        color: String,
    ): Map<UUID, Set<String>> {
        val depth = account.preparationDepth
        return candidateRanking.playedMistakes(account.id, color, personalDynamicCorpusProvider.configHash(depth), depth)
    }

    private fun withTimesReached(
        result: SimilarPositionsResult,
        account: ChessAccount,
        color: String,
    ): SimilarPositionsResult {
        if (result.results.isEmpty()) return result
        val reached = loadOccurrencesForPositions(account.id, result.results.map { it.positionId })
        return result.copy(
            results =
                result.results.map { match ->
                    match.copy(timesReached = reached[match.positionId].orEmpty().count { it.playerColor.equals(color, ignoreCase = true) })
                },
        )
    }

    private fun findStructuralSimilarPositions(
        validFen: String,
        account: ChessAccount,
        minScore: Double,
        limit: Int,
        alpha: Double = DEFAULT_ALPHA,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult {
        val queryDoc = tokenExtractor.extractDocument(UUID.randomUUID(), validFen, includeReachability = false)

        val activeTurn = queryDoc.sideToMove
        require(activeTurn == "w" || activeTurn == "b") { "Invalid active turn: $activeTurn" }
        val expectedColor = if (activeTurn == "w") "WHITE" else "BLACK"

        val index = getOrBuildIndex(account) ?: return emptyResult(validFen, mode = "STRUCTURAL")

        val candidateDocs =
            index.queryCandidates(
                queryTerms = queryDoc.terms.keys,
                activeTurn = activeTurn,
                maxCandidates = MAX_CANDIDATES,
                alpha = alpha,
            )
        if (candidateDocs.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val scoredMatches = scorer.score(queryDoc, candidateDocs)
        val filtered = scoredMatches.filter { it.score >= minScore }
        if (filtered.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val qualifyingMatches = qualifyCandidates(account, filtered, activeTurn, expectedColor, excludeGameId)
        if (qualifyingMatches.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val mistakes = playedMistakes(account, expectedColor)
        val isMistake = { occ: PositionOccurrence -> occ.movePlayed in mistakes[occ.position.id].orEmpty() }
        val cap = PerGameCap(maxPositionsPerGame)
        val shortlistedMatches =
            qualifyingMatches
                .asSequence()
                .mapNotNull { (match, occs) -> cap.take(occs.sortedByDescending(isMistake))?.let { match to it } }
                .take(limit)
                .toList()
                // Only now, so that no far match with a mistake takes the place of a close one. The sort is stable.
                .sortedByDescending { (_, occs) -> occs.any(isMistake) }
        val results = mapStructuralMatches(shortlistedMatches, isMistake)

        return SimilarPositionsResult(
            queryFen = validFen,
            candidatesEvaluated = candidateDocs.size,
            shortlistedCandidatesCount = shortlistedMatches.size,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = false,
            fallbackReason = null,
            queryStatus = null,
            queryAchievedDepth = 0,
            queryPrincipalVariations = emptyList(),
            results = results,
            mode = "STRUCTURAL",
        )
    }

    private fun findDynamicSimilarPositions(
        validFen: String,
        account: ChessAccount,
        limit: Int,
        depth: Int,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult {
        val queryDoc = tokenExtractor.extractDocument(UUID.randomUUID(), validFen, includeReachability = false)
        val activeTurn = queryDoc.sideToMove
        require(activeTurn == "w" || activeTurn == "b") { "Invalid active turn: $activeTurn" }

        val query = queryResolver.resolve(validFen, account.preparationDepth)
        if (query.fallbackReason == DynamicCandidateRanking.CAPACITY_EXCEEDED) {
            return emptyDynamicResult(queryFen = validFen, fallbackReason = DynamicCandidateRanking.CAPACITY_EXCEEDED)
        }
        // shortcut: while preparation runs, each dynamic search rebuilds the index from the database (an incomplete
        // index must not be cached); on an account with ~100k positions that is slow, so if it hurts, cache the
        // index together with the prepared count it was built at and rebuild only when that count changes.
        // Read before the corpus is built: a RUNNING corpus is incomplete and must not be cached. A failed read
        // only drops the progress from the response and the cache for this search; the search itself still runs.
        val preparation =
            preparationService?.let { service ->
                runCatching { service.progress(account.id) }
                    .onFailure { log.warn("Could not read preparation progress for account {}", account.id, it) }
                    .getOrNull()
            }
        val result =
            if (query.fallbackReason != null) {
                emptyDynamicResult(
                    queryFen = validFen,
                    fallbackReason = query.fallbackReason,
                    queryStatus = query.status,
                    queryAchievedDepth = query.depth,
                )
            } else {
                executeDynamicSearch(
                    validFen = validFen,
                    account = account,
                    query = query,
                    activeTurn = activeTurn,
                    limit = limit,
                    depth = depth,
                    maxPositionsPerGame = maxPositionsPerGame,
                    excludeGameId = excludeGameId,
                    cacheIndex =
                        preparationService == null ||
                            (preparation?.isSettled == true && preparation.depth == account.preparationDepth),
                )
            }
        return result.copy(preparation = preparation, queryTokensSource = query.source?.name)
    }

    private fun executeDynamicSearch(
        validFen: String,
        account: ChessAccount,
        query: QueryTokens,
        activeTurn: String,
        limit: Int,
        depth: Int,
        maxPositionsPerGame: Int,
        excludeGameId: UUID?,
        cacheIndex: Boolean,
    ): SimilarPositionsResult {
        val ranking = rankCorpus(account, query.tokens, activeTurn, cacheIndex)
        val selection =
            candidateRanking.select(
                DynamicSelectionRequest(
                    accountId = account.id,
                    queryFen = validFen,
                    query = query,
                    playerColor = if (activeTurn == "w") "WHITE" else "BLACK",
                    preparationDepth = account.preparationDepth,
                    configHash = personalDynamicCorpusProvider.configHash(account.preparationDepth),
                    targetDepth = maxOf(depth, DYNAMIC_TARGET_DEPTH),
                    shortlistSize = candidateBudget,
                    limit = limit,
                    maxPositionsPerGame = maxPositionsPerGame,
                    excludeGameId = excludeGameId,
                ),
                ranking,
            )
        val queryRuns = if (query.source == QueryTokensSource.ENGINE) 1 else 0

        return SimilarPositionsResult(
            queryFen = validFen,
            candidatesEvaluated = ranking.size,
            shortlistedCandidatesCount = selection.matches.size,
            engineCompletedCount = queryRuns + selection.engineCompletedCount,
            dynamicSimilarityApplied = true,
            fallbackReason = selection.fallbackReason,
            queryStatus = selection.queryStatus,
            queryAchievedDepth = query.depth,
            queryPrincipalVariations = listOf(PrincipalVariation(1, query.moves, query.depth)),
            results = mapDynamicMatches(selection.matches),
            mode = "DYNAMIC",
            corpusSize = ranking.size,
            mistakePositionsInCorpus = selection.mistakePositionsInCorpus,
        )
    }

    /**
     * The prepared positions of the side to move whose line is similar to the query's, best first. Sharing a token is
     * not enough: nearly every line moves a pawn or captures something, so almost the whole library would match.
     */
    private fun rankCorpus(
        account: ChessAccount,
        queryTokens: Map<String, Double>,
        activeTurn: String,
        cacheIndex: Boolean,
    ): List<ScoredCandidate> {
        val build = { DynamicInvertedIndex(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)) }
        val dynamicIndex = if (cacheIndex) dynamicCache.getOrBuild(account.id, build) else build()
        val leastScore = MIN_DYNAMIC_SIMILARITY * dynamicIndex.selfScore(queryTokens)
        return dynamicIndex
            .retrieveCandidates(
                queryTerms = queryTokens.keys,
                activeTurn = activeTurn,
                maxCandidates = dynamicIndex.size.coerceAtLeast(1),
            ).takeWhile { it.score >= leastScore }
    }

    private fun mapDynamicMatches(matches: List<DynamicMatch>): List<SimilarPositionMatch> =
        matches.mapIndexed { index, (candidate, occs, mistake) ->
            SimilarPositionMatch(
                rank = index + 1,
                score = candidate.score,
                staticScore = 0.0,
                dynamicScore = candidate.score,
                positionId = candidate.positionId,
                fen = candidate.canonicalFen,
                canonicalFen = candidate.canonicalFen,
                searchStatus = candidate.status,
                achievedDepth = candidate.achievedDepth,
                principalVariations = candidate.principalVariations,
                occurrences = occs.map { mapOccurrence(it) },
                mistake = mistake,
            )
        }

    private fun emptyDynamicResult(
        queryFen: String,
        fallbackReason: String? = null,
        queryStatus: SearchStatus? = null,
        queryAchievedDepth: Int = 0,
        queryPrincipalVariations: List<PrincipalVariation> = emptyList(),
    ): SimilarPositionsResult =
        SimilarPositionsResult(
            queryFen = queryFen,
            candidatesEvaluated = 0,
            shortlistedCandidatesCount = 0,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = true,
            fallbackReason = fallbackReason,
            queryStatus = queryStatus,
            queryAchievedDepth = queryAchievedDepth,
            queryPrincipalVariations = queryPrincipalVariations,
            results = emptyList(),
            mode = "DYNAMIC",
        )

    private fun emptyResult(
        queryFen: String,
        mode: String = "STRUCTURAL",
    ): SimilarPositionsResult =
        SimilarPositionsResult(
            queryFen = queryFen,
            candidatesEvaluated = 0,
            shortlistedCandidatesCount = 0,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = false,
            fallbackReason = null,
            queryStatus = null,
            queryAchievedDepth = 0,
            queryPrincipalVariations = emptyList(),
            results = emptyList(),
            mode = mode,
        )

    private fun qualifyCandidates(
        account: ChessAccount,
        filtered: List<RankedPositionMatch>,
        activeTurn: String,
        expectedColor: String,
        excludeGameId: UUID? = null,
    ): List<Pair<RankedPositionMatch, List<PositionOccurrence>>> {
        val occurrencesByPos = loadOccurrencesForPositions(account.id, filtered.map { it.document.positionId })
        return filtered.mapNotNull { match ->
            if (match.document.sideToMove != activeTurn) {
                return@mapNotNull null
            }
            val occs = occurrencesByPos[match.document.positionId].orEmpty()
            val qualifyingOccs =
                occs.filter { occ ->
                    (excludeGameId == null || occ.game.id != excludeGameId) &&
                        occ.playerColor.equals(expectedColor, ignoreCase = true) &&
                        occ.movePlayed.isNotBlank()
                }
            if (qualifyingOccs.isEmpty()) {
                null
            } else {
                match to qualifyingOccs
            }
        }
    }

    private fun getOrBuildIndex(account: ChessAccount): PositionInvertedIndex? {
        val docs = corpusProvider.loadPersonalPositions(account)
        if (docs.isEmpty()) return null

        return cache.getOrBuild(account.id) {
            val newIndex = PositionInvertedIndex()
            newIndex.index(docs)
            newIndex
        }
    }

    private fun loadOccurrencesForPositions(
        accountId: UUID,
        positionIds: List<UUID>,
    ): Map<UUID, List<PositionOccurrence>> {
        val occurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(accountId, positionIds)
        return occurrences.groupBy { it.position.id }
    }

    private fun mapStructuralMatches(
        shortlistedMatches: List<Pair<RankedPositionMatch, List<PositionOccurrence>>>,
        isMistake: (PositionOccurrence) -> Boolean,
    ): List<SimilarPositionMatch> =
        shortlistedMatches.mapIndexed { index, (match, occs) ->
            SimilarPositionMatch(
                rank = index + 1,
                score = match.score,
                staticScore = match.score,
                dynamicScore = 0.0,
                positionId = match.document.positionId,
                fen = match.document.fen,
                canonicalFen = match.document.canonicalFen,
                searchStatus = null,
                achievedDepth = 0,
                principalVariations = emptyList(),
                occurrences = occs.map { mapOccurrence(it) },
                mistake = occs.any(isMistake),
            )
        }

    private fun mapOccurrence(occ: PositionOccurrence): SimilarOccurrenceDto {
        val game = occ.game
        val opponent =
            when (occ.playerColor.uppercase()) {
                "WHITE" -> game.blackUsername
                "BLACK" -> game.whiteUsername
                else -> null
            }

        val url = urlBuilder.buildExactPlyUrl(game.platformGameId, occ.plyNumber, game.timeControl)
        val resolvedResult =
            gameOutcomeNormalizer.resolvePerspectiveResult(
                game = game,
                authoritativeColor = occ.playerColor,
                accountUsername = occ.chessAccount.username,
            )

        return SimilarOccurrenceDto(
            id = occ.id,
            platformGameId = game.platformGameId,
            playedMove = occ.movePlayed,
            plyNumber = occ.plyNumber,
            playerColor = occ.playerColor,
            playedAt = game.playedAt,
            opponentUsername = opponent,
            timeControl = game.timeControl,
            gameResult = resolvedResult,
            chessComUrl = url,
        )
    }

    /** Request defaults, clamping bounds, candidate budgets and engine limits for similarity search. */
    companion object {
        /** Default number of matches returned. */
        const val DEFAULT_LIMIT = 20

        /** Default per-game diversity cap: how many matches may draw occurrences from the same game. */
        const val DEFAULT_MAX_POSITIONS_PER_GAME = 1

        /**
         * Default structural retrieval weighting, in [0.0, 1.0]: the share of candidate-retrieval weight given
         * to pawn-structure tokens, with the rest going to piece tokens.
         */
        const val DEFAULT_ALPHA = 0.60

        /** Upper bound the requested limit is clamped to (lower bound 1). */
        const val MAX_LIMIT = 100

        /** Most structural candidates pulled from the static index before BM25 scoring. */
        const val MAX_CANDIDATES = 200

        /** Default dynamic candidate budget when `chess.similarity.dynamic.candidate-budget` is not bound. */
        const val MAX_ENGINE_SHORTLIST = 100

        /** Default requested engine depth in plies; dynamic mode raises it to at least [DYNAMIC_TARGET_DEPTH]. */
        const val DEFAULT_DEPTH = 8

        /** Default requested MultiPV; dynamic mode currently always searches a single line. */
        const val DEFAULT_MULTI_PV = 1

        /** Minimum engine depth in plies for dynamic-mode query and candidate searches. */
        const val DYNAMIC_TARGET_DEPTH = 16

        /**
         * Share of the query line's own BM25 score a prepared line needs to count as similar (F227). Measured, not
         * tuned to a count: two depth-10 searches of one position reach a median of 0.56, so a line at half is about as
         * alike as the same position searched twice; on the frozen #607 puzzle pools the matches above it share the
         * query's motif four times as often as chance, and those between 0.2 and 0.3 no more often than chance.
         */
        const val MIN_DYNAMIC_SIMILARITY = 0.5
    }
}
