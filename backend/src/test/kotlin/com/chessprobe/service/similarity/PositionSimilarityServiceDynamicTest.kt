package com.chessprobe.service.similarity

import com.chessprobe.benchmark.retrieval.BenchmarkDataset
import com.chessprobe.benchmark.retrieval.CorpusPosition
import com.chessprobe.benchmark.retrieval.ReferenceLine
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.Position
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PlayedMistake
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.BatchContinuationResult
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PgnHeaderTagReader
import com.chessprobe.service.StockfishService
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionDocument
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.RelationalPawnTokenExtractor
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.Mockito.mock
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.check
import org.mockito.kotlin.eq
import org.mockito.kotlin.never
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.io.File
import java.util.UUID

class PositionSimilarityServiceDynamicTest {
    private val occurrenceRepository: PositionOccurrenceRepository = mock()
    private val corpusProvider: PersonalPositionCorpusProvider = mock()
    private val tokenExtractor = RelationalPawnTokenExtractor()
    private val scorer = PositionSimilarityScorer()
    private val urlBuilder = ChessComUrlBuilder()
    private val validator = FenPositionValidator()
    private val cache = PositionSimilarityCache()
    private val stockfishService: StockfishService = mock()
    private val concurrencyManager = SimilarityConcurrencyManager(maxConcurrentSessions = 2)
    private val dynamicScorer = DynamicTacticalScorer()
    private val gameOutcomeNormalizer = GameOutcomeNormalizer(PgnHeaderTagReader())
    private val dynamicCache = DynamicSimilarityCache()
    private val personalDynamicCorpusProvider: PersonalDynamicCorpusProvider = mock()
    private val engineAnalysisRepository: EngineAnalysisRepository = mock()
    private val queryResolver: DynamicQueryResolver = mock()
    private val verdictRepository: PositionMoveVerdictRepository = mock()

    /** The verdicts call each of [moves] a mistake in position [posId]. */
    private fun mistakes(
        posId: UUID,
        vararg moves: String,
    ) {
        whenever(verdictRepository.findPlayedMistakes(eq(account.id), any(), any(), any(), any()))
            .thenReturn(moves.map { PlayedMistake(posId, it) })
    }

    private fun queryResolves(
        fen: String,
        move: String,
    ) {
        val tokens = dynamicScorer.extractDynamicTokens(fen, listOf(move))
        whenever(queryResolver.resolve(fen)).thenReturn(QueryTokens(tokens, listOf(move), 10, QueryTokensSource.STORED))
    }

