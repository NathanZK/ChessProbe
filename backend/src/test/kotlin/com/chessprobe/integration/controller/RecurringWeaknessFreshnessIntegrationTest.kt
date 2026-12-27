package com.chessprobe.integration.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.service.clustering.PositionClusteringService
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.doThrow
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** Issue #887: cluster freshness, rebuilding on request and finding the running build. */
class RecurringWeaknessFreshnessIntegrationTest : RecurringWeaknessApiFixture() {
    @Autowired
    private lateinit var clusteringService: PositionClusteringService

    private fun freshness(account: ChessAccount) = json(exchange("/api/weaknesses/recurring/freshness?username=${account.username}"))

    private fun activeSnapshotId(
        account: ChessAccount,
        type: ClusterType,
    ): UUID? = snapshotRepository.findByAccountIdAndClusterTypeAndStatus(account.id, type, PositionClusterSnapshotStatus.ACTIVE)?.id

    private fun snapshotCount(account: ChessAccount): Int =
        ClusterType.entries.sumOf { snapshotRepository.findByAccountIdAndClusterTypeOrderBySnapshotVersionDesc(account.id, it).size }

    /** A game of [account] whose single position is reached by five games, so it qualifies for analysis. */
    private fun gamesOnQualifyingPosition(
        account: ChessAccount,
        count: Int,
        position: Position,
    ) {
        repeat(count) { occurrence(game(account), position) }
    }

    /** An account with a listed STRUCTURAL cluster and an empty DYNAMIC snapshot. */
    private fun builtOwner(): Pair<Owner, UUID> {
        val owner = owner()
        val position = position()
        prepared(position)
        gamesOnQualifyingPosition(owner.account, 2, position)
        val cluster = cluster(snapshot(owner.account), listOf(position))
        snapshot(owner.account, ClusterType.DYNAMIC)
        return owner to cluster.id
    }

    @Test
    fun `freshness reports never built, one type built, and built and current`() {
        val owner = owner()
        val never = freshness(owner.account)
        assertEquals(false, never.path("built").asBoolean())
        assertTrue(never.path("completedAt").isNull)
        assertTrue(never.path("newGames").isNull)
        assertEquals(
            false,
            never
                .path("types")
                .path("STRUCTURAL")
                .path("built")
                .asBoolean(),
        )

        snapshot(owner.account, ClusterType.STRUCTURAL, Instant.parse("2026-05-01T00:00:00Z"))
        val partial = freshness(owner.account)
        assertEquals(false, partial.path("built").asBoolean())
        assertTrue(partial.path("completedAt").isNull)
        assertTrue(partial.path("newGames").isNull)
        assertEquals(
            true,
            partial
                .path("types")
                .path("STRUCTURAL")
                .path("built")
                .asBoolean(),
        )
        assertEquals(
            false,
            partial
                .path("types")
                .path("DYNAMIC")
                .path("built")
                .asBoolean(),
        )
        assertTrue(
            partial
                .path("types")
                .path("DYNAMIC")
                .path("completedAt")
                .isNull,
        )

        snapshot(owner.account, ClusterType.DYNAMIC, Instant.parse("2026-06-01T00:00:00Z"))
        val current = freshness(owner.account)
        assertEquals(true, current.path("built").asBoolean())
        assertEquals("2026-05-01T00:00:00Z", current.path("completedAt").asText())
        assertEquals(0, current.path("newGames").asInt())
    }

    @Test
    fun `a build from another preparation is not current, even with no cluster to show`() {
        val owner = owner()
        snapshot(owner.account, ClusterType.STRUCTURAL)
        snapshot(owner.account, ClusterType.DYNAMIC, configHash = "earlier-engine")

        val types = freshness(owner.account).path("types")

        assertTrue(types.path("STRUCTURAL").path("current").asBoolean(), "an unrecorded configuration is the default one")
        assertTrue(types.path("STRUCTURAL").path("preparationDepth").isNull)
        assertFalse(types.path("DYNAMIC").path("current").asBoolean())
    }

    @Test
    fun `new games are counted as soon as they are imported and return to zero after a rebuild`() {
        val owner = owner()
        discover(owner.account)
        assertEquals(0, freshness(owner.account).path("newGames").asInt())

        val later = position()
        prepared(later)
        gamesOnQualifyingPosition(owner.account, 2, later)
        game(owner.account)
        assertEquals(2, freshness(owner.account).path("newGames").asInt(), "a game without positions is not counted")

        discover(owner.account, ""","rebuild":true""")
        assertEquals(0, freshness(owner.account).path("newGames").asInt())
    }

