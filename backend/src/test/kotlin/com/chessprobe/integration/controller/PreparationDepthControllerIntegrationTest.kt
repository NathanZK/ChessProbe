package com.chessprobe.integration.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import org.junit.jupiter.api.Test
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals

/** Choosing a preparation depth through the API, and what it does to clusters and builds. */
class PreparationDepthControllerIntegrationTest : RecurringWeaknessApiFixture() {
    private fun path(accountId: UUID) = "/api/accounts/$accountId/preparation-depth"

    private fun choose(
        owner: Owner,
        depth: Int,
    ) = exchange(path(owner.account.id), HttpMethod.PUT, owner.session, body = """{"depth":$depth}""")

    /** Depth-12 rows held by another worker, so the context's own worker cannot settle them during the test. */
    private fun heldAtTwelve(positions: List<Position>) =
        artifactRepository.saveAll(
            positions.map {
                PositionContinuationArtifact(
                    positionId = it.id,
                    configHash = coordinator.config(12).configHash,
                    status = PositionContinuationStatus.PENDING,
                    leaseExpiresAt = Instant.now().plusSeconds(3600),
                )
            },
        )

    private fun built(): Pair<Owner, List<Position>> {
        val owner = owner()
        val mistakes = mistakePositions(owner.account)
        prepared(*mistakes.toTypedArray())
        cluster(snapshot(owner.account, configHash = coordinator.defaultConfigHash), mistakes)
        return owner to mistakes
    }

    @Test
    fun `switching depth keeps the previous clusters complete, and a build waits until the new depth is settled`() {
        val (owner, mistakes) = built()
        val before = weaknesses(owner.account)
        heldAtTwelve(mistakes)

        val changed = json(choose(owner, 12))

        assertEquals(12, changed.path("depth").asInt())
        assertEquals("RUNNING", changed.path("state").asText())
        assertEquals(changed, json(choose(owner, 12)))
        val read = json(exchange("/api/similarity/preparation?accountId=${owner.account.id}", owner = owner.session))
        assertEquals(12, read.path("depth").asInt())
        assertEquals(before, weaknesses(owner.account))
        assertEquals(listOf(false, false), current(owner.account))

        val request = """{"accountId":"${owner.account.id}","rebuild":true}"""
        val refused = exchange("/api/weaknesses/recurring/discover", HttpMethod.POST, owner.session, body = request)
        assertEquals(HttpStatus.CONFLICT, refused.statusCode, refused.body)
        assertEquals("PREPARATION_INCOMPLETE", objectMapper.readTree(refused.body).path("error").asText())

        jdbcTemplate.update(
            "UPDATE position_continuation_artifact SET status = 'COMPLETED', lease_expires_at = NULL WHERE config_hash = ?",
            coordinator.config(12).configHash,
        )
        val started = exchange("/api/weaknesses/recurring/discover", HttpMethod.POST, owner.session, body = request)
        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        val jobId = UUID.fromString(objectMapper.readTree(started.body).path("jobId").asText())
        check(recurringWeaknessDiscoveryService!!.awaitJobCompletion(jobId, timeoutMs = 30_000)) { "job did not finish" }

        ClusterType.entries.forEach { type ->
            val snapshot =
                snapshotRepository.findByAccountIdAndClusterTypeAndStatus(owner.account.id, type, PositionClusterSnapshotStatus.ACTIVE)!!
            assertEquals(12, snapshot.preparationDepth, "$type")
            assertEquals(coordinator.config(12).configHash, snapshot.configHash, "$type")
        }
        assertEquals(listOf(true, true), current(owner.account))
    }

    /** Whether each type's clusters come from the preparation the account uses now. */
    private fun current(account: ChessAccount): List<Boolean> =
        json(exchange("/api/weaknesses/recurring/freshness?username=${account.username}"))
            .path("types")
            .map { it.path("current").asBoolean() }

    @Test
    fun `only the owner chooses a supported depth, with a CSRF token`() {
        val (owner, _) = built()

        val unsupported = choose(owner, 11)
        val stranger = exchange(path(owner.account.id), HttpMethod.PUT, session(), body = """{"depth":12}""")
        val guest = exchange(path(owner.account.id), HttpMethod.PUT, body = """{"depth":12}""")
        val unknown = exchange(path(UUID.randomUUID()), HttpMethod.PUT, owner.session, body = """{"depth":12}""")
        val noToken = restTemplate.exchange(path(owner.account.id), HttpMethod.PUT, null, String::class.java)

        assertEquals(HttpStatus.BAD_REQUEST, unsupported.statusCode, unsupported.body)
        assertEquals(HttpStatus.FORBIDDEN, stranger.statusCode, stranger.body)
        assertEquals(HttpStatus.UNAUTHORIZED, guest.statusCode, guest.body)
        assertEquals(HttpStatus.NOT_FOUND, unknown.statusCode, unknown.body)
        assertEquals("CSRF_FAILED", objectMapper.readTree(noToken.body).path("error").asText(), noToken.body)
        val read = json(exchange("/api/similarity/preparation?accountId=${owner.account.id}", owner = owner.session))
        assertEquals(10, read.path("depth").asInt())
    }
}
