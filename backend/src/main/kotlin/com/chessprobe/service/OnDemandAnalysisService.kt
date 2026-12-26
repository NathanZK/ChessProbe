package com.chessprobe.service

import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.springframework.data.repository.findByIdOrNull
import org.springframework.stereotype.Service
import java.util.UUID

/** Analyses one of an account's positions when the player asks, without analysing a whole game. */
@Service
class OnDemandAnalysisService(
    private val positionRepository: PositionRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisService: EngineAnalysisService,
    private val concurrencyManager: SimilarityConcurrencyManager,
    private val stockfishService: StockfishService,
) {
    /**
     * Runs the depth-16 analysis of [positionId] on the calling thread; no engine work when it is already complete.
     * Deliberately not transactional, so no database transaction is held during the search. Engine failures propagate.
     *
     * @return false, having done nothing, when no engine permit is free.
     * @throws NoSuchElementException when the position is unknown or account [accountId] never reached it.
     * @throws EngineUnavailableException when there is no engine.
     */
    fun analyze(
        positionId: UUID,
        accountId: UUID,
    ): Boolean {
        val position =
            positionRepository
                .findByIdOrNull(positionId)
                ?.takeIf { positionOccurrenceRepository.existsByPositionIdAndChessAccountId(positionId, accountId) }
                ?: throw NoSuchElementException("Position not found: $positionId")
        stockfishService.requireEngine()
        return concurrencyManager.withPermitOrFallback(
            onPermitAcquired = {
                engineAnalysisService.analyzePosition(position)
                true
            },
            onCapacityExceeded = { false },
        )
    }
}
