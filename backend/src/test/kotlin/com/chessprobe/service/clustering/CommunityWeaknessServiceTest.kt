package com.chessprobe.service.clustering

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.MoveVerdictStatus
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.chessprobe.dto.ErrorRates
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PgnHeaderTagReader
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.time.Instant
import java.util.UUID

class CommunityWeaknessServiceTest {
    private val decisionTimingPolicy = DecisionTimingPolicy()
    private val communityWeaknessService =
        CommunityWeaknessService(decisionTimingPolicy, GameOutcomeNormalizer(PgnHeaderTagReader()))

    /** One position per entry, each with one move of that loss (null: settled without one) in game `index % games`. */
    private fun profile(
        losses: List<Double?>,
        games: Int = 2,
        pending: Int = 0,
    ): CommunityWeaknessProfile {
        val played = List(games) { createGame(timeControl = "BLITZ") }
        val all = losses + List(pending) { null }
        val occurrences = all.indices.map { createOccurrence(played[it % games], createPosition(), plyNumber = it) }
        val checks =
            occurrences
                .mapIndexed { i, occurrence ->
                    val own = all[i]?.let { mapOf(occurrence.movePlayed to it) }.orEmpty()
                    occurrence.position.id to PositionCheck(own, pending = i >= losses.size)
                }.toMap()
        return communityWeaknessService.profileCommunity(createCluster(size = all.size), occurrences, checks, "player")
    }

    @Test
    fun `10 mistake positions over 2 games are a weakness, even with checks pending`() {
        val p = profile(List(10) { 0.5 }, pending = 3)

        assertEquals(CommunityPatternClassification.RECURRING_WEAKNESS, p.classification)
        assertEquals(10, p.mistakePositionCount)
        assertEquals(2, p.mistakeGamesCount)
        assertEquals(3, p.pendingPositionCount)
        assertEquals(100.0, p.mistakePositionPercentage)
    }

    @Test
    fun `10 mistake positions in one game, or only 9, are not a weakness`() {
        val oneGame = profile(List(10) { 0.5 }, games = 1)
        val nine = profile(List(9) { 0.5 } + 0.0)

        listOf(oneGame, nine).forEach {
            assertEquals(CommunityPatternClassification.INSUFFICIENT_EVIDENCE, it.classification)
            assertNull(it.mistakePositionPercentage)
            assertNull(it.rates)
            assertNull(it.evalLossPercentages)
            assertNull(it.meanMistakeLoss)
            assertNull(it.criticality)
        }
    }

    @Test
    fun `games are counted only where a mistake move was played`() {
        val mistakeGame = createGame("BLITZ")
        val goodGame = createGame("BLITZ")
        val occurrences =
            (0 until 10).flatMap {
                val position = createPosition()
                listOf(createOccurrence(mistakeGame, position, it), createOccurrence(goodGame, position, it, move = "d4"))
            }
        val checks = occurrences.associate { it.position.id to PositionCheck(mapOf("e4" to 0.5, "d4" to 0.0), pending = false) }

        val p = communityWeaknessService.profileCommunity(createCluster(10), occurrences, checks, "player")

        assertEquals(1, p.mistakeGamesCount)
        assertEquals(2, p.distinctGamesCount)
        assertEquals(10, p.mistakeCount)
        assertEquals(20, p.evaluatedOccurrences)
        assertEquals(CommunityPatternClassification.INSUFFICIENT_EVIDENCE, p.classification)
    }

    @Test
    fun `an unconfirmed cluster with a pending check is incomplete`() {
        assertEquals(CommunityPatternClassification.EVALUATION_INCOMPLETE, profile(List(9) { 0.5 }, pending = 1).classification)
    }

    @Test
    fun `shares count positions by their worst move and leave unevaluated ones out`() {
        val p = profile(listOf(0.30, 0.30, 0.30, 0.80, 0.80, 0.80, 0.80, 1.50, 1.50, 1.50) + List(10) { 0.0 } + List(2) { null })

        assertEquals(10, p.playedWellPositionCount)
        assertEquals(2, p.unevaluatedPositionCount)
        assertEquals(50.0, p.mistakePositionPercentage)
        assertEquals(ErrorRates(inaccuracy = 15.0, mistake = 20.0, blunder = 15.0), p.rates)
        assertEquals(2, p.evalLossDistribution[EvaluationLossSeverity.UNEVALUATED])
        assertEquals(100.0, p.evalLossPercentages!!.values.sum())
        assertEquals(0.86, p.meanMistakeLoss)
        assertEquals(EvaluationLossSeverity.MISTAKE, p.criticality)
        assertEquals(2, p.unevaluatedOccurrences)
    }

