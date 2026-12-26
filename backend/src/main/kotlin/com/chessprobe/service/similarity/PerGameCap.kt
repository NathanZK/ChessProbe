package com.chessprobe.service.similarity

import com.chessprobe.domain.PositionOccurrence
import java.util.UUID

/** Lets at most [maxPerGame] matches draw on one game (0 or less disables it); matches are offered best first. */
internal class PerGameCap(
    private val maxPerGame: Int,
) {
    private val counts = mutableMapOf<UUID, Int>()

    /** The occurrences from games still under the cap, counted as used; `null` when the cap rejects the whole match. */
    fun take(occurrences: List<PositionOccurrence>): List<PositionOccurrence>? {
        if (maxPerGame <= 0 || occurrences.isEmpty()) return occurrences
        val eligible = occurrences.filter { (counts[it.game.id] ?: 0) < maxPerGame }
        if (eligible.isEmpty()) return null
        eligible.map { it.game.id }.distinct().forEach { counts.merge(it, 1, Int::plus) }
        return eligible
    }
}
