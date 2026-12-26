package com.chessprobe.integration.analysis

import com.chessprobe.domain.ChessAccount
import com.chessprobe.repository.PositionOccurrenceRepository
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.HttpStatus
import org.springframework.transaction.support.TransactionSynchronizationManager
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse

/** On-demand analysis of one position, against PostgreSQL with only the engine replaced. */
class PositionAnalysisIntegrationTest : AnalysisIntegrationFixture() {
    @Autowired
    private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    private fun position(account: ChessAccount): UUID =
        requireNotNull(
            jdbcTemplate.queryForObject(
                "SELECT position_id FROM position_occurrence WHERE chess_account_id = ? ORDER BY ply_number LIMIT 1",
                UUID::class.java,
                account.id,
            ),
        )

    private fun analysed(): List<UUID> = jdbcTemplate.queryForList("SELECT position_id FROM engine_analysis", UUID::class.java)

    private fun analyzeAs(
        account: ChessAccount,
        positionId: UUID,
        csrf: Boolean = true,
    ) = post("/api/positions/$positionId/analysis?username=${account.username}", csrf = csrf)

    @Test
    fun `analyses only the requested position, outside a transaction, and repeating runs no search`() {
        val account = account()
        game(account)
        val positionId = position(account)
        var inTransaction: Boolean? = null
        doAnswer {
            inTransaction = TransactionSynchronizationManager.isActualTransactionActive()
            emptyList<Any>()
        }.whenever(stockfishService).analyzeMultiPv(any(), any(), any())

        assertEquals(HttpStatus.NO_CONTENT, analyzeAs(account, positionId).statusCode)

        assertEquals(listOf(positionId), analysed())
        assertFalse(requireNotNull(inTransaction))
        val searches = engineCalls.size
        assertEquals(HttpStatus.NO_CONTENT, analyzeAs(account, positionId).statusCode)
        assertEquals(searches, engineCalls.size)
    }

    @Test
    fun `another account's position and an unknown position are not found`() {
        val account = account()
        game(account)
        val stranger = account()
        game(stranger, moves = QUEENS_GAMBIT)
        val theirs =
            positionOccurrenceRepository
                .findAll()
                .first { it.chessAccount.id == stranger.id && it.plyNumber > 1 }
                .position.id

        assertEquals(HttpStatus.NOT_FOUND, analyzeAs(account, theirs).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, analyzeAs(account, UUID.randomUUID()).statusCode)
        assertEquals(emptyList(), engineCalls.toList())
    }

    @Test
    fun `an engine failure is an error and a busy engine asks to retry`() {
        val account = account()
        game(account)
        val positionId = position(account)

        holdAllPermits().use {
            assertEquals(HttpStatus.TOO_MANY_REQUESTS, analyzeAs(account, positionId).statusCode)
        }
        engineFails = true
        assertEquals(HttpStatus.INTERNAL_SERVER_ERROR, analyzeAs(account, positionId).statusCode)
        assertEquals(emptyList(), analysed())
    }

    @Test
    fun `without an engine every way to start an analysis says so and records nothing`() {
        val account = account()
        val game = game(account)
        repeat(5) { game(account) }
        val session = owner(account)
        whenever(stockfishService.isEngineMissing()).thenReturn(true)

        val answers =
            listOf(
                analyzeAs(account, position(account)),
                post("/api/games/${game.id}/analyze", session = session),
                post("/api/analysis/start", mapOf("accountId" to account.id), session),
            )

        assertEquals(
            List(3) { HttpStatus.SERVICE_UNAVAILABLE to "ENGINE_UNAVAILABLE" },
            answers.map {
                it.statusCode to
                    it.json()["error"].asText()
            },
        )
        assertEquals(emptyList(), queue.keys(account.id))
        assertEquals(emptyList(), engineCalls.toList())
    }

    @Test
    fun `the CSRF header is required`() {
        val account = account()
        game(account)

        assertEquals(HttpStatus.FORBIDDEN, analyzeAs(account, position(account), csrf = false).statusCode)
        assertEquals(emptyList(), engineCalls.toList())
    }
}
