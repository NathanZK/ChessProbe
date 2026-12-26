package com.chessprobe.service.clustering

import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.timeout
import org.mockito.kotlin.verify
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Preparation depth: each depth has its own configuration, and depth 10's is the one stored rows already carry. */
class DynamicContinuationCoordinatorDepthTest {
    private val created = mutableListOf<DynamicContinuationCoordinator>()

    private fun coordinator(
        positionRepository: PositionRepository = mock(),
        allowanceMs: Long = DynamicContinuationCoordinator.DEFAULT_PRECOMPUTE_TIMEOUT_MS,
    ) = testCoordinator(mock<StockfishService>(), positionRepository, precomputeTimeoutMs = allowanceMs).also { created += it }

    @AfterEach
    fun shutDown() = created.forEach { it.destroy() }

    @Test
    fun `the depth 10 configuration hash is unchanged`() {
        assertEquals(
            "e28e1b57b8016f7b89b9331f30fa26725bb5c570bc71cb21ef170b1b187c018d",
            DynamicContinuationCoordinator.computeConfigHash(engineDigest = "digest"),
        )
        assertEquals(DynamicContinuationCoordinator.computeConfigHash(engineDigest = "digest"), coordinator().defaultConfigHash)
    }

    @Test
    fun `every supported depth has its own hash, a budget that grows with it and a lease of at least twice the budget`() {
        val coordinator = coordinator()
        val configs = DynamicContinuationCoordinator.SUPPORTED_DEPTHS.map(coordinator::config)

        assertEquals(configs.size, configs.map { it.configHash }.toSet().size)
        assertEquals(listOf(20_000L, 40_000L, 60_000L, 80_000L, 100_000L, 120_000L), configs.map { it.searchBudgetMs })
        assertEquals(listOf(60L, 80L, 120L, 160L, 200L, 240L), configs.map { it.leaseSeconds })
        assertThrows(IllegalArgumentException::class.java) { coordinator.config(11) }
    }

    @Test
    fun `a position queued at one depth can still be queued at another, and one nobody wants any more is dropped`() {
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val blocking = UUID.randomUUID()
        val switchedAway = UUID.randomUUID()
        val repository: PositionRepository =
            mock {
                on { isWantedOnlyAtOtherDepths(switchedAway, 12) } doReturn true
                on { findById(any()) } doAnswer {
                    started.countDown()
                    release.await(10, TimeUnit.SECONDS)
                    Optional.empty()
                }
            }
        val coordinator = coordinator(repository)

        coordinator.enqueuePositions(listOf(blocking))
        check(started.await(10, TimeUnit.SECONDS))
        coordinator.enqueuePositions(listOf(blocking), 10)
        coordinator.enqueuePositions(listOf(blocking), 12)
        coordinator.enqueuePositions(listOf(switchedAway), 12)
        assertEquals(3, coordinator.getQueuedPositionsCount())
        release.countDown()

        verify(repository, timeout(5000)).isWantedOnlyAtOtherDepths(switchedAway, 12)
        verify(repository, never()).findById(switchedAway)
    }
}