    @Test
    fun `a mean of exactly 0_80 or 1_50 is classified in the upper band`() {
        fun alternating(
            a: Double,
            b: Double,
        ) = profile(List(10) { if (it % 2 == 0) a else b })

        assertEquals(EvaluationLossSeverity.MISTAKE, alternating(0.70, 0.90).criticality)
        assertEquals(EvaluationLossSeverity.BLUNDER, alternating(1.40, 1.60).criticality)
    }

    @Test
    fun `decision time, formats and results cover every occurrence`() {
        val blitz = createGame("BLITZ")
        val rapid = createGame("RAPID")
        val unknown = createGame(null)
        val occurrences =
            listOf(
                createOccurrence(blitz, createPosition(), decisionTimeMs = 65_000L),
                createOccurrence(rapid, createPosition(), decisionTimeMs = 80_000L),
                createOccurrence(unknown, createPosition(), decisionTimeMs = 1_000L),
            )
        val checks = occurrences.associate { it.position.id to PositionCheck(emptyMap(), pending = false) }

        val p = communityWeaknessService.profileCommunity(createCluster(3), occurrences, checks, "player")

        assertEquals(listOf(TimeControl.RAPID, TimeControl.BLITZ), p.timeControlDecisionStats.map { it.timeControl })
        assertEquals(mapOf("BLITZ" to 1, "RAPID" to 1, "UNKNOWN" to 1), p.formatBreakdown)
        assertEquals(3, p.distinctGamesCount)
    }

    private fun verdict(
        move: String,
        status: MoveVerdictStatus,
        loss: Double? = null,
        attempts: Int = 1,
    ) = PositionMoveVerdict(
        positionId = UUID.randomUUID(),
        configHash = "h",
        move = move,
        status = status,
        evalLoss = loss,
        attempts = attempts,
    )

    @Test
    fun `a move is pending until its verdict is final, and a final one without a loss is done`() {
        val retrying = PositionCheck.of(setOf("a"), listOf(verdict("a", MoveVerdictStatus.FAILED)))
        val missing = PositionCheck.of(setOf("a"), emptyList())
        val givenUp = PositionCheck.of(setOf("a"), listOf(verdict("a", MoveVerdictStatus.FAILED, attempts = 3)))
        val noVerdict = PositionCheck.of(setOf("a"), listOf(verdict("a", MoveVerdictStatus.NO_VERDICT)))

        assertEquals(listOf(true, true, false, false), listOf(retrying, missing, givenUp, noVerdict).map { it.pending })
        assertEquals(PositionCheckResult.UNEVALUATED, noVerdict.result)
    }

    @Test
    fun `only played moves count, and a mistake stays one while another move is pending`() {
        val verdicts =
            listOf(verdict("a", MoveVerdictStatus.EVALUATED, 0.30), verdict("other", MoveVerdictStatus.EVALUATED, 9.0))

        val check = PositionCheck.of(setOf("a", "b"), verdicts)

        assertEquals(PositionCheckResult.MISTAKE, check.result)
        assertEquals(0.30, check.worstLoss)
        assertTrue(check.pending)
        val good = PositionCheck.of(setOf("a"), listOf(verdict("a", MoveVerdictStatus.EVALUATED, 0.29)))
        assertEquals(PositionCheckResult.PLAYED_WELL, good.result)
    }

    private fun createCluster(size: Int): PositionCluster =
        PositionCluster(
            id = UUID.randomUUID(),
            snapshotId = UUID.randomUUID(),
            clusterIndex = 0,
            size = size,
            centroidVector = "{}",
            createdAt = Instant.now(),
        )

    private fun createGame(timeControl: String?): Game =
        Game(
            id = UUID.randomUUID(),
            chessAccount = ChessAccount(platform = "CHESS_COM", username = "player"),
            platformGameId = UUID.randomUUID().toString(),
            pgn = "1. e4 e5",
            timeControl = timeControl,
            playedAt = Instant.now(),
        )

    private fun createPosition(): Position =
        Position(
            id = UUID.randomUUID(),
            hash = UUID.randomUUID().toString(),
            fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
            createdAt = Instant.now(),
        )

    private fun createOccurrence(
        game: Game,
        position: Position,
        plyNumber: Int = 1,
        decisionTimeMs: Long? = null,
        move: String = "e4",
    ): PositionOccurrence =
        PositionOccurrence(
            id = UUID.randomUUID(),
            game = game,
            position = position,
            chessAccount = game.chessAccount,
            plyNumber = plyNumber,
            movePlayed = move,
            playerColor = "WHITE",
            decisionTimeMs = decisionTimeMs,
            remainingClockMs = null,
            createdAt = Instant.now(),
        )
}
