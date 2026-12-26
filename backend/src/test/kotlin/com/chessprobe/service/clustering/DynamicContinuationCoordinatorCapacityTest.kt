package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.EngineCapacityException
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.transaction.support.TransactionTemplate
import java.util.UUID

/** A busy engine is not a failed one: the row keeps its retries. */
class DynamicContinuationCoordinatorCapacityTest {
    private val artifactRepository: PositionContinuationArtifactRepository = mock()
    private val positionRepository: PositionRepository =
        mock {
            on { findEligiblePositionsForContinuation(any(), any(), any(), any(), any()) } doReturn emptyList()
        }
    private val stockfishService: StockfishService = mock { on { getEngineBinaryHash() } doReturn "test-engine-digest" }
    private val coordinator =
        DynamicContinuationCoordinator(
            artifactRepository = artifactRepository,
            positionRepository = positionRepository,
            stockfishService = stockfishService,
            properties = PositionClusteringProperties(),
            transactionTemplate = TransactionTemplate(RecordingTransactionManager()),
            engineDigestProvider = { "test-engine-digest" },
        )

    @Test
    fun `a busy engine gives the lease back and leaves the row pending instead of failing it`() {
        val positionId = UUID.randomUUID()
        val fen = "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
        val position = Position(id = positionId, fen = fen, hash = "hash-busy")
        val pending =
            PositionContinuationArtifact(
                positionId = positionId,
                configHash = coordinator.defaultConfigHash,
                status = PositionContinuationStatus.PENDING,
            )
        whenever(artifactRepository.findByPositionIdAndConfigHash(positionId, coordinator.defaultConfigHash))
            .thenReturn(null)
            .thenReturn(pending)
        whenever(artifactRepository.insertPendingIfAbsent(any(), any(), any(), any(), any(), any())).thenReturn(1)
        whenever(stockfishService.analyzeFullPv(eq(fen), eq(10), any(), anyOrNull(), any(), anyOrNull(), anyOrNull()))
            .thenThrow(EngineCapacityException("all slots busy"))

        try {
            val result = coordinator.getOrComputeContinuation(position)

            assertEquals(PositionContinuationStatus.PENDING, result.status)
            verify(artifactRepository).releaseLease(any(), any(), any())
            verify(artifactRepository, never()).failLeasedArtifact(any(), any(), any(), any(), anyOrNull(), anyOrNull(), any())
        } finally {
            coordinator.destroy()
        }
    }
}
