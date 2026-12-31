package com.chessprobe.service

import com.chessprobe.domain.SchedulingEventType
import org.springframework.stereotype.Component
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.math.exp

typealias SchedulingEventType = com.chessprobe.domain.SchedulingEventType

/**
 * A puzzle-scheduling signal for one position, as consumed by [AdaptivePuzzleSchedulingPolicy].
 *
 * @property type which signal occurred; [AdaptivePuzzleSchedulingPolicy.schedule] ignores `GAME_REENCOUNTERED`.
 * @property occurredAt when it happened; recency drives the time-decayed weights.
 * @property sourceOccurrenceId the game occurrence that produced a game-derived event; null for
 * puzzle-training events.
 */
data class SchedulingEvent(
    val type: SchedulingEventType,
    val occurredAt: Instant,
    val sourceOccurrenceId: UUID? = null,
)

/**
 * A position to rank with [AdaptivePuzzleSchedulingPolicy.order].
 *
 * @property positionId the position; also the deterministic tie-breaker in [AdaptivePuzzleSchedulingPolicy.order].
 * @property baselinePriority the non-adaptive starting priority the events adjust.
 * @property events this position's scheduling history, in any order.
 */
data class Candidate(
    val positionId: UUID,
    val baselinePriority: Double,
    val events: List<SchedulingEvent>,
)

/** Pure, stateless policy that turns a position's scheduling history into an adaptive puzzle priority. */
@Component
class AdaptivePuzzleSchedulingPolicy {
    /**
     * Returns [baselinePriority] adjusted by [events] as of [asOf], floored at 0.0.
     *
     * Each `GAME_MISTAKE` adds 12 and each `GAME_HANDLED_SUCCESSFULLY` subtracts 4, decaying
     * exponentially with age (e-folding time 14 and 21 days, at whole-hour resolution); each `FAILED`
     * adds 0.5, capped at 3; the most recent `SOLVED` subtracts a cooldown of 2 decaying over 3 days,
     * unless it followed a `FAILED` within [RETRY_WINDOW]: a miss stays a miss when its retry is solved.
     * Events dated after [asOf] count as age zero. [positionId] does not affect the result.
     */
    fun schedule(
        baselinePriority: Double,
        positionId: UUID,
        events: List<SchedulingEvent>,
        asOf: Instant,
    ): Double {
        val mistakeBoost =
            events
                .filter { it.type == SchedulingEventType.GAME_MISTAKE }
                .sumOf {
                    exp(-Duration.between(it.occurredAt, asOf).toHours().coerceAtLeast(0) / (24.0 * 14.0)) * 12.0
                }
        val handled =
            events
                .filter { it.type == SchedulingEventType.GAME_HANDLED_SUCCESSFULLY }
                .sumOf { exp(-Duration.between(it.occurredAt, asOf).toHours().coerceAtLeast(0) / (24.0 * 21.0)) * 4.0 }
        val misses = missesIn(events)
        val solved = lastCleanSolve(events)
        val failureBoost = minOf(3.0, misses.size * 0.5)
        val cooldown =
            solved?.let { exp(-Duration.between(it, asOf).toHours().coerceAtLeast(0) / (24.0 * 3.0)) * 2.0 } ?: 0.0
        return (baselinePriority + mistakeBoost - handled + failureBoost - cooldown)
            .coerceAtLeast(0.0)
    }

    /** Whether the position was missed and has not been solved since, other than on the retry of a miss. */
    fun waitsForMiss(events: List<SchedulingEvent>): Boolean {
        val missed = missesIn(events).maxOrNull() ?: return false
        return lastCleanSolve(events)?.let { it < missed } ?: true
    }

    private fun missesIn(events: List<SchedulingEvent>): List<Instant> =
        events.filter { it.type == SchedulingEventType.FAILED }.map { it.occurredAt }

    private fun lastCleanSolve(events: List<SchedulingEvent>): Instant? {
        val misses = missesIn(events)
        return events
            .filter { it.type == SchedulingEventType.SOLVED }
            .map { it.occurredAt }
            .filter { at -> misses.none { it <= at && Duration.between(it, at) < RETRY_WINDOW } }
            .maxOrNull()
    }

    /** Builds the `"<occurrenceId>:<eventType>"` key that identifies one game-derived event per occurrence and type. */
    fun sourceClaimKey(
        sourceOccurrenceId: UUID,
        eventType: SchedulingEventType,
    ): String = "$sourceOccurrenceId:$eventType"

    /**
     * Sorts [candidates]: those that wait for a miss ([waitsForMiss]) first, as the player is told, then by [schedule]
     * as of [asOf], highest first, ties broken by position id string.
     */
    fun order(
        candidates: List<Candidate>,
        asOf: Instant,
    ): List<Candidate> =
        candidates.sortedWith(
            compareByDescending<Candidate> { waitsForMiss(it.events) }
                .thenByDescending { schedule(it.baselinePriority, it.positionId, it.events, asOf) }
                .thenBy { it.positionId.toString() },
        )

    private companion object {
        /** A practice session, long pauses included: a solve this soon after a miss is its retry. */
        val RETRY_WINDOW: Duration = Duration.ofHours(12)
    }
}
