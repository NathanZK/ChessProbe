package com.chessprobe.service.clustering

import com.chessprobe.domain.Position
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.mock
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * With the engine kept running a position costs milliseconds, so the worker must not sit out its two-second idle wait between
 * batches of 100: a drained queue is refilled at once.
 */
class DynamicContinuationCoordinatorRefillTest {
    private fun position(n: Int) = Position(id = UUID.randomUUID(), fen = "8/8/8/8/8/8/8/R3K2R w KQ - 0 1", hash = "refill-$n")

    @Test
    fun `a drained queue is refilled at once instead of after the idle wait`() {
        val batches = listOf(List(3) { position(it) }, List(3) { position(10 + it) })
        val queries = AtomicInteger()
        val looked = CopyOnWriteArrayList<UUID>()
        val secondBatchLookedUp = CountDownLatch(3)
        val byId = batches.flatten().associateBy { it.id }
        val positions: PositionRepository =
            mock {
                on { findEligiblePositionsForContinuation(any(), any(), any(), any(), any()) } doAnswer {
                    batches.getOrElse(queries.getAndIncrement()) { emptyList() }
                }
                on { findById(any()) } doAnswer {
                    val id = it.getArgument<UUID>(0)
                    looked += id
                    if (id in batches[1].map { p -> p.id }) secondBatchLookedUp.countDown()
                    Optional.ofNullable(byId[id])
                }
            }
        val coordinator = testCoordinator(stockfishService = mock<StockfishService>(), positionRepository = positions)
        try {
            assertTrue(secondBatchLookedUp.await(1500, TimeUnit.MILLISECONDS), "second batch not picked up within 1.5 s: $looked")
        } finally {
            coordinator.destroy()
        }
    }

    @Test
    fun `positions that stay eligible without progress do not make the worker query the database in a tight loop`() {
        val stuck = List(3) { position(it) }
        val queries = AtomicInteger()
        val positions: PositionRepository =
            mock {
                on { findEligiblePositionsForContinuation(any(), any(), any(), any(), any()) } doAnswer {
                    queries.incrementAndGet()
                    stuck
                }
                on { findById(any()) } doAnswer { Optional.empty<Position>() }
            }
        val coordinator = testCoordinator(stockfishService = mock<StockfishService>(), positionRepository = positions)
        try {
            Thread.sleep(1500)
            assertTrue(queries.get() <= 5, "eligibility queried ${queries.get()} times in 1.5 s")
        } finally {
            coordinator.destroy()
        }
    }

    @Test
    fun `an idle coordinator queries no oftener than its idle poll`() {
        val queries = AtomicInteger()
        val positions: PositionRepository =
            mock {
                on { findEligiblePositionsForContinuation(any(), any(), any(), any(), any()) } doAnswer {
                    queries.incrementAndGet()
                    emptyList<Position>()
                }
            }
        val coordinator = testCoordinator(stockfishService = mock<StockfishService>(), positionRepository = positions)
        try {
            Thread.sleep(3300)
            // the startup sweep and one sweep per two-second idle wait, never more
            assertTrue(queries.get() <= 3, "eligibility queried ${queries.get()} times in 3.3 s while idle")
        } finally {
            coordinator.destroy()
        }
    }
}
