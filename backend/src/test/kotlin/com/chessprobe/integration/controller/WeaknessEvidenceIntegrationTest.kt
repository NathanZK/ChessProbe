package com.chessprobe.integration.controller

import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.MoveVerdictStatus
import com.chessprobe.domain.clustering.PositionMoveVerdict
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.Test
import org.springframework.http.HttpMethod
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals

/** What a cluster's preparation verdicts let the library, its positions list and practice claim. */
class WeaknessEvidenceIntegrationTest : RecurringWeaknessApiFixture() {
    private fun JsonNode.counts(vararg fields: String) = fields.map { path(it).asInt() }

    private fun JsonNode.rows() = path("positions").toList()

    private fun JsonNode.positionIds() = rows().map { UUID.fromString(it.path("positionId").asText()) }

    private fun puzzleIds(owner: Owner) =
        json(exchange("/api/puzzles?accountId=${owner.account.id}&limit=500", owner = owner.session))
            .map { UUID.fromString(it.path("puzzleId").asText()) }

    /** A position reached once, in a game of its own, with verdict [loss] for the move played. */
    private fun played(
        owner: Owner,
        loss: Double,
        playedAt: Instant = Instant.parse("2026-03-01T10:00:00Z"),
    ): Position =
        position().also {
            occurrence(game(owner.account, playedAt = playedAt), it)
            verdicts(it, mapOf("e4" to loss))
        }

    @Test
    fun `a pending check keeps a cluster incomplete until it settles, with or without a loss`() {
        val owner = owner()
        val position = position().also { occurrence(game(owner.account), it) }
        val retrying =
            verdictRepository.save(
                PositionMoveVerdict(
                    positionId = position.id,
                    configHash = coordinator.defaultConfigHash,
                    move = "e4",
                    status = MoveVerdictStatus.FAILED,
                ),
            )
        cluster(snapshot(owner.account), listOf(position), size = 1)

        val before = weaknesses(owner.account).single()
        assertEquals("EVALUATION_INCOMPLETE", before.path("classification").asText())
        assertEquals(listOf(1, 1), before.counts("pendingPositionCount", "unevaluatedPositionCount"))

        retrying.attempts = PositionMoveVerdict.MAX_ATTEMPTS
        verdictRepository.save(retrying)

        val after = weaknesses(owner.account).single()
        assertEquals("INSUFFICIENT_EVIDENCE", after.path("classification").asText())
        assertEquals(listOf(0, 1), after.counts("pendingPositionCount", "unevaluatedPositionCount"))
    }

    @Test
    fun `a card reads only the verdicts of its own snapshot's configuration`() {
        val owner = owner()
        val position = position().also { occurrence(game(owner.account), it) }
        verdicts(position, mapOf("e4" to 2.0), configHash = "older")
        verdicts(position, mapOf("e4" to 0.0))
        cluster(snapshot(owner.account, configHash = "older"), listOf(position))

        assertEquals(1, weaknesses(owner.account).single().path("mistakePositionCount").asInt())

        cluster(snapshot(owner.account, ClusterType.DYNAMIC), listOf(position))
        val current = weaknesses(owner.account).map { it.path("playedWellPositionCount").asInt() }.sorted()
        assertEquals(listOf(0, 1), current, "each snapshot reads its own hash")
    }

    @Test
    fun `a weakness counts what its mistakes have in common, and other groups claim nothing`() {
        val owner = owner()
        val games = listOf(game(owner.account), game(owner.account))
        // Twelve bare endgames: mates in one with the queen, a rook capture without check, and one without a line.
        val lines =
            List(8) { "6k1/5ppp/8/8/8/8/8/K3Q3 w - - 0 1" to ("e1e8" to 1) } +
                List(3) { "6k1/5ppp/8/3p4/8/8/8/K2R4 w - - 0 1" to ("d1d5 g7g6" to null) } +
                listOf("6k1/5ppp/8/8/8/8/8/K3Q3 w - - 0 1" to null)
        val positions =
            lines.mapIndexed { index, (fen, line) ->
                position(fen).also { position ->
                    occurrence(games[index % 2], position, ply = 60 + index * 10, move = "Kb1")
                    verdicts(position, mapOf("Kb1" to 5.0))
                    line?.let { (moves, mate) -> prepared(position, moves, mate) }
                }
            }
        val snapshot = snapshot(owner.account)
        cluster(snapshot, positions)
        cluster(snapshot, listOf(position().also { occurrence(games[0], it, ply = 300) }), index = 1)

        val (weakness, other) = weaknesses(owner.account).toList()
        val traits = weakness.path("traits")
        assertEquals("""{"ENDGAME":12}""", traits.path("phases").toString())
        assertEquals(
            listOf(11, 3, 8, 8),
            traits.counts("betterMoveCount", "betterMoveCaptures", "betterMoveChecks", "missedForcedMates"),
        )
        assertEquals(listOf(8, 3), traits.path("betterMovePieces").counts("QUEEN", "ROOK"))
        assertEquals(true, other.path("traits").isNull)
    }

