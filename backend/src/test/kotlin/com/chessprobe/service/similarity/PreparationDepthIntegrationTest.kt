package com.chessprobe.service.similarity

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.ReusableEngine
import com.chessprobe.service.StockfishService
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.service.clustering.MoveVerdictService
import com.chessprobe.service.clustering.PreparationConfig
import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionAnalysisOutcome
import com.chessprobe.testsupport.AbstractContinuationPreparationTest
import com.chessprobe.testsupport.WeaknessTestFixtures
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.verify
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.data.domain.PageRequest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/** Preparing accounts at their own depths, against PostgreSQL with a scripted engine. */
class PreparationDepthIntegrationTest : AbstractContinuationPreparationTest() {
    @Autowired
    private lateinit var verdictRepository: PositionMoveVerdictRepository

    @Autowired
    private lateinit var accountRepository: ChessAccountRepository

    /** Depth of every nominal search the engine was asked for. */
    private val searches = CopyOnWriteArrayList<Int>()
    private val dynamicCache = DynamicSimilarityCache()
    private var worker: DynamicContinuationCoordinator? = null
    private val positions = mutableListOf<Position>()

    private val engine: StockfishService =
        mock {
            on { analyzeFullPv(any(), any(), any(), anyOrNull(), any(), anyOrNull(), anyOrNull()) } doAnswer { inv ->
                val depth = inv.getArgument<Int>(1)
                searches += depth
                val move =
                    Board()
                        .apply { loadFromFen(inv.getArgument(0)) }
                        .legalMoves()
                        .first()
                        .toString()
                FullPvAnalysisResult(depth, listOf(move), evalCentipawns = 0)
            }
            on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>(), anyOrNull<ReusableEngine>()) } doAnswer { inv ->
                val fen = inv.getArgument<String>(0)
                PvContinuationResult(
                    fen,
                    fen,
                    emptyList(),
                    emptyList(),
                    null,
                    0,
                    false,
                    com.chessprobe.domain.continuation.TerminationReason.QUIET_STOP,
                )
            }
        }

    @AfterEach
    fun cleanUpDepthRows() {
        worker?.destroy()
        positions.forEach {
            jdbcTemplate.update("DELETE FROM position_move_verdict WHERE position_id = ?", it.id)
            jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE position_id = ?", it.id)
        }
    }

    private fun startWorker(): DynamicContinuationCoordinator {
        val digest = "digest-" + UUID.randomUUID()
        return DynamicContinuationCoordinator(
            artifactRepository = artifactRepository,
            positionRepository = positionRepository,
            stockfishService = engine,
            properties = PositionClusteringProperties(),
            transactionTemplate = transactionTemplate,
            engineDigestProvider = { digest },
            moveVerdictService = MoveVerdictService(verdictRepository, artifactRepository, positionRepository, engine),
        ).also { worker = it }
    }

    private fun preparation(coordinator: DynamicContinuationCoordinator) =
        SimilarityPreparationService(
            artifactRepository,
            occurrenceRepository,
            coordinator,
            transactionTemplate,
            verdictRepository,
            accountRepository,
            dynamicCache,
        )

    private fun setDepth(
        account: ChessAccount,
        depth: Int,
    ) = transactionTemplate.executeWithoutResult { accountRepository.updatePreparationDepth(account.id, depth) }

    private fun awaitChecked(
        preparation: SimilarityPreparationService,
        account: ChessAccount,
    ) {
        val deadline = System.currentTimeMillis() + 60_000
        while (preparation.progress(account.id).checkedPositions < 1 && System.currentTimeMillis() < deadline) {
            TimeUnit.MILLISECONDS.sleep(100)
        }
        assertEquals(1, preparation.progress(account.id).checkedPositions)
    }

    private fun played(account: ChessAccount): Position = play(account).also { positions += it }

    @Test
    fun `two accounts sharing a position at different depths each get their own line, verdict and corpus`() {
        val shallow = newAccount()
        val deep = newAccount()
        setDepth(deep, 12)
        val shared = played(shallow)
        val game = gameRepository.save(WeaknessTestFixtures.createGame(account = deep))
        occurrenceRepository.save(WeaknessTestFixtures.createOccurrence(game = game, position = shared, account = deep))
        val coordinator = startWorker()
        val preparation = preparation(coordinator)

        preparation.prepare(shallow.id)
        preparation.prepare(deep.id)
        awaitChecked(preparation, shallow)
        awaitChecked(preparation, deep)

        assertEquals(10, preparation.progress(shallow.id).depth)
        assertEquals(12, preparation.progress(deep.id).depth)
        assertTrue(searches.containsAll(listOf(10, 12)))
        val corpus =
            JpaPersonalDynamicCorpusProvider(occurrenceRepository, artifactRepository, DynamicTacticalScorer()) {
                coordinator.config(it).configHash
            }

        fun outcome(account: ChessAccount) =
            corpus
                .loadPersonalDynamicPositions(accountRepository.findById(account.id).orElseThrow())
                .single()
                .analysisOutcome
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", coordinator.config(12).configHash)
        assertNotEquals(PositionAnalysisOutcome.UNANALYZED, outcome(shallow))
        assertEquals(PositionAnalysisOutcome.UNANALYZED, outcome(deep))
    }

    @Test
    fun `switching depth drops the cached index, and switching back does no work`() {
        val account = newAccount()
        val position = played(account)
        val coordinator = startWorker()
        val preparation = preparation(coordinator)
        preparation.prepare(account.id)
        awaitChecked(preparation, account)
        dynamicCache.getOrBuild(account.id) { DynamicInvertedIndex(emptyList()) }

        preparation.changeDepth(account.id, 12)

        assertNull(dynamicCache.get(account.id))
        awaitChecked(preparation, account)
        val searchesSoFar = searches.size

        preparation.changeDepth(account.id, 10)

        assertEquals(PreparationProgress(PreparationState.READY, 1, 1, 1, 10), preparation.progress(account.id))
        TimeUnit.MILLISECONDS.sleep(500)
        assertEquals(searchesSoFar, searches.size)
        assertEquals(
            PositionContinuationStatus.COMPLETED,
            artifactRepository.findByPositionIdAndConfigHash(position.id, coordinator.config(12).configHash)?.status,
        )
    }

    @Test
    fun `the sweep and the verdict pass leave a depth alone once nobody who played the position has it selected`() {
        val account = newAccount()
        val position = played(account)
        artifact(position, PositionContinuationStatus.PENDING)
        val orphan = positionRepository.save(WeaknessTestFixtures.createPosition()).also { positions += it }
        artifact(orphan, PositionContinuationStatus.PENDING)

        fun eligible() =
            positionRepository
                .findEligiblePositionsForContinuation(configHash, 12, Instant.now(), 3, PageRequest.of(0, 100))
                .map { it.id }
                .toSet()

        assertEquals(setOf(orphan.id), eligible())
        assertTrue(positionRepository.isWantedOnlyAtOtherDepths(position.id, 12))
        assertFalse(positionRepository.isWantedOnlyAtOtherDepths(orphan.id, 12))

        setDepth(account, 12)

        assertEquals(setOf(position.id, orphan.id), eligible())
        assertTrue(12 in positionRepository.findSelectedPreparationDepths())
        jdbcTemplate.update("UPDATE position_continuation_artifact SET status = 'COMPLETED' WHERE config_hash = ?", configHash)

        fun awaiting(depth: Int) = verdictRepository.findPositionIdsAwaitingVerdict(configHash, depth, 3, PageRequest.of(0, 100))

        assertEquals(listOf(position.id), awaiting(12))
        assertEquals(emptyList<UUID>(), awaiting(10))
    }

    @Test
    fun `at start-up an account is prepared again under its own depth's configuration`() {
        val account = newAccount()
        setDepth(account, 14)
        val position = played(account)
        val coordinator: DynamicContinuationCoordinator =
            mock {
                on { selectedDepths() } doReturn listOf(14)
                on { config(14) } doReturn PreparationConfig(14, configHash, 1000)
            }

        preparation(coordinator).prepareUnpreparedAccounts()

        verify(coordinator).enqueuePositions(eq(listOf(position.id)), eq(14))
    }
}
