package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.ReusableEngine
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.mockito.kotlin.timeout
import org.mockito.kotlin.verify
import org.springframework.transaction.support.TransactionTemplate
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** When the precompute worker runs the verdict pass: only between lines, yielding like them, and not in a hot loop. */
class DynamicContinuationCoordinatorVerdictTest {
    private var coordinator: DynamicContinuationCoordinator? = null
    private val queuedLine = UUID.randomUUID()
    private val positionRepository: PositionRepository =
        mock {
            on { findEligiblePositionsForContinuation(any(), any(), any(), any(), any()) } doReturn emptyList()
            on { findById(any()) } doReturn Optional.empty<Position>()
        }

    @AfterEach
    fun shutDown() {
        coordinator?.destroy()
    }

    private fun start(
        verdicts: MoveVerdictService,
        manager: SimilarityConcurrencyManager? = null,
    ) = DynamicContinuationCoordinator(
        artifactRepository = mock(),
        positionRepository = positionRepository,
        stockfishService = mock(),
        properties = PositionClusteringProperties(),
        transactionTemplate = TransactionTemplate(RecordingTransactionManager()),
        concurrencyManager = manager,
        engineDigestProvider = { "digest" },
        moveVerdictService = verdicts,
    ).also { coordinator = it }

    @Test
    fun `a queued line ends the verdict batch, and a batch that wrote nothing is not repeated at once`() {
        val answered = CountDownLatch(1)
        var mayContinue = true
        val verdicts: MoveVerdictService =
            mock {
                on { judgeBatch(any(), any(), any(), anyOrNull(), any()) } doAnswer { inv ->
                    if (answered.count > 0) {
                        coordinator!!.enqueuePositions(listOf(queuedLine))
                        mayContinue = inv.getArgument<() -> Boolean>(4).invoke()
                        answered.countDown()
                    }
                    0
                }
            }
        start(verdicts)

        assertTrue(answered.await(10, TimeUnit.SECONDS))
        assertFalse(mayContinue)
        verify(positionRepository, timeout(5000)).findById(queuedLine)
    }

    @Test
    fun `the verdict batch searches with the worker's one kept engine`() {
        val engines = CopyOnWriteArrayList<ReusableEngine?>()
        val judged = CountDownLatch(2)
        val verdicts: MoveVerdictService =
            mock {
                on { judgeBatch(any(), any(), any(), anyOrNull(), any()) } doAnswer { inv ->
                    engines += inv.getArgument<ReusableEngine?>(3)
                    judged.countDown()
                    if (judged.count > 0) 1 else 0
                }
            }
        start(verdicts)

        assertTrue(judged.await(10, TimeUnit.SECONDS))
        assertNotNull(engines[0])
        assertSame(engines[0], engines[1])
    }

    @Test
    fun `the verdict batch waits while an interactive permit is held`() {
        val manager = SimilarityConcurrencyManager(2)
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        thread(isDaemon = true) {
            manager.withPermitOrFallback({
                held.countDown()
                release.await()
            }, {})
        }
        assertTrue(held.await(5, TimeUnit.SECONDS))
        val allowed = CountDownLatch(1)
        val verdicts: MoveVerdictService =
            mock {
                on { judgeBatch(any(), any(), any(), anyOrNull(), any()) } doAnswer { inv ->
                    if (inv.getArgument<() -> Boolean>(4).invoke()) allowed.countDown()
                    0
                }
            }
        start(verdicts, manager)

        assertFalse(allowed.await(700, TimeUnit.MILLISECONDS))
        release.countDown()
        assertTrue(allowed.await(5, TimeUnit.SECONDS))
    }
}
