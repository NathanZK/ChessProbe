package com.chessprobe.repository.clustering

import com.chessprobe.domain.clustering.PositionMoveVerdict
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.util.UUID

/** Persistence of [PositionMoveVerdict]s, unique per (position, config hash, move). */
interface PositionMoveVerdictRepository : JpaRepository<PositionMoveVerdict, UUID> {
    /**
     * Verdicts under [configHash] for every move of [positionIds], in no defined order. Callers with many positions
     * pass them in chunks.
     */
    fun findByPositionIdInAndConfigHash(
        positionIds: Collection<UUID>,
        configHash: String,
    ): List<PositionMoveVerdict>

    /**
     * Ids of positions, of any account, that have a COMPLETED line under [configHash] and a played move without a final
     * verdict (none, or FAILED with fewer than [maxAttempts] attempts), in no defined order.
     */
    @Query(
        "SELECT DISTINCT po.position.id FROM PositionOccurrence po, PositionContinuationArtifact a " +
            "WHERE a.positionId = po.position.id AND a.configHash = :configHash " +
            "AND a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.COMPLETED " +
            "AND NOT EXISTS (SELECT 1 FROM PositionMoveVerdict v " +
            "WHERE v.positionId = po.position.id AND v.configHash = :configHash AND v.move = po.movePlayed " +
            "AND (v.status <> com.chessprobe.domain.clustering.MoveVerdictStatus.FAILED OR v.attempts >= :maxAttempts))",
    )
    fun findPositionIdsAwaitingVerdict(
        @Param("configHash") configHash: String,
        @Param("maxAttempts") maxAttempts: Int,
        pageable: Pageable,
    ): List<UUID>

    /** The distinct moves (SAN) any account played from position [positionId], in move order. */
    @Query("SELECT DISTINCT po.movePlayed FROM PositionOccurrence po WHERE po.position.id = :positionId ORDER BY po.movePlayed")
    fun findPlayedMoves(
        @Param("positionId") positionId: UUID,
    ): List<String>

    /**
     * How many of account [accountId]'s distinct positions have a final verdict under [configHash] (FAILED counts from
     * [maxAttempts] attempts) for every move that account played from them.
     */
    @Query(
        "SELECT COUNT(DISTINCT po.position.id) FROM PositionOccurrence po WHERE po.chessAccount.id = :accountId " +
            "AND NOT EXISTS (SELECT 1 FROM PositionOccurrence o " +
            "WHERE o.chessAccount.id = :accountId AND o.position.id = po.position.id " +
            "AND NOT EXISTS (SELECT 1 FROM PositionMoveVerdict v " +
            "WHERE v.positionId = o.position.id AND v.configHash = :configHash AND v.move = o.movePlayed " +
            "AND (v.status <> com.chessprobe.domain.clustering.MoveVerdictStatus.FAILED OR v.attempts >= :maxAttempts)))",
    )
    fun countCheckedPositions(
        @Param("accountId") accountId: UUID,
        @Param("configHash") configHash: String,
        @Param("maxAttempts") maxAttempts: Int,
    ): Long
}
