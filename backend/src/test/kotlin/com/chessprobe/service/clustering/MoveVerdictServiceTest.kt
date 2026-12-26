package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.MoveVerdictReason
import com.chessprobe.domain.clustering.MoveVerdictStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.clustering.PositionMoveVerdictRepository
import com.chessprobe.service.EngineCapacityException
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.ReusableEngine
import com.chessprobe.service.StockfishService
import com.chessprobe.service.similarity.DynamicSimilarityCache
import com.chessprobe.service.similarity.PreparationState
import com.chessprobe.service.similarity.SimilarityPreparationService
import com.chessprobe.testsupport.AbstractContinuationPreparationTest
import com.chessprobe.testsupport.WeaknessTestFixtures
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

private const val BLACK_TO_MOVE = "4k3/4p3/8/8/8/8/8/4K3 b - - 0 1"
private const val DEPTH = 10

/** Judging played moves at preparation depth, against PostgreSQL with a scripted engine. */
class MoveVerdictServiceTest : AbstractContinuationPreparationTest() {
    @Autowired
    private lateinit var accountRepository: ChessAccountRepository

    @Autowired
    private lateinit var verdictRepository: PositionMoveVerdictRepository

    /** Root moves asked of the engine, in order; `null` is an unrestricted search. */
    private val searches = CopyOnWriteArrayList<String?>()
    private val answers = mutableMapOf<String?, FullPvAnalysisResult>()
    private val positions = mutableListOf<Position>()
    private var coordinator: DynamicContinuationCoordinator? = null

