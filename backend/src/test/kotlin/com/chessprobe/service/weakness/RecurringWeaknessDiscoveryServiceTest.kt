package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.DiscoveryStage
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.clustering.ClusteringInProgressException
import com.chessprobe.service.clustering.PositionClusteringService
import com.chessprobe.service.similarity.PreparationProgress
import com.chessprobe.service.similarity.PreparationState
import com.chessprobe.service.similarity.SimilarityPreparationService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.Mockito.after
import org.mockito.Mockito.mock
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class RecurringWeaknessDiscoveryServiceTest {
    private val occurrenceRepository = mock(PositionOccurrenceRepository::class.java)
    private val snapshotRepository = mock(PositionClusterSnapshotRepository::class.java)
    private val clusteringService = mock(PositionClusteringService::class.java)

    private lateinit var service: RecurringWeaknessDiscoveryService
    private val testAccount =
        ChessAccount(
            id = UUID.randomUUID(),
            platform = "CHESS_COM",
            username = "grandmaster",
        )

    @BeforeEach
    fun setup() {
        service =
            RecurringWeaknessDiscoveryService(
                occurrenceRepository = occurrenceRepository,
                snapshotRepository = snapshotRepository,
                clusteringService = clusteringService,
                preparationService = settledPreparation(),
            )
    }

    private fun snapshot(
        type: ClusterType,
        id: UUID = UUID.randomUUID(),
    ) = PositionClusterSnapshot(id = id, accountId = testAccount.id, snapshotVersion = 2, clusterType = type)

    private fun givenGeneration(type: ClusterType): PositionClusterSnapshot {
        val generated = snapshot(type)
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, type, false))
            .thenReturn(CompletableFuture.completedFuture(generated))
        return generated
    }

    private fun run(request: RecurringDiscoveryRequest = RecurringDiscoveryRequest()): RecurringDiscoveryJobResponse {
        val job = service.triggerDiscovery(testAccount, request)
        assertTrue(service.awaitJobCompletion(job.jobId, timeoutMs = 5000))
        return service.getJob(job.jobId)!!
    }

    @Test
    fun `both types are generated unpromoted and promoted one after the other`() {
        val structural = givenGeneration(ClusterType.STRUCTURAL)
        val dynamic = givenGeneration(ClusterType.DYNAMIC)

        val job = run()

        assertEquals(DiscoveryJobStatus.COMPLETED.name, job.status)
        assertEquals(DiscoveryStage.COMPLETE.name, job.stage)
        assertEquals(100, job.progressPercent)
        assertTrue(job.failedClusterTypes.isEmpty())
        verify(clusteringService).promoteSnapshots(listOf(structural.id))
        verify(clusteringService).promoteSnapshots(listOf(dynamic.id))
        assertEquals(ClusterType.entries.toList(), job.finishedClusterTypes)
        assertNull(job.currentClusterType)
    }

    @Test
    fun `a depth change is refused while a job runs and allowed once it has finished`() {
        val release = CompletableFuture<PositionClusterSnapshot>()
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, ClusterType.STRUCTURAL, false)).thenReturn(release)
        val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))

        assertThrows(DiscoveryJobConflictException::class.java) { service.whileNoJobRuns(testAccount.id) {} }
        release.complete(snapshot(ClusterType.STRUCTURAL))
        assertTrue(service.awaitJobCompletion(job.jobId, timeoutMs = 5000))

        assertEquals("changed", service.whileNoJobRuns(testAccount.id) { "changed" })
    }

    @Test
    fun `a failed promotion fails the job and reports the generated types`() {
        givenGeneration(ClusterType.STRUCTURAL)
        `when`(clusteringService.promoteSnapshots(org.mockito.kotlin.any())).thenThrow(IllegalStateException("constraint"))

        val job = run(RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))

        assertEquals(DiscoveryJobStatus.FAILED.name, job.status)
        assertEquals("Clustering generation failed: STRUCTURAL: constraint", job.errorMessage)
        assertEquals(listOf(ClusterType.STRUCTURAL), job.failedClusterTypes)
    }

    @Test
    fun `a job cancelled during generation promotes nothing`() {
        val reached = CountDownLatch(1)
        val generation = CompletableFuture<PositionClusterSnapshot>()
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, ClusterType.STRUCTURAL, false)).thenAnswer {
            reached.countDown()
            generation
        }
        val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))
        assertTrue(reached.await(5, TimeUnit.SECONDS))

        service.cancelJob(job.jobId, testAccount)
        generation.complete(snapshot(ClusterType.STRUCTURAL))

        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.getJob(job.jobId)!!.status)
        verify(clusteringService, after(500).never()).promoteSnapshots(org.mockito.kotlin.any())
    }

    /** DYNAMIC generation that stays open until the returned future is completed. */
    private fun heldDynamicGeneration(): Pair<CountDownLatch, CompletableFuture<PositionClusterSnapshot>> {
        val reached = CountDownLatch(1)
        val generation = CompletableFuture<PositionClusterSnapshot>()
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, ClusterType.DYNAMIC, false)).thenAnswer {
            reached.countDown()
            generation
        }
        return reached to generation
    }

    @Test
    fun `a cancel after the first type keeps its promotion and reports it`() {
        val structural = givenGeneration(ClusterType.STRUCTURAL)
        val (reached, generation) = heldDynamicGeneration()
        val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        assertTrue(reached.await(5, TimeUnit.SECONDS))

        val running = service.getJob(job.jobId)!!
        verify(clusteringService).promoteSnapshots(listOf(structural.id))
        assertEquals(listOf(ClusterType.STRUCTURAL), running.finishedClusterTypes)
        assertEquals(ClusterType.DYNAMIC, running.currentClusterType)

        val cancelled = service.cancelJob(job.jobId, testAccount)
        val late = snapshot(ClusterType.DYNAMIC)
        generation.complete(late)

        assertEquals(listOf(ClusterType.STRUCTURAL), cancelled.finishedClusterTypes)
        assertNull(cancelled.currentClusterType)
        verify(clusteringService, after(500).never()).promoteSnapshots(listOf(late.id))
    }

    @Test
    fun `a failure after the first type keeps its promotion`() {
        val structural = givenGeneration(ClusterType.STRUCTURAL)
        val (reached, generation) = heldDynamicGeneration()
        val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        assertTrue(reached.await(5, TimeUnit.SECONDS))

        generation.completeExceptionally(IllegalStateException("corpus"))
        assertTrue(service.awaitJobCompletion(job.jobId, timeoutMs = 5000))

        val finished = service.getJob(job.jobId)!!
        assertEquals(listOf(ClusterType.STRUCTURAL), finished.finishedClusterTypes)
        assertEquals(listOf(ClusterType.DYNAMIC), finished.failedClusterTypes)
        verify(clusteringService).promoteSnapshots(listOf(structural.id))
    }

    @Test
    fun `a job waiting for another generation's lock stops waiting when cancelled`() {
        val attempts = AtomicInteger()
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, ClusterType.STRUCTURAL, false)).thenAnswer {
            attempts.incrementAndGet()
            CompletableFuture.failedFuture<PositionClusterSnapshot>(ClusteringInProgressException("held"))
        }
        val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))
        verify(clusteringService, timeout(5000).atLeast(2)).generateClusterSnapshot(testAccount.id, ClusterType.STRUCTURAL, false)

        service.cancelJob(job.jobId, testAccount)
        Thread.sleep(500)
        val afterCancel = attempts.get()
        Thread.sleep(500)

        assertEquals(afterCancel, attempts.get(), "a cancelled job must stop retrying")
        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.getJob(job.jobId)!!.status)
    }

    @Test
    fun `concurrent discovery trigger on same account throws DiscoveryJobConflictException`() {
        val job = service.createRunningJob(testAccount)

        assertThrows(DiscoveryJobConflictException::class.java) {
            service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        }

        service.cancelJob(job.jobId, testAccount)
    }

    @Test
    fun `cancelJob stops active job and marks CANCELLED`() {
        val job = service.createRunningJob(testAccount)

        val cancelled = service.cancelJob(job.jobId, testAccount)
        assertEquals(DiscoveryJobStatus.CANCELLED.name, cancelled.status)
        assertEquals(DiscoveryStage.CANCELLED.name, cancelled.stage)
    }

    @Test
    fun `cancelling a completed job succeeds without changing its state`() {
        val job = service.createTerminalJob(testAccount, DiscoveryJobStatus.COMPLETED)

        val response = service.cancelJob(job.jobId, testAccount)

        assertEquals(DiscoveryJobStatus.COMPLETED.name, response.status)
        assertEquals(DiscoveryJobStatus.COMPLETED.name, service.getJob(job.jobId)?.status)
    }

    @Test
    fun `triggerDiscovery succeeds when prior job is in terminal state`() {
        service.createTerminalJob(testAccount, DiscoveryJobStatus.COMPLETED)
        val response = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        assertEquals(DiscoveryJobStatus.QUEUED.name, response.status)
        service.awaitJobCompletion(response.jobId, timeoutMs = 5000)
    }

    @Test
    fun `cancelJob with unknown jobId throws NoSuchElementException`() {
        assertThrows(NoSuchElementException::class.java) {
            service.cancelJob(UUID.randomUUID(), testAccount)
        }
    }

    @Test
    fun `cancelJob with mismatched account throws ForbiddenAccountException`() {
        val otherAccount = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "other")
        val job = service.createRunningJob(testAccount)
        assertThrows(ForbiddenAccountException::class.java) {
            service.cancelJob(job.jobId, otherAccount)
        }
    }

    @Test
    fun `getJob returns null for unknown jobId`() {
        assertNull(service.getJob(UUID.randomUUID()))
    }

    @Test
    fun `awaitJobCompletion returns false when jobId does not exist`() {
        assertFalse(service.awaitJobCompletion(UUID.randomUUID(), timeoutMs = 10))
    }

    @Test
    fun `discovery fails when repository throws exception during pipeline execution`() {
        `when`(
            snapshotRepository.findByAccountIdAndClusterTypeAndStatus(
                testAccount.id,
                ClusterType.STRUCTURAL,
                PositionClusterSnapshotStatus.ACTIVE,
            ),
        ).thenThrow(RuntimeException("database unavailable"))

        val job = run()

        assertEquals(DiscoveryJobStatus.FAILED.name, job.status)
        assertEquals("database unavailable", job.errorMessage)
    }

    /** A service whose preparation gives [progress] in turn, repeating the last, and reads it again at once. */
    private fun unprepared(vararg progress: PreparationProgress): SimilarityPreparationService {
        val preparation = org.mockito.kotlin.mock<SimilarityPreparationService>()
        `when`(preparation.progress(testAccount.id)).thenReturn(progress.first(), *progress.drop(1).toTypedArray())
        service =
            RecurringWeaknessDiscoveryService(occurrenceRepository, snapshotRepository, clusteringService, preparation)
        service.preparationPollMs = 5
        return preparation
    }

    private val running = PreparationProgress(PreparationState.RUNNING, 1, 3)
    private val ready = PreparationProgress(PreparationState.READY, 3, 3)

    @Test
    fun `a job asked for during preparation waits for it and then builds`() {
        val preparation = unprepared(PreparationProgress(PreparationState.NOT_STARTED, 0, 3), running, running, ready)
        val generated = givenGeneration(ClusterType.STRUCTURAL)

        val started = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))

        assertEquals(DiscoveryStage.PREPARING.name, started.stage)
        assertTrue(service.awaitJobCompletion(started.jobId, timeoutMs = 5000))
        assertEquals(DiscoveryJobStatus.COMPLETED.name, service.getJob(started.jobId)!!.status)
        verify(preparation).prepare(testAccount.id)
        verify(clusteringService).promoteSnapshots(listOf(generated.id))
    }

    @Test
    fun `a job asked for while preparation runs queues the positions a stopped import left without a row`() {
        val preparation = unprepared(running, ready)
        givenGeneration(ClusterType.STRUCTURAL)

        val started = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL))

        assertTrue(service.awaitJobCompletion(started.jobId, timeoutMs = 5000))
        verify(preparation).prepare(testAccount.id)
    }

    @Test
    fun `a waiting job builds nothing, holds the account and stops when cancelled or shut down`() {
        unprepared(running)
        val stops =
            listOf<(UUID) -> Unit>(
                { service.cancelJob(it, testAccount) },
                { service.cancelWaitingJobs() },
            )

        stops.forEach { stop ->
            val job = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
            assertThrows(DiscoveryJobConflictException::class.java) { service.whileNoJobRuns(testAccount.id) {} }
            stop(job.jobId)
            assertEquals(DiscoveryJobStatus.CANCELLED.name, service.getJob(job.jobId)!!.status)
        }
        verify(clusteringService, after(100).never())
            .generateClusterSnapshot(testAccount.id, ClusterType.STRUCTURAL, false)
    }

    @Test
    fun `a preparation read that fails while waiting fails the job`() {
        val preparation = unprepared(running)
        `when`(preparation.progress(testAccount.id)).thenReturn(running).thenThrow(IllegalStateException("database gone"))

        val job = run()

        assertEquals(DiscoveryJobStatus.FAILED.name, job.status)
        assertEquals("database gone", job.errorMessage)
    }
}
