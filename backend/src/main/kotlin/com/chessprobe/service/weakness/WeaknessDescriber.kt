package com.chessprobe.service.weakness

import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.dto.WeaknessDescription
import com.chessprobe.service.ObjectiveWeaknessAnalyzer

/**
 * What [mistakes], one occurrence per mistake position, have in common. A phase or colour is named only when at least
 * two thirds of them share it; the typical move is the median full-move number, rounded down between two.
 */
internal fun describeWeakness(
    mistakes: List<PositionOccurrence>,
    analyzer: ObjectiveWeaknessAnalyzer,
): WeaknessDescription {
    val moves = mistakes.map { (it.plyNumber + 1) / 2 }.sorted()
    return WeaknessDescription(
        phase = mistakes.map { GamePhase.valueOf(analyzer.classifyPhase(it.position.fen, it.plyNumber)) }.sharedByTwoThirds(),
        playerColor = mistakes.map { it.playerColor }.sharedByTwoThirds(),
        typicalMove = if (moves.isEmpty()) null else (moves[(moves.size - 1) / 2] + moves[moves.size / 2]) / 2,
    )
}

private fun <T> List<T>.sharedByTwoThirds(): T? =
    groupingBy { it }
        .eachCount()
        .entries
        .firstOrNull { it.value * 3 >= size * 2 }
        ?.key
