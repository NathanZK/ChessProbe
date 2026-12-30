package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PlayedMistake
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.BatchContinuationResult
import com.chessprobe.service.StockfishService
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.ScoredCandidate
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argumentCaptor
import org.mockito.kotlin.never
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.util.UUID

/** The rerank of the shortlist and the mistake filter that walks the ranking after it. */
class DynamicCandidateRankingTest {
    private val occurrenceRepository: PositionOccurrenceRepository = mock()
    private val verdictRepository: PositionMoveVerdictRepository = mock()
    private val engineAnalysisRepository: EngineAnalysisRepository = mock()
    private val stockfishService: StockfishService = mock()
    private val permits = SimilarityConcurrencyManager(maxConcurrentSessions = 1)
    private val ranking =
        DynamicCandidateRanking(
            occurrenceRepository,
            verdictRepository,
            engineAnalysisRepository,
            stockfishService,
            permits,
            DynamicTacticalScorer(),
        )
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testplayer")
    private val fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"
    private val corpus = List(8) { ScoredCandidate(UUID.randomUUID(), fen, 10.0 - it) }
    private val ids = corpus.map { it.positionId }

    private fun request(
        shortlist: Int = 3,
        limit: Int = 10,
        maxPerGame: Int = 0,
        preparationDepth: Int = 10,
    ) = DynamicSelectionRequest(
        accountId = account.id,
        queryFen = fen,
        query = QueryTokens(moves = listOf("g1f3"), depth = 10),
        playerColor = "WHITE",
        preparationDepth = preparationDepth,
        configHash = "hash",
        targetDepth = 16,
        shortlistSize = shortlist,
        limit = limit,
        maxPositionsPerGame = maxPerGame,
        excludeGameId = null,
    )