    @Test
    fun `a build cut off by a restart is reported and its snapshot failed`() {
        val (owner, _) = builtOwner()
        assertFalse(freshness(owner.account).path("interrupted").asBoolean())
        val leftover =
            snapshotRepository.save(
                PositionClusterSnapshot(
                    accountId = owner.account.id,
                    snapshotVersion = 2,
                    createdAt = Instant.now().minusSeconds(3600),
                ),
            )

        clusteringService.failInterruptedSnapshots()

        assertEquals(PositionClusterSnapshotStatus.FAILED, snapshotRepository.findById(leftover.id).orElseThrow().status)
        assertTrue(freshness(owner.account).path("interrupted").asBoolean())
        assertEquals(1, weaknesses(owner.account).size(), "the previous clusters are still served")
    }

    @Test
    fun `a build asked for while preparation is unsettled waits, and preparation is started`() {
        val (owner, clusterId) = builtOwner()
        occurrence(game(owner.account), position(REAL_FEN))
        // No position has a preparation row at all, as before the account was ever prepared.
        jdbcTemplate.update(
            "DELETE FROM position_continuation_artifact WHERE position_id IN " +
                "(SELECT position_id FROM position_occurrence WHERE chess_account_id = ?)",
            owner.account.id,
        )
        val before = snapshotCount(owner.account)

        val accepted =
            exchange(
                "/api/weaknesses/recurring/discover",
                HttpMethod.POST,
                body = """{"username":"${owner.account.username}","rebuild":true}""",
            )

        assertEquals(HttpStatus.ACCEPTED, accepted.statusCode, accepted.body)
        val waiting = objectMapper.readTree(accepted.body)
        assertEquals("PREPARING", waiting.path("stage").asText())
        assertEquals(before, snapshotCount(owner.account))
        assertEquals(clusterId.toString(), weaknesses(owner.account).single().path("clusterId").asText())
        val seeded =
            jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM position_continuation_artifact WHERE config_hash = ? AND position_id IN " +
                    "(SELECT position_id FROM position_occurrence WHERE chess_account_id = ?)",
                Int::class.java,
                coordinator.defaultConfigHash,
                owner.account.id,
            )
        assertEquals(2, seeded)
        recurringWeaknessDiscoveryService!!.cancelAuthorizedJob(
            UUID.fromString(waiting.path("jobId").asText()),
            null,
            waiting.path("guestAccessToken").asText(),
        )
        // Nothing needs generating, so reusing the built clusters does not wait for preparation.
        assertEquals("COMPLETED", discover(owner.account).path("status").asText())
    }

    @Test
    fun `positions whose line finally failed are left out of both types`() {
        val owner = owner()
        val ready = position(REAL_FEN)
        val failed = position()
        listOf(ready, failed).forEach { occurrence(game(owner.account), it) }
        prepared(ready)
        artifactRepository.save(
            PositionContinuationArtifact(
                positionId = failed.id,
                configHash = coordinator.defaultConfigHash,
                status = PositionContinuationStatus.FAILED,
                retryCount = DynamicContinuationCoordinator.MAX_RETRIES,
            ),
        )

        discover(owner.account)

        ClusterType.entries.forEach { type ->
            val snapshot = snapshotRepository.findById(activeSnapshotId(owner.account, type)!!).orElseThrow()
            assertEquals(listOf(ready.id), assignmentRepository.findByIdSnapshotId(snapshot.id).map { it.positionId }, "$type")
            assertEquals(coordinator.defaultConfigHash, snapshot.configHash)
            assertEquals(10, snapshot.preparationDepth)
        }
    }

    @Test
    fun `a failed promotion of one snapshot promotes none`() {
        val (owner, _) = builtOwner()
        val old = activeSnapshotId(owner.account, ClusterType.STRUCTURAL)
        val replacement =
            snapshotRepository.save(
                PositionClusterSnapshot(
                    accountId = owner.account.id,
                    snapshotVersion = 2,
                    status = PositionClusterSnapshotStatus.EXPERIMENTAL,
                ),
            )

        assertFailsWith<NoSuchElementException> {
            clusteringService.promoteSnapshots(listOf(replacement.id, UUID.randomUUID()))
        }

        assertEquals(old, activeSnapshotId(owner.account, ClusterType.STRUCTURAL))
    }

    @Test
    fun `discovery builds both types, reuses active snapshots and replaces them only on rebuild`() {
        val owner = owner()
        val played = position(REAL_FEN)
        prepared(played)
        occurrence(game(owner.account), played)

        assertEquals("COMPLETED", discover(owner.account).path("status").asText())
        val first = ClusterType.entries.map { activeSnapshotId(owner.account, it) }
        assertTrue(first.all { it != null })

        discover(owner.account)
        assertEquals(first, ClusterType.entries.map { activeSnapshotId(owner.account, it) })

        val rebuilt = discover(owner.account, ""","rebuild":true""")
        assertEquals(0, rebuilt.path("failedClusterTypes").size())
        val second = ClusterType.entries.map { activeSnapshotId(owner.account, it) }
        assertTrue(second.zip(first).all { (new, old) -> new != null && new != old })
    }

    @Test
    fun `a build that finds no community of ten is reported as built with an empty list`() {
        val owner = owner()
        val played = position(REAL_FEN)
        prepared(played)
        occurrence(game(owner.account), played)

        discover(owner.account)

        assertEquals(true, freshness(owner.account).path("built").asBoolean())
        assertEquals(0, weaknesses(owner.account).size())
    }

    @Test
    fun `a failed type keeps its previous clusters while the other is promoted`() {
        val (owner, clusterId) = builtOwner()
        val oldStructural = activeSnapshotId(owner.account, ClusterType.STRUCTURAL)
        val oldDynamic = activeSnapshotId(owner.account, ClusterType.DYNAMIC)
        doThrow(IllegalStateException("corpus unavailable")).whenever(dynamicCorpusProvider).loadPersonalDynamicPositions(any())

        val job = discover(owner.account, ""","rebuild":true""")

        assertEquals("COMPLETED", job.path("status").asText())
        assertEquals(listOf("DYNAMIC"), job.path("failedClusterTypes").map { it.asText() })
        assertTrue(activeSnapshotId(owner.account, ClusterType.STRUCTURAL) != oldStructural)
        assertEquals(oldDynamic, activeSnapshotId(owner.account, ClusterType.DYNAMIC))
        val superseded = exchange("/api/weaknesses/recurring/$clusterId/positions", owner = owner.session)
        assertEquals(HttpStatus.NOT_FOUND, superseded.statusCode)
        assertEquals("CLUSTER_SUPERSEDED", objectMapper.readTree(superseded.body).path("error").asText())
        val unknown = exchange("/api/weaknesses/recurring/${UUID.randomUUID()}/positions", owner = owner.session)
        assertEquals(HttpStatus.NOT_FOUND, unknown.statusCode)
        assertTrue(objectMapper.readTree(unknown.body).path("error").asText() != "CLUSTER_SUPERSEDED")
    }

    @Test
    fun `a rebuild whose every type fails keeps the old clusters`() {
        val (owner, clusterId) = builtOwner()
        val oldDynamic = activeSnapshotId(owner.account, ClusterType.DYNAMIC)
        doThrow(IllegalStateException("corpus unavailable")).whenever(dynamicCorpusProvider).loadPersonalDynamicPositions(any())

        val job = discover(owner.account, ""","rebuild":true,"clusterType":"DYNAMIC"""")

        assertEquals("FAILED", job.path("status").asText())
        assertEquals(listOf("DYNAMIC"), job.path("failedClusterTypes").map { it.asText() })
        assertEquals(oldDynamic, activeSnapshotId(owner.account, ClusterType.DYNAMIC))
        assertEquals(0, positions(owner, clusterId).path("totalElements").asInt())
    }

    @Test
    fun `old clusters stay readable during a rebuild, which can be found and cancelled`() {
        val (owner, clusterId) = builtOwner()
        val oldIds = ClusterType.entries.map { activeSnapshotId(owner.account, it) }
        val reached = CountDownLatch(1)
        val release = CountDownLatch(1)
        doAnswer { invocation ->
            reached.countDown()
            release.await(20, TimeUnit.SECONDS)
            invocation.callRealMethod()
        }.whenever(dynamicCorpusProvider).loadPersonalDynamicPositions(any())
        val activePath = "/api/weaknesses/recurring/jobs/active?username=${owner.account.username}"

        val started = start(owner.account, ""","rebuild":true""")
        val token = started.path("guestAccessToken").asText()
        val jobId = UUID.fromString(started.path("jobId").asText())
        try {
            assertTrue(reached.await(20, TimeUnit.SECONDS))
            // STRUCTURAL has been promoted by now; DYNAMIC still serves its previous clusters.
            assertTrue(activeSnapshotId(owner.account, ClusterType.STRUCTURAL) != oldIds[0])
            assertEquals(oldIds[1], activeSnapshotId(owner.account, ClusterType.DYNAMIC))

            val running = json(exchange(activePath, guestToken = token))
            assertEquals(jobId.toString(), running.path("jobId").asText())
            assertEquals("PROCESSING", running.path("status").asText())
            assertEquals("CLUSTERING", running.path("stage").asText())
            assertEquals(listOf("STRUCTURAL"), running.path("finishedClusterTypes").map { it.asText() })
            assertEquals("DYNAMIC", running.path("currentClusterType").asText())
            assertTrue(running.path("progressPercent").asInt() > 0)
            assertTrue(running.path("guestAccessToken").isMissingNode)
            assertEquals(HttpStatus.NO_CONTENT, exchange(activePath).statusCode)
            assertEquals(HttpStatus.NO_CONTENT, exchange(activePath, guestToken = "wrong").statusCode)
            val ownerRead =
                exchange("/api/weaknesses/recurring/jobs/active?accountId=${owner.account.id}", owner = owner.session)
            assertEquals(jobId.toString(), json(ownerRead).path("jobId").asText())

            val cancelled = exchange("/api/weaknesses/recurring/jobs/$jobId/cancel", HttpMethod.POST, guestToken = token)
            assertEquals("CANCELLED", json(cancelled).path("status").asText())
            assertEquals(HttpStatus.NO_CONTENT, exchange(activePath, guestToken = token).statusCode)
        } finally {
            release.countDown()
        }
        awaitNoGeneratingSnapshot(owner.account)

        assertEquals(oldIds[1], activeSnapshotId(owner.account, ClusterType.DYNAMIC))
        assertTrue(activeSnapshotId(owner.account, ClusterType.STRUCTURAL) != oldIds[0])
    }

    @Test
    fun `a rebuild started right after a cancel waits for the cancelled build instead of failing`() {
        val (owner, _) = builtOwner()
        val reached = CountDownLatch(1)
        val release = CountDownLatch(1)
        val calls = AtomicInteger()
        doAnswer { invocation ->
            if (calls.getAndIncrement() == 0) {
                reached.countDown()
                release.await(20, TimeUnit.SECONDS)
            }
            invocation.callRealMethod()
        }.whenever(dynamicCorpusProvider).loadPersonalDynamicPositions(any())

        val first = start(owner.account, ""","rebuild":true""")
        val secondId: UUID
        try {
            assertTrue(reached.await(20, TimeUnit.SECONDS))
            val cancelPath = "/api/weaknesses/recurring/jobs/${first.path("jobId").asText()}/cancel"
            json(exchange(cancelPath, HttpMethod.POST, guestToken = first.path("guestAccessToken").asText()))

            secondId = UUID.fromString(start(owner.account, ""","rebuild":true""").path("jobId").asText())
            // The cancelled build still holds the DYNAMIC lock, so the new one cannot finish yet.
            assertFalse(recurringWeaknessDiscoveryService!!.awaitJobCompletion(secondId, timeoutMs = 1_000))
        } finally {
            release.countDown()
        }

        assertTrue(recurringWeaknessDiscoveryService!!.awaitJobCompletion(secondId, timeoutMs = 30_000))
        val second = requireNotNull(recurringWeaknessDiscoveryService!!.getJob(secondId))
        assertEquals("COMPLETED", second.status)
        assertEquals(emptyList(), second.failedClusterTypes)
    }

    @Test
    fun `a signed-in user's job is invisible to another connected user and to guests`() {
        val owner = owner()
        val sharer = session()
        connect(sharer, owner.account)
        val job = recurringWeaknessDiscoveryService!!.createRunningJob(owner.account, owner.session.principal.appUserId)
        val path = "/api/weaknesses/recurring/jobs/active?accountId=${owner.account.id}"

        assertEquals(job.jobId.toString(), json(exchange(path, owner = owner.session)).path("jobId").asText())
        assertEquals(HttpStatus.NO_CONTENT, exchange(path, owner = sharer).statusCode)
        val guest = exchange("/api/weaknesses/recurring/jobs/active?username=${owner.account.username}")
        assertEquals(HttpStatus.NO_CONTENT, guest.statusCode)

        recurringWeaknessDiscoveryService!!.cancelJob(job.jobId, owner.account)
        assertEquals(HttpStatus.NO_CONTENT, exchange(path, owner = owner.session).statusCode)
    }

    @Test
    fun `freshness, active job and rebuild follow the account access rules`() {
        val owner = owner()
        val stranger = session()
        val reads = listOf("/api/weaknesses/recurring", "/api/weaknesses/recurring/freshness", "/api/weaknesses/recurring/jobs/active")

        reads.forEach { read ->
            assertEquals(HttpStatus.UNAUTHORIZED, exchange("$read?accountId=${owner.account.id}").statusCode, read)
            assertEquals(HttpStatus.FORBIDDEN, exchange("$read?accountId=${owner.account.id}", owner = stranger).statusCode, read)
            assertEquals(HttpStatus.NOT_FOUND, exchange("$read?username=nobody${UUID.randomUUID()}".take(80)).statusCode, read)
        }
        val discoverPath = "/api/weaknesses/recurring/discover"
        val body = """{"accountId":"${owner.account.id}","rebuild":true}"""
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(discoverPath, HttpMethod.POST, body = body).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(discoverPath, HttpMethod.POST, owner = stranger, body = body).statusCode)
        assertEquals(0, snapshotCount(owner.account))
    }

    @Test
    fun `importing and analysing games keeps the clusters and starts no clustering or discovery`() {
        doAnswer { null }.whenever(engineAnalysisService).analyzePosition(any())
        doReturn(false).whenever(stockfishService).isEngineMissing()
        val username = "imported${UUID.randomUUID().toString().take(8)}"
        val account = createTestAccount(username = username)
        val member = position()
        gamesOnQualifyingPosition(account, 2, member)
        cluster(snapshot(account), listOf(member))
        val before = weaknesses(account)
        whenever(chessComClient.playerExists(any())).thenReturn(true)
        whenever(chessComClient.fetchArchiveUrls(any())).thenReturn(listOf("https://api.chess.com/pub/player/$username/games/2024/01"))
        val games =
            (1..5).map { index ->
                mapOf(
                    "url" to "https://www.chess.com/game/live/${username}$index",
                    "pgn" to "[White \"$username\"]\n[Black \"opponent\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 1-0",
                    "time_class" to "blitz",
                    "rules" to "chess",
                    "end_time" to 1704067200L,
                    "white" to mapOf("username" to username, "result" to "win"),
                    "black" to mapOf("username" to "opponent", "result" to "resigned"),
                )
            }
        whenever(chessComClient.fetchMonthlyGames(any())).thenReturn(games)

        val imported =
            exchange(
                "/api/games/import",
                HttpMethod.POST,
                body = """{"platform":"CHESS_COM","username":"$username","timeControls":["BLITZ"]}""",
            )
        assertEquals(HttpStatus.ACCEPTED, imported.statusCode, imported.body)
        val importJobId = UUID.fromString(objectMapper.readTree(imported.body).path("jobId").asText())
        awaitImport(importJobId)
        val analysed = exchange("/api/analysis/start", HttpMethod.POST, body = """{"username":"$username"}""")
        // 202 when positions are queued, 200 when the import left nothing to analyse.
        assertTrue(analysed.statusCode.is2xxSuccessful, analysed.body)
        drainAsyncWorkerQuiescence(accountId = account.id, timeoutMs = 20_000)

        assertTrue(occurrenceRepository.countByChessAccountId(account.id) > 2, "the import added games")
        assertEquals(1, before.size())
        assertEquals(before, weaknesses(account))
        val active = exchange("/api/weaknesses/recurring/jobs/active?username=$username")
        assertEquals(HttpStatus.NO_CONTENT, active.statusCode)
        assertEquals(1, snapshotCount(account))
    }

    private fun awaitImport(jobId: UUID) {
        repeat(200) {
            val job = asyncJobRepository.findById(jobId).orElseThrow()
            if (job.status == "COMPLETED") return
            check(job.status != "FAILED") { "import failed" }
            Thread.sleep(100)
        }
        error("import did not complete")
    }

    private fun awaitNoGeneratingSnapshot(account: ChessAccount) {
        repeat(200) {
            val generating =
                ClusterType.entries.any {
                    snapshotRepository
                        .findByAccountIdAndClusterTypeOrderBySnapshotVersionDesc(account.id, it)
                        .any { snapshot -> snapshot.status == PositionClusterSnapshotStatus.GENERATING }
                }
            if (!generating) return
            Thread.sleep(100)
        }
        error("snapshot generation did not finish")
    }

    private companion object {
        const val REAL_FEN = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
    }
}
