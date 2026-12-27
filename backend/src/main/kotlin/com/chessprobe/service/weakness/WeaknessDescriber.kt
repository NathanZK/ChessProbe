package com.chessprobe.service.weakness

import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.dto.WeaknessDescription
import com.chessprobe.service.ObjectiveWeaknessAnalyzer
import kotlin.math.abs

/** How far from the typical move a mistake may be and still be "around" it. */
private const val NEAR_MOVES = 5

/**
 * What [mistakes], one occurrence per mistake position, have in common. A phase or colour is named only when at least
 * two thirds of them share it, and the typical move, the median full-move number rounded down between two, only when
 * as many lie within [NEAR_MOVES] of it.
 */
internal fun describeWeakness(
    mistakes: List<PositionOccurrence>,
    analyzer: ObjectiveWeaknessAnalyzer,
): WeaknessDescription {
    val moves = mistakes.map { (it.plyNumber + 1) / 2 }.sorted()
    val median = if (moves.isEmpty()) null else (moves[(moves.size - 1) / 2] + moves[moves.size / 2]) / 2
    return WeaknessDescription(
        phase = mistakes.map { GamePhase.valueOf(analyzer.classifyPhase(it.position.fen, it.plyNumber)) }.sharedByTwoThirds(),
        playerColor = mistakes.map { it.playerColor }.sharedByTwoThirds(),
        typicalMove = median?.takeIf { typical -> moves.count { abs(it - typical) <= NEAR_MOVES } * 3 >= moves.size * 2 },
    )
}

private fun <T> List<T>.sharedByTwoThirds(): T? =
    groupingBy { it }
        .eachCount()
        .entries
        .firstOrNull { it.value * 3 >= size * 2 }
        ?.key
