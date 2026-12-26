package com.chessprobe.domain.clustering

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.Table
import jakarta.persistence.UniqueConstraint
import java.time.Instant
import java.util.UUID

/** Whether a [PositionMoveVerdict] says how good its move is. */
enum class MoveVerdictStatus {
    /** The move has an evaluation loss. */
    EVALUATED,

    /** Checked and settled without a loss, see [PositionMoveVerdict.reason]; never retried. */
    NO_VERDICT,

    /** The search failed; retried until [PositionMoveVerdict.MAX_ATTEMPTS], then settled without a loss. */
    FAILED,
}

/** Why a [PositionMoveVerdict] has no evaluation loss. */
enum class MoveVerdictReason {
    /** Both moves were scored, but the loss policy cannot compare the scores. */
    NO_COMPARABLE_SCORE,

    /** The stored move is not legal in the stored position. */
    ILLEGAL_MOVE,

    /** The search stopped before the preparation depth. */
    TIMEOUT,

    /** The engine failed. */
    ENGINE_ERROR,
}

/**
 * How good one move played from a position is, judged at preparation depth; unique per (position, config hash, move).
 *
 * [move] is in SAN, as stored on the occurrences. [evalLoss] is in pawns, and [evalCp] or [evalMate] is the move's
 * score, all from the side to move. These verdicts decide mistakes in weakness clusters. They are separate from the
 * depth-16 analysis and never make a position "analysed".
 */
@Entity
@Table(
    name = "position_move_verdict",
    uniqueConstraints = [
        UniqueConstraint(name = "uk_position_move_verdict_move", columnNames = ["position_id", "config_hash", "move"]),
    ],
)
class PositionMoveVerdict(
    @Id
    val id: UUID = UUID.randomUUID(),
    @Column(name = "position_id", nullable = false)
    val positionId: UUID,
    @Column(name = "config_hash", nullable = false, length = 64)
    val configHash: String,
    @Column(name = "move", nullable = false, length = 20)
    val move: String,
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    var status: MoveVerdictStatus,
    @Column(name = "eval_cp")
    var evalCp: Int? = null,
    @Column(name = "eval_mate")
    var evalMate: Int? = null,
    @Column(name = "eval_loss")
    var evalLoss: Double? = null,
    @Enumerated(EnumType.STRING)
    @Column(name = "reason", length = 30)
    var reason: MoveVerdictReason? = null,
    @Column(name = "attempts", nullable = false)
    var attempts: Int = 1,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.now(),
) {
    /** True when the move will not be searched again. */
    val isFinal: Boolean
        get() = status != MoveVerdictStatus.FAILED || attempts >= MAX_ATTEMPTS

    /** Retry policy of [PositionMoveVerdict]. */
    companion object {
        /** Failed searches after which a move is settled without a loss. */
        const val MAX_ATTEMPTS = 3
    }
}
