package com.chessprobe.service

import com.chessprobe.domain.AccountAnalysis
import com.chessprobe.domain.AnalysisRunState
import com.chessprobe.repository.AccountAnalysisRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import jakarta.persistence.EntityManager
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argumentCaptor
import org.mockito.kotlin.mock
import org.mockito.kotlin.timeout
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.util.Optional
import java.util.UUID
import kotlin.test.assertEquals

/** A busy engine ends an account analysis as out of capacity, not as a lost or failed worker. */
class AccountAnalysisBusyEngineTest {
    @Test
    fun `an analysis job that finds the engine busy ends PARTLY_ANALYSED`() {
        val accountId = UUID.randomUUID()
        val positionId = UUID.randomUUID()
        val gameRepository: GameRepository = mock()
        val records: AccountAnalysisRepository = mock()
        val engineRepository: EngineAnalysisRepository = mock()
        val orchestrator: EngineAnalysisOrchestrator = mock()
        whenever(gameRepository.findPendingPositionIds(any(), any())).thenReturn(listOf(positionId))
        whenever(records.findById(accountId)).thenReturn(Optional.empty())
        whenever(engineRepository.countAnalysedPositions(any())).thenReturn(0L)
        whenever(orchestrator.analyzeAffectedPositions(any(), anyOrNull())).thenThrow(EngineCapacityException("all slots busy"))
        val queue = AccountAnalysisQueue(SimilarityConcurrencyManager(2), mock<EntityManager>(), capacityWaitMs = 1_000)
        val service = AccountAnalysisService(queue, records, gameRepository, engineRepository, orchestrator, mock(), mock())

        try {
            service.start(accountId, guest = false, guestToken = null)

            val saved = argumentCaptor<AccountAnalysis>()
            verify(records, timeout(5_000).times(2)).save(saved.capture())
            assertEquals(AnalysisRunState.PARTLY_ANALYSED, saved.lastValue.runState)
        } finally {
            queue.shutdown()
        }
    }
}