    @Test
    fun `dynamic matches keep only the times the move was a mistake`() {
        val posId = UUID.randomUUID()
        queryResolves(queryFen, "e2e4")
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    positionId = posId,
                    fen = candidateFen1,
                    canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                    sideToMove = "w",
                    terms = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4")),
                ),
            ),
        )
        val occurrences =
            listOf("best", "small", "unevaluated", "inaccuracy", "blunder").map { move ->
                createTestOccurrence(account, createTestGame(account), posId, candidateFen1, "WHITE", move, 1)
            }
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any())).thenReturn(occurrences)
        mistakes(posId, "inaccuracy", "blunder")

        val result = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals(
            listOf("inaccuracy", "blunder"),
            result.results
                .single()
                .occurrences
                .map { it.playedMove },
        )
        assertEquals(5, result.results.single().timesReached, "every time the position was reached, not only the mistakes")
    }

    /** F227: 20,798 of 21,105 positions "had a similar line" because one shared token, such as a pawn move, was enough. */
    @Test
    fun `only lines that share at least half of what sets the reported one apart are similar`() {
        val reported = "rnbq1rk1/1pb2ppp/2p1pn2/p1Pp4/1P1P4/2NBPN2/P4PPP/R1BQ1RK1 b - - 0 2"
        val line = "a5b4 c3a4 b8d7 a1b1 e6e5 d4e5 f6e4 b1b4 d7c5 a4c5 e4c5".split(" ")
        val tokens = dynamicScorer.extractDynamicTokens(reported, line)
        whenever(queryResolver.resolve(reported)).thenReturn(QueryTokens(tokens, line, 10, QueryTokensSource.STORED))
        // 10,000 public Lichess positions with their engine lines.
        val dir = File(checkNotNull(javaClass.getResource("/retrieval-benchmark/main")).toURI())
        val lines = BenchmarkDataset.readJsonlGz<ReferenceLine>(File(dir, BenchmarkDataset.DEPTH16)).associateBy { it.id }
        val corpus =
            BenchmarkDataset.readJsonlGz<CorpusPosition>(File(dir, BenchmarkDataset.POSITIONS)).map {
                PositionDocument(
                    positionId = it.id,
                    fen = it.fen,
                    canonicalFen = it.fen,
                    sideToMove = it.side,
                    terms = lines.getValue(it.id).tokens,
                )
            }
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(corpus)
        val sharesAToken = corpus.count { doc -> doc.sideToMove == "b" && doc.terms.keys.any { it in tokens } }
        assertEquals(4943, sharesAToken, "of 4,975 with Black to move")

        val strong =
            listOf(
                // ...e5, dxe5 Nxe5, Nxe5 dxe5 and ...Nxd5: the same central break and knight recaptures.
                "rnbqk2r/ppppp1bp/5np1/5p2/3P4/2NBPN2/PPP2PPP/R1BQK2R b KQkq -",
                // ...Ngxf6, ...e5, dxe5 Nxe5, Nxe5 Rxe5.
                "r2qk1nr/ppbn2pp/2p1pP2/3p1b2/3P1B2/1NP2N2/PP3PPP/R2QKB1R b KQkq -",
            )
        val weak =
            listOf(
                // A queen ending of checks: shares pawn and queen moves only.
                "8/k1q5/3p4/pQ1Bp3/3pP3/P2P2P1/1PP2PK1/8 b - -",
                // A queen taking pawns: shares captures of pawns.
                "3q1rk1/1p3ppp/p2pb3/8/4PP2/3P2Q1/P5PP/2K4R b - -",
                // One knight capture on d5, then kingside pawns.
                "r2q1rk1/ppp2ppp/1n6/3P4/8/1PNP1N2/P4QPP/R1B3K1 b - -",
            )
        val ids = corpus.associate { it.canonicalFen to it.positionId }
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any())).thenAnswer { call ->
            val asked = call.getArgument<Collection<UUID>>(1)
            (strong + weak).filter { ids.getValue(it) in asked }.map { fen ->
                createTestOccurrence(account, createTestGame(account), ids.getValue(fen), fen, "BLACK", "Kh8", 1)
            }
        }
        // A mistake does not bring an unrelated position in.
        mistakes(ids.getValue(weak.first()), "Kh8")

        val result = service.findSimilarPositions(queryFen = reported, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals(270, result.corpusSize)
        assertEquals(0, result.mistakePositionsInCorpus)
        assertEquals(strong, result.results.map { it.canonicalFen })
    }

    @Test
    fun `an analysis read that fails is an error, not an empty result`() {
        val posId = UUID.randomUUID()
        queryResolves(queryFen, "e2e4")
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    positionId = posId,
                    fen = candidateFen1,
                    canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                    sideToMove = "w",
                    terms = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4")),
                ),
            ),
        )
        mistakes(posId, "e4")
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenThrow(IllegalStateException("db down"))

        assertThrows<IllegalStateException> {
            service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)
        }
    }

    @Test
    fun `the query is resolved at the account's depth, and lines prepared to 16 or deeper are not reranked`() {
        val posId = UUID.randomUUID()
        account.preparationDepth = 16
        mistakes(posId, "e4")
        val tokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        whenever(queryResolver.resolve(queryFen, 16)).thenReturn(QueryTokens(tokens, listOf("e2e4"), 16, QueryTokensSource.STORED))
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    positionId = posId,
                    fen = candidateFen1,
                    canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                    sideToMove = "w",
                    terms = tokens,
                ),
            ),
        )
        val occurrence = createTestOccurrence(account, createTestGame(account), posId, candidateFen1, "WHITE", "e4", 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any())).thenReturn(listOf(occurrence))

        val result = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals(posId, result.results.single().positionId)
        assertEquals(null, result.fallbackReason)
        verify(stockfishService, never()).batchResolveContinuations(any(), any(), any(), anyOrNull())
    }

    private fun queryFails(reason: String) {
        whenever(queryResolver.resolve(queryFen)).thenReturn(QueryTokens(fallbackReason = reason))
    }

    private lateinit var service: PositionSimilarityService

    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testplayer")

    private val queryFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val candidateFen1 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"

    @BeforeEach
    fun setUp() {
        whenever(personalDynamicCorpusProvider.configHash(any())).thenReturn("hash")
        whenever(stockfishService.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { invocation ->
            val candsArg = invocation.getArgument<List<Pair<UUID, String>>>(1)
            BatchContinuationResult(
                queryResult =
                    ContinuationResult(
                        status = SearchStatus.COMPLETED,
                        achievedDepth = 16,
                        principalVariations = listOf(PrincipalVariation(1, listOf("g1f3"), 16)),
                    ),
                candidateResults =
                    candsArg.associate { (id, _) ->
                        id to
                            ContinuationResult(
                                status = SearchStatus.COMPLETED,
                                achievedDepth = 16,
                                principalVariations = listOf(PrincipalVariation(1, listOf("g1f3"), 16)),
                            )
                    },
                fallbackReason = null,
                shortlistedCount = candsArg.size,
                engineAttemptedCount = candsArg.size,
                engineCompletedCount = candsArg.size,
            )
        }

        service =
            PositionSimilarityService(
                corpusProvider = corpusProvider,
                occurrenceRepository = occurrenceRepository,
                tokenExtractor = tokenExtractor,
                scorer = scorer,
                urlBuilder = urlBuilder,
                validator = validator,
                cache = cache,
                gameOutcomeNormalizer = gameOutcomeNormalizer,
                dynamicCache = dynamicCache,
                personalDynamicCorpusProvider = personalDynamicCorpusProvider,
                candidateRanking =
                    DynamicCandidateRanking(
                        occurrenceRepository,
                        verdictRepository,
                        engineAnalysisRepository,
                        stockfishService,
                        concurrencyManager,
                        dynamicScorer,
                    ),
                queryResolver = queryResolver,
            )
    }

    @Test
    fun `dynamic mode takes the query tokens from the resolver, retrieves from DynamicSimilarityCache and qualifies candidates`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "g1f3")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals(1, result.results.size)
        assertEquals(posId, result.results[0].positionId)
        assertEquals(1, result.results[0].rank)
        assertTrue(result.results[0].dynamicScore > 0.0)
        verify(queryResolver).resolve(queryFen)
        verify(personalDynamicCorpusProvider).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `dynamic mode candidate qualification filters out mismatched playerColor`() {
        val posId1 = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc1 =
            PositionDocument(
                positionId = posId1,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc1))

        queryResolves(queryFen, "e2e4")
        mistakes(posId1, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ1 = createTestOccurrence(account, game, posId1, candidateFen1, playerColor = "BLACK", movePlayed = "c5", plyNumber = 3)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ1))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.results.isEmpty(), "Mismatched playerColor must be filtered out in dynamic mode")
    }

    @Test
    fun `dynamic mode candidate qualification filters out positions without occurrences`() {
        val posId1 = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc1 =
            PositionDocument(
                positionId = posId1,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc1))

        queryResolves(queryFen, "e2e4")
        mistakes(posId1, "e4", "c5", "e6")

        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(emptyList())

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.results.isEmpty(), "Candidates without occurrences must be filtered out")
    }

    @Test
    fun `dynamic mode engine failure returns clean fallbackReason without running structural search`() {
        queryFails("ENGINE_FAILED")

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals("ENGINE_FAILED", result.fallbackReason)
        assertEquals(SearchStatus.FAILED, result.queryStatus)
        assertTrue(result.results.isEmpty())
        verifyNoInteractions(corpusProvider)
    }

    @Test
    fun `dynamic mode with no permit for the query returns the reason without reading the corpus`() {
        queryFails("CAPACITY_EXCEEDED")

        val result = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals("CAPACITY_EXCEEDED", result.fallbackReason)
        assertTrue(result.results.isEmpty())
        verifyNoInteractions(stockfishService)
        verifyNoInteractions(corpusProvider)
    }

    @Test
    fun `dynamic mode cache-first resolution bypasses stockfish batch for candidates present in engineAnalysisRepository with depth 16`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        val analysis = EngineAnalysis(position = Position(id = posId, fen = candidateFen1, hash = "h"), depth = 16, bestMove = "g1f3")
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenReturn(listOf(analysis))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals(1, result.results.size)
        assertEquals(16, result.results[0].achievedDepth)
        assertEquals(SearchStatus.COMPLETED, result.results[0].searchStatus)
        verify(stockfishService, never()).batchResolveContinuations(any(), any(), any(), anyOrNull())
    }

    @Test
    fun `dynamic mode reanalyzes uncached candidate at depth 16 via stockfish batch`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(queryFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult = ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("e2e4"), 16))),
                candidateResults =
                    mapOf(
                        posId to ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("g1f3"), 16))),
                    ),
                fallbackReason = null,
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 1,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals(1, result.results.size)
        assertEquals(16, result.results[0].achievedDepth)
        verify(stockfishService).batchResolveContinuations(eq(queryFen), eq(listOf(posId to dynDoc.canonicalFen)), any(), anyOrNull())
    }

    @Test
    fun `dynamic mode evaluates query FEN at most once by forwarding pre-resolved query continuation to batchResolveContinuations`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        service.findSimilarPositions(
            queryFen = queryFen,
            account = account,
            mode = SimilarityRetrievalMode.DYNAMIC,
        )

        verify(queryResolver, times(1)).resolve(queryFen)
        verify(stockfishService).batchResolveContinuations(
            eq(queryFen),
            eq(listOf(posId to dynDoc.canonicalFen)),
            any(),
            check { continuation ->
                assertEquals(SearchStatus.COMPLETED, continuation?.status)
                assertEquals(10, continuation?.achievedDepth)
                assertEquals(listOf("e2e4"), continuation?.principalVariations?.firstOrNull()?.moves)
            },
        )
    }

    @Test
    fun `dynamic mode batch timeout falls back cleanly to stage 1 candidates directly`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(queryFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult = ContinuationResult(SearchStatus.INTERRUPTED, 0, emptyList()),
                candidateResults = emptyMap(),
                fallbackReason = "TIMEOUT",
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 0,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals("TIMEOUT", result.fallbackReason)
        assertEquals(SearchStatus.INTERRUPTED, result.queryStatus)
        assertEquals(1, result.results.size)
        assertEquals(10, result.results[0].achievedDepth)
        assertEquals(SearchStatus.INTERRUPTED, result.results[0].searchStatus)
    }

    @Test
    fun `dynamic similarity retrieval handles SAN candidate moves via fallback without throwing`() {
        val testFen = "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq c3 0 2"
        val posId = UUID.randomUUID()
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "b",
                terms = mapOf("!-p" to 1.0),
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(testFen, "e6")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "BLACK", movePlayed = "e6", plyNumber = 2)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(testFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult =
                    ContinuationResult(
                        status = SearchStatus.COMPLETED,
                        achievedDepth = 16,
                        principalVariations = listOf(PrincipalVariation(1, listOf("e6"), 16)),
                    ),
                candidateResults =
                    mapOf(
                        posId to
                            ContinuationResult(
                                status = SearchStatus.COMPLETED,
                                achievedDepth = 16,
                                principalVariations = listOf(PrincipalVariation(1, listOf("e6"), 16)),
                            ),
                    ),
                fallbackReason = null,
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 1,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = testFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals(SearchStatus.COMPLETED, result.queryStatus)
    }

    @Test
    fun `dynamic similarity retrieval results are identical regardless of alpha parameter value`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )

        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "g1f3")
        mistakes(posId, "e4", "c5", "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        val resultAlpha0 =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
                alpha = 0.0,
            )

        val resultAlpha1 =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
                alpha = 1.0,
            )

        assertEquals(resultAlpha0.results.size, resultAlpha1.results.size)
        assertEquals(resultAlpha0.results[0].positionId, resultAlpha1.results[0].positionId)
        assertEquals(resultAlpha0.results[0].dynamicScore, resultAlpha1.results[0].dynamicScore)
        assertEquals(resultAlpha0.results[0].score, resultAlpha1.results[0].score)
    }
}