    @Test
    fun `near-copies are folded for presentation only, and pages stay stable`() {
        val owner = owner()
        val game = game(owner.account)
        // Plies 10, 14 and 19: the second is within four plies of the first, the third of neither kept row.
        val positions =
            listOf(10 to 2.0, 14 to 1.0, 19 to 0.5).map { (ply, loss) ->
                position().also {
                    occurrence(game, it, ply = ply)
                    verdicts(it, mapOf("e4" to loss))
                }
            }
        val elsewhere = played(owner, 0.4)
        val cluster = cluster(snapshot(owner.account), positions + elsewhere)

        val all = positions(owner, cluster.id)

        assertEquals(listOf(positions[0].id, positions[2].id, elsewhere.id), all.positionIds())
        assertEquals(listOf(2, 1, 1), all.rows().map { it.path("representedPositionCount").asInt() })
        assertEquals(3, all.path("totalElements").asInt())
        assertEquals(4, all.path("mistakePositionCount").asInt())
        val paged = (0..2).flatMap { positions(owner, cluster.id, "?size=1&page=$it").positionIds() }
        assertEquals(all.positionIds(), paged)
        val card = weaknesses(owner.account).single()
        assertEquals(4, card.path("mistakePositionCount").asInt())
        assertEquals(positions[0].fen, card.path("representativeFen").asText())
    }

    @Test
    fun `practice progress takes its losses from the verdicts`() {
        val owner = owner()
        val position = position().also { occurrence(game(owner.account), it) }
        verdicts(position, mapOf("e4" to 2.0))
        analysis(position, mapOf("e4" to 0.4))
        cluster(snapshot(owner.account), listOf(position))
        val body = """{"positionId":"${position.id}","playerColor":"WHITE","eventType":"SOLVED","accountId":"${owner.account.id}"}"""
        exchange("/api/puzzles/events", HttpMethod.POST, owner = owner.session, body = body)

        val row = json(exchange("/api/progress/weaknesses?accountId=${owner.account.id}", owner = owner.session)).single()

        assertEquals("BLUNDER", row.path("headlineBand").asText())
    }

    @Test
    fun `equal losses are listed newest first`() {
        val owner = owner()
        val older = played(owner, 1.0, Instant.parse("2026-01-01T00:00:00Z"))
        val newer = played(owner, 1.0, Instant.parse("2026-02-01T00:00:00Z"))
        val cluster = cluster(snapshot(owner.account), listOf(older, newer))

        assertEquals(listOf(newer.id, older.id), positions(owner, cluster.id).positionIds())
    }

    @Test
    fun `only mistakes that depth 16 confirms are practisable, and only from a weakness`() {
        val owner = owner()
        val confirmedByDeep = position().also { occurrence(game(owner.account), it) }
        analysis(confirmedByDeep, mapOf("e4" to 1.0))
        val refutedByDeep = position().also { occurrence(game(owner.account), it) }
        verdicts(refutedByDeep, mapOf("e4" to 1.0))
        analysis(refutedByDeep, mapOf("e4" to 0.1))
        val goodByVerdict = position().also { occurrence(game(owner.account), it) }
        verdicts(goodByVerdict, mapOf("e4" to 0.0))
        analysis(goodByVerdict, mapOf("e4" to 1.0))
        val notAnalysed = played(owner, 1.0)
        val weak = listOf(confirmedByDeep, refutedByDeep, goodByVerdict, notAnalysed)
        val snapshot = snapshot(owner.account)
        val cluster = cluster(snapshot, weak)

        assertEquals(1, weaknesses(owner.account).single().path("playablePositionCount").asInt())
        assertEquals(listOf(confirmedByDeep.id), positions(owner, cluster.id, "?playableOnly=true").positionIds())
        assertEquals(
            listOf(refutedByDeep.id.toString()),
            positions(owner, cluster.id).path("withdrawnPositionIds").map { it.asText() },
        )
        val rows = positions(owner, cluster.id).rows().associateBy { it.path("positionId").asText() }
        assertEquals(true, rows.getValue(confirmedByDeep.id.toString()).path("practisable").asBoolean())
        assertEquals(setOf(confirmedByDeep.id.toString(), notAnalysed.id.toString()), rows.keys)
        assertEquals(emptyList(), puzzleIds(owner), "not a weakness yet")

        cluster(snapshot(owner.account, ClusterType.DYNAMIC), weak + mistakePositions(owner.account))

        assertEquals(listOf(confirmedByDeep.id), puzzleIds(owner))
    }
}