    private val engine: StockfishService =
        mock {
            on { analyzeFullPv(any(), any(), any(), anyOrNull(), any(), anyOrNull(), anyOrNull()) } doAnswer { inv ->
                val move = inv.getArgument<String?>(6)
                searches += move
                answers[move] ?: cp(30, firstMove(inv.getArgument(0)))
            }
            on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>(), anyOrNull<ReusableEngine>()) } doAnswer { inv ->
                val fen = inv.getArgument<String>(0)
                PvContinuationResult(fen, fen, emptyList(), emptyList(), null, 0, false, TerminationReason.QUIET_STOP)
            }
        }

    private val service by lazy { MoveVerdictService(verdictRepository, artifactRepository, positionRepository, engine) }

    @AfterEach
    fun cleanUpVerdicts() {
        coordinator?.destroy()
        coordinator?.let {
            jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", it.defaultConfigHash)
        }
        positions.forEach { jdbcTemplate.update("DELETE FROM position_move_verdict WHERE position_id = ?", it.id) }
    }

    private fun firstMove(fen: String) =
        Board()
            .apply { loadFromFen(fen) }
            .legalMoves()
            .first()
            .toString()

    private fun cp(
        value: Int,
        move: String = "a1a2",
    ) = FullPvAnalysisResult(DEPTH, listOf(move), evalCentipawns = value)

    private fun mate(value: Int) = FullPvAnalysisResult(DEPTH, listOf("a1a2"), isMate = true, mateDepth = value)

    private fun played(
        fen: String,
        vararg moves: String,
        account: ChessAccount = newAccount(),
    ): Position {
        val position = positionRepository.save(WeaknessTestFixtures.createPosition(fen = fen)).also { positions += it }
        moves.forEach {
            val game = gameRepository.save(WeaknessTestFixtures.createGame(account = account))
            occurrenceRepository.save(
                WeaknessTestFixtures.createOccurrence(game = game, position = position, account = account, movePlayed = it),
            )
        }
        return position
    }

    private fun line(
        position: Position,
        nominal: String,
        bestCp: Int? = null,
        bestMate: Int? = null,
        resolution: TacticalResolutionStatus = TacticalResolutionStatus.RESOLVED_QUIET,
    ) = artifactRepository.save(
        PositionContinuationArtifact(
            positionId = position.id,
            configHash = configHash,
            status = PositionContinuationStatus.COMPLETED,
            resolutionStatus = resolution,
            achievedDepth = DEPTH,
            nominalMoves = nominal,
            bestEvalCp = bestCp,
            bestEvalMate = bestMate,
        ),
    )

    private fun judge(
        budgetMs: Long = 60_000,
        mayContinue: () -> Boolean = { true },
    ) = service.judgeBatch(configHash, DEPTH, budgetMs, mayContinue = mayContinue)

    private fun verdicts(position: Position): Map<String, PositionMoveVerdict> =
        verdictRepository.findByPositionIdInAndConfigHash(listOf(position.id), configHash).associateBy { it.move }

    @Test
    fun `with Black to move the scores are not negated, and a missing best score is searched once and stored`() {
        val position = played(BLACK_TO_MOVE, "e5", "e6", "Kd8")
        val artifact = line(position, "e7e5", resolution = TacticalResolutionStatus.INCOMPLETE_LIMIT)
        answers[null] = cp(40)
        answers["e7e6"] = cp(-90)
        answers["e8d8"] = cp(10)

        assertEquals(3, judge())

        val result = verdicts(position)
        assertEquals(1.30, result.getValue("e6").evalLoss!!, 1e-9)
        assertEquals(-90, result.getValue("e6").evalCp)
        assertEquals(0.30, result.getValue("Kd8").evalLoss!!, 1e-9)
        assertEquals(0.0, result.getValue("e5").evalLoss)
        assertEquals(1, searches.count { it == null })
        assertEquals(3, searches.size)
        assertEquals(40, artifactRepository.findById(artifact.id).get().bestEvalCp)
        assertEquals(
            0,
            jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM engine_analysis WHERE position_id = ?",
                Int::class.java,
                position.id,
            ),
        )
        assertEquals(0, judge())
    }

    @Test
    fun `with no free engine slot nothing is written and the batch ends`() {
        val position = played(BLACK_TO_MOVE, "e6", "Kd8")
        line(position, "e7e5", bestCp = 40)
        // A second position: a batch that only skipped the first would ask the engine again.
        line(played("4k3/4p3/8/8/8/8/8/3K4 b - - 0 1", "e6"), "e7e5", bestCp = 40)
        whenever(engine.analyzeFullPv(any(), any(), any(), anyOrNull(), any(), anyOrNull(), anyOrNull()))
            .thenAnswer {
                searches += "busy"
                throw EngineCapacityException("busy")
            }

        assertEquals(0, judge())

        assertEquals(emptyMap<String, PositionMoveVerdict>(), verdicts(position))
        assertEquals(1, searches.size)
    }

    @Test
    fun `a best move played is judged without any search`() {
        val position = played(BLACK_TO_MOVE, "e5")
        line(position, "e7e5")

        judge()

        assertEquals(0.0, verdicts(position).getValue("e5").evalLoss)
        assertEquals(emptyList<String?>(), searches.toList())
    }

    @Test
    fun `mate scores are compared from the mover's side`() {
        val winning = played(BLACK_TO_MOVE, "e6", "Kd8")
        line(winning, "e7e5", bestMate = 2)
        answers["e7e6"] = cp(100)
        answers["e8d8"] = mate(-1)

        judge()

        assertEquals(12.0, verdicts(winning).getValue("e6").evalLoss!!, 1e-9)
        assertEquals(19.5, verdicts(winning).getValue("Kd8").evalLoss!!, 1e-9)
        assertEquals(-1, verdicts(winning).getValue("Kd8").evalMate)

        val losing = played(BLACK_TO_MOVE, "e6")
        line(losing, "e7e5", bestMate = -3)
        answers["e7e6"] = cp(-50)

        judge()

        val verdict = verdicts(losing).getValue("e6")
        assertEquals(MoveVerdictStatus.NO_VERDICT, verdict.status)
        assertEquals(MoveVerdictReason.NO_COMPARABLE_SCORE, verdict.reason)
        assertNull(verdict.evalLoss)
    }

    @Test
    fun `castling and promotion are searched as UCI, and an illegal move is settled without a search`() {
        val castling = played("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1", "O-O")
        line(castling, "a1a2", bestCp = 30)
        val promotion = played("7k/P7/8/8/8/8/8/4K3 w - - 0 1", "a8=N", "Qh5")
        line(promotion, "a7a8q", bestCp = 900)

        judge()

        assertEquals(setOf<String?>("e1g1", "a7a8n"), searches.toSet())
        assertEquals(MoveVerdictStatus.EVALUATED, verdicts(castling).getValue("O-O").status)
        assertEquals(MoveVerdictStatus.EVALUATED, verdicts(promotion).getValue("a8=N").status)
        assertEquals(MoveVerdictReason.ILLEGAL_MOVE, verdicts(promotion).getValue("Qh5").reason)
    }

    @Test
    fun `a search short of depth is retried and settled after three attempts`() {
        val position = played(BLACK_TO_MOVE, "e6")
        line(position, "e7e5", bestCp = 30)
        answers["e7e6"] = FullPvAnalysisResult(4, listOf("e7e6"), evalCentipawns = 0)

        repeat(PositionMoveVerdict.MAX_ATTEMPTS) { assertEquals(1, judge()) }

        val verdict = verdicts(position).getValue("e6")
        assertEquals(MoveVerdictStatus.FAILED, verdict.status)
        assertEquals(MoveVerdictReason.ENGINE_ERROR, verdict.reason)
        assertEquals(PositionMoveVerdict.MAX_ATTEMPTS, verdict.attempts)
        assertEquals(0, judge())
    }

    @Test
    fun `a search that used its budget is a timeout, and a later success replaces the failure`() {
        val position = played(BLACK_TO_MOVE, "e6")
        line(position, "e7e5")
        answers[null] = FullPvAnalysisResult(4, listOf("e7e5"), evalCentipawns = 0)

        judge(budgetMs = 0)

        assertEquals(MoveVerdictReason.TIMEOUT, verdicts(position).getValue("e6").reason)
        answers.remove(null)

        judge()

        val verdict = verdicts(position).getValue("e6")
        assertEquals(MoveVerdictStatus.EVALUATED, verdict.status)
        assertNull(verdict.reason)
        assertEquals(2, verdict.attempts)
    }

    @Test
    fun `nothing is written when the engine never ran`() {
        val position = played(BLACK_TO_MOVE, "e6", "Kd8")
        line(position, "e7e5", bestCp = 30)
        answers["e7e6"] = FullPvAnalysisResult(0, emptyList(), engineStarted = false)
        answers["e8d8"] = answers.getValue("e7e6")

        assertEquals(0, judge())
        assertEquals(1, searches.size)
        assertEquals(emptyMap<String, PositionMoveVerdict>(), verdicts(position))
    }

    @Test
    fun `an interrupted batch keeps the finished moves and resumes with the rest`() {
        val position = played(BLACK_TO_MOVE, "e6", "Kd8")
        line(position, "e7e5", bestCp = 30)
        var allowed = 1

        assertEquals(1, judge { allowed-- > 0 })
        assertEquals(1, verdicts(position).size)

        assertEquals(1, judge())
        assertEquals(2, verdicts(position).size)
        assertEquals(2, searches.size)
    }

    @Test
    fun `progress counts positions whose every played move has a final verdict`() {
        val account = newAccount()
        val done = played(BLACK_TO_MOVE, "e5", account = account)
        line(done, "e7e5", bestCp = 30)
        val failing = played(BLACK_TO_MOVE, "e5", "e6", account = account)
        line(failing, "e7e5", bestCp = 30)
        answers["e7e6"] = FullPvAnalysisResult(1, listOf("e7e6"), evalCentipawns = 0)
        val preparation =
            SimilarityPreparationService(
                artifactRepository,
                occurrenceRepository,
                mock { on { config(any()) }.thenReturn(PreparationConfig(DEPTH, configHash, 1000)) },
                transactionTemplate,
                verdictRepository,
                accountRepository,
                DynamicSimilarityCache(),
            )

        judge()
        assertEquals(1, preparation.progress(account.id).checkedPositions)

        repeat(PositionMoveVerdict.MAX_ATTEMPTS - 1) { judge() }
        assertEquals(2, preparation.progress(account.id).checkedPositions)
    }

    @Test
    fun `the worker prepares every line first, storing its score, and then judges the moves`() {
        val account = newAccount()
        val first = played("4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1", "g4", account = account)
        val second = played("4k3/8/8/8/8/8/7P/R3K3 w - - 0 1", "h4", account = account)
        val digest = "digest-" + UUID.randomUUID()
        val worker =
            DynamicContinuationCoordinator(
                artifactRepository = artifactRepository,
                positionRepository = positionRepository,
                stockfishService = engine,
                properties = PositionClusteringProperties(),
                transactionTemplate = transactionTemplate,
                engineDigestProvider = { digest },
                moveVerdictService = service,
            ).also { coordinator = it }
        val preparation =
            SimilarityPreparationService(
                artifactRepository,
                occurrenceRepository,
                worker,
                transactionTemplate,
                verdictRepository,
                accountRepository,
                DynamicSimilarityCache(),
            )

        preparation.prepare(account.id)

        val deadline = System.currentTimeMillis() + 60_000
        while (preparation.progress(account.id).checkedPositions < 2 && System.currentTimeMillis() < deadline) {
            TimeUnit.MILLISECONDS.sleep(100)
        }
        assertEquals(PreparationState.READY, preparation.progress(account.id).state)
        assertEquals(2, preparation.progress(account.id).checkedPositions)
        assertEquals(listOf(true, true, false, false), searches.map { it == null })
        listOf(first, second).forEach {
            assertEquals(30, artifactRepository.findByPositionIdAndConfigHash(it.id, worker.defaultConfigHash)?.bestEvalCp)
        }
    }
}
