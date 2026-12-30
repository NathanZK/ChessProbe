package com.chessprobe.repository.clustering

import com.chessprobe.domain.clustering.PositionMoveVerdict
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.util.UUID

/** A move (SAN) an account played from a position that its verdict calls a mistake. */
data class PlayedMistake(
    val positionId: UUID,
    val move: String,
)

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
     * Account [accountId]'s (position, move) pairs, among its occurrences as [playerColor] (upper case), whose verdict
     * under [configHash] lost at least [minLoss] pawns, less those that an analysis deeper than [verdictDepth] has looked
     * at and does not confirm, as [com.chessprobe.service.clustering.PositionCheck] leaves them out. One pass, in no
     * defined order.
     */
    @Query(
        "SELECT DISTINCT new com.chessprobe.repository.clustering.PlayedMistake(po.position.id, po.movePlayed) " +
            "FROM PositionOccurrence po, PositionMoveVerdict v " +
            "WHERE po.chessAccount.id = :accountId AND UPPER(po.playerColor) = :playerColor " +
            "AND v.positionId = po.position.id AND v.configHash = :configHash AND v.move = po.movePlayed " +
            "AND v.evalLoss >= :minLoss " +
            "AND NOT EXISTS (SELECT 1 FROM MoveEvaluation e " +
            "WHERE e.engineAnalysis.position.id = po.position.id AND e.engineAnalysis.depth > :verdictDepth " +
            "AND e.move = po.movePlayed AND COALESCE(e.evalLossFromBest, 0.0) < :minLoss)",
    )
    fun findPlayedMistakes(
        @Param("accountId") accountId: UUID,
        @Param("playerColor") playerColor: String,
        @Param("configHash") configHash: String,
        @Param("minLoss") minLoss: Double,
        @Param("verdictDepth") verdictDepth: Int,
    ): List<PlayedMistake>

    /**
     * Ids of positions played by an account on preparation depth [depth] that have a COMPLETED line under [configHash]
     * and a played move without a final
     * verdict (none, or FAILED with fewer than [maxAttempts] attempts), in no defined order.
     */
    @Query(
        "SELECT DISTINCT po.position.id FROM PositionOccurrence po, PositionContinuationArtifact a " +
            "WHERE a.positionId = po.position.id AND a.configHash = :configHash " +
            "AND a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.COMPLETED " +
            "AND EXISTS (SELECT 1 FROM PositionOccurrence w " +
            "WHERE w.position.id = po.position.id AND w.chessAccount.preparationDepth = :depth) " +
            "AND NOT EXISTS (SELECT 1 FROM PositionMoveVerdict v " +
            "WHERE v.positionId = po.position.id AND v.configHash = :configHash AND v.move = po.movePlayed " +
            "AND (v.status <> com.chessprobe.domain.clustering.MoveVerdictStatus.FAILED OR v.attempts >= :maxAttempts))",
    )
    fun findPositionIdsAwaitingVerdict(
        @Param("configHash") configHash: String,
        @Param("depth") depth: Int,
        @Param("maxAttempts") maxAttempts: Int,
        pageable: Pageable,
    ): List<UUID>

    /** The distinct moves (SAN) any account played from position [positionId], in move order. */
    @Query("SELECT DISTINCT po.movePlayed FROM PositionOccurrence po WHERE po.position.id = :positionId ORDER BY po.movePlayed")
    fun findPlayedMoves(
        @Param("positionId") positionId: UUID,
    ): List<String>

    /**
     * How many of account [accountId]'s distinct positions still have a move that account played without a final verdict
     * under [configHash] (FAILED counts as final from [maxAttempts] attempts). Asked this way round, because a check per
     * position over the account's occurrences makes SQLite rescan the whole account for each one.
     */
    @Query(
        "SELECT COUNT(DISTINCT po.position.id) FROM PositionOccurrence po WHERE po.chessAccount.id = :accountId " +
            "AND NOT EXISTS (SELECT 1 FROM PositionMoveVerdict v " +
            "WHERE v.positionId = po.position.id AND v.configHash = :configHash AND v.move = po.movePlayed " +
            "AND (v.status <> com.chessprobe.domain.clustering.MoveVerdictStatus.FAILED OR v.attempts >= :maxAttempts))",
    )
    fun countUncheckedPositions(
        @Param("accountId") accountId: UUID,
        @Param("configHash") configHash: String,
        @Param("maxAttempts") maxAttempts: Int,
    ): Long
}