    /** The account lost by playing e4 in each of [positions], each in its own game unless [game] is given. */
    private fun mistakesIn(
        positions: List<UUID>,
        game: Game? = null,
    ) {
        whenever(verdictRepository.findPlayedMistakes(any(), any(), any(), any(), any()))
            .thenReturn(positions.map { PlayedMistake(it, "e4") })
        val occurrences =
            positions.associateWith {
                createTestOccurrence(account, game ?: createTestGame(account), it, fen, movePlayed = "e4")
            }
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(any(), any())).thenAnswer { inv ->
            inv.getArgument<Collection<UUID>>(1).mapNotNull<UUID, PositionOccurrence> { occurrences[it] }
        }
    }

    private fun deepLines(positions: List<UUID>) {
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenReturn(
            positions.map { EngineAnalysis(position = Position(id = it, fen = fen, hash = "h-$it"), depth = 16, bestMove = "g1f3") },
        )
    }

    private fun batchReturns(fallbackReason: String? = null) {
        whenever(stockfishService.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { inv ->
            val candidates = inv.getArgument<List<Pair<UUID, String>>>(1)
            val line = ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("g1f3"), 16)))
            val status = if (fallbackReason == null) line else ContinuationResult(SearchStatus.INTERRUPTED, 0, emptyList())
            BatchContinuationResult(
                status,
                if (fallbackReason == null) candidates.associate { (id, _) -> id to line } else emptyMap(),
                fallbackReason,
                candidates.size,
                candidates.size,
                candidates.size,
            )
        }
    }

    private fun DynamicSelection.ids() = matches.map { it.candidate.positionId }

    @Test
    fun `the filter walks past the shortlist until the limit is filled`() {
        mistakesIn(listOf(ids[1], ids[4], ids[6], ids[7]))
        deepLines(ids.take(3))

        val selection = ranking.select(request(limit = 3), corpus)

        assertEquals(listOf(ids[1], ids[4], ids[6]), selection.ids())
        assertEquals(4, selection.mistakePositionsInCorpus)
        assertEquals(listOf(16, 10, 10), selection.matches.map { it.candidate.achievedDepth })
        assertEquals(List(3) { SearchStatus.COMPLETED }, selection.matches.map { it.candidate.status })
    }

    @Test
    fun `the reranked pool is the same unfiltered shortlist with and without deep lines`() {
        mistakesIn(listOf(ids[7]))
        batchReturns()
        ranking.select(request(), corpus)
        deepLines(ids.take(3))
        ranking.select(request(), corpus)

        val pools = argumentCaptor<Set<UUID>>()
        verify(engineAnalysisRepository, times(2)).findByPositionIdInWithMoveEvaluations(pools.capture())
        assertEquals(List(2) { ids.take(3).toSet() }, pools.allValues)
    }

    @Test
    fun `up to five unsearched shortlist positions are searched, more skip the rerank`() {
        mistakesIn(ids)
        batchReturns()

        assertEquals(null, ranking.select(request(shortlist = 5), corpus).fallbackReason)
        val skipped = ranking.select(request(shortlist = 6), corpus)

        assertEquals("RERANK_SKIPPED", skipped.fallbackReason)
        assertEquals(ids, skipped.ids())
        assertEquals(SearchStatus.COMPLETED, skipped.queryStatus)
        assertEquals(List(8) { 10 }, skipped.matches.map { it.candidate.achievedDepth })
        verify(stockfishService, times(1)).batchResolveContinuations(any(), any(), any(), anyOrNull())
    }

    @Test
    fun `lines prepared as deep as the rerank keep their order, with no search and no reason`() {
        mistakesIn(ids)

        val selection = ranking.select(request(preparationDepth = 16), corpus)

        assertEquals(null, selection.fallbackReason)
        assertEquals(ids, selection.ids())
        assertEquals(List(8) { 16 }, selection.matches.map { it.candidate.achievedDepth })
        verify(stockfishService, never()).batchResolveContinuations(any(), any(), any(), anyOrNull())
    }

    @Test
    fun `a batch that times out keeps the first stage order and says why`() {
        mistakesIn(ids)
        batchReturns(fallbackReason = "TIMEOUT")

        val selection = ranking.select(request(), corpus)

        assertEquals("TIMEOUT", selection.fallbackReason)
        assertEquals(ids, selection.ids())
        assertEquals(
            List(3) { SearchStatus.INTERRUPTED } + List(5) { SearchStatus.COMPLETED },
            selection.matches.map { it.candidate.status },
        )
    }

    @Test
    fun `no free permit keeps the first stage order and says why`() {
        mistakesIn(ids)

        val selection =
            permits.withPermitOrFallback(
                onPermitAcquired = { ranking.select(request(), corpus) },
                onCapacityExceeded = { error("no permit") },
            )

        assertEquals("CAPACITY_EXCEEDED", selection.fallbackReason)
        assertEquals(ids, selection.ids())
        verifyNoInteractions(stockfishService)
    }

    @Test
    fun `the per-game cap still fills the limit from other games`() {
        val shared = createTestGame(account)
        mistakesIn(ids, shared)
        val others = ids.drop(5).map { createTestOccurrence(account, createTestGame(account), it, fen, movePlayed = "e4") }
        val crowded = ids.take(5).map { createTestOccurrence(account, shared, it, fen, movePlayed = "e4") }
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(any(), any())).thenReturn(crowded + others)
        deepLines(ids.take(3))

        val selection = ranking.select(request(limit = 3, maxPerGame = 1), corpus)

        assertEquals(3, selection.matches.size)
        assertEquals(
            1,
            selection.matches.count { match ->
                match.occurrences
                    .single()
                    .game.id == shared.id
            },
        )
    }

    @Test
    fun `positions without a mistake fill what the mistakes leave, after them and in their own order`() {
        mistakesIn(ids)
        whenever(verdictRepository.findPlayedMistakes(any(), any(), any(), any(), any()))
            .thenReturn(listOf(PlayedMistake(ids[5], "e4"), PlayedMistake(ids[7], "e4")))

        val selection = ranking.select(request(limit = 5, preparationDepth = 16), corpus)

        assertEquals(listOf(ids[5], ids[7], ids[0], ids[1], ids[2]), selection.ids())
        assertEquals(listOf(true, true, false, false, false), selection.matches.map { it.mistake })
        assertEquals(2, selection.mistakePositionsInCorpus)
    }

    @Test
    fun `a position whose mistake cannot be listed is kept for its clean games, without the mark`() {
        val left = createTestGame(account)
        val shared = createTestGame(account)
        whenever(verdictRepository.findPlayedMistakes(any(), any(), any(), any(), any()))
            .thenReturn(ids.take(3).map { PlayedMistake(it, "e4") })
        val played =
            listOf(
                createTestOccurrence(account, shared, ids[0], fen, movePlayed = "e4"),
                // Its mistake is in a game that is already listed, and this one's in the game searched from.
                createTestOccurrence(account, shared, ids[1], fen, movePlayed = "e4"),
                createTestOccurrence(account, createTestGame(account), ids[1], fen, movePlayed = "d4"),
                createTestOccurrence(account, left, ids[2], fen, movePlayed = "e4"),
                createTestOccurrence(account, createTestGame(account), ids[2], fen, movePlayed = "d4"),
            )
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(any(), any())).thenAnswer { inv ->
            played.filter { it.position.id in inv.getArgument<Collection<UUID>>(1) }
        }

        val request = request(maxPerGame = 1, preparationDepth = 16).copy(excludeGameId = left.id)
        val selection = ranking.select(request, corpus)

        assertEquals(ids.take(3), selection.ids())
        assertEquals(listOf(true, false, false), selection.matches.map { it.mistake })
        assertEquals(listOf("e4", "d4", "d4"), selection.matches.map { it.occurrences.single().movePlayed })
    }

    @Test
    fun `a candidate whose search failed still has the preparation's depth`() {
        mistakesIn(ids)
        deepLines(ids.take(2))
        whenever(stockfishService.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { inv ->
            val candidates = inv.getArgument<List<Pair<UUID, String>>>(1)
            BatchContinuationResult(
                ContinuationResult(SearchStatus.COMPLETED, 16, emptyList()),
                candidates.associate { (id, _) -> id to ContinuationResult(SearchStatus.FAILED, 0, emptyList()) },
                null,
                candidates.size,
                candidates.size,
                0,
            )
        }

        val depths = ranking.select(request(), corpus).matches.associate { it.candidate.positionId to it.candidate.achievedDepth }

        assertEquals(listOf(16, 16, 10), ids.take(3).map { depths[it] })
    }

    @Test
    fun `a corpus without a mistake runs no engine and is listed as it is ranked`() {
        mistakesIn(ids)
        whenever(verdictRepository.findPlayedMistakes(any(), any(), any(), any(), any())).thenReturn(emptyList())

        val selection = ranking.select(request(limit = 3), corpus)

        assertEquals(ids.take(3), selection.ids())
        assertEquals(0, selection.mistakePositionsInCorpus)
        assertEquals(listOf(10, 10, 10), selection.matches.map { it.candidate.achievedDepth })
        verifyNoInteractions(stockfishService, engineAnalysisRepository)
    }
}
