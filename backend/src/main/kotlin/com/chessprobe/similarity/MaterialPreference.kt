package com.chessprobe.similarity

import java.util.PriorityQueue
import kotlin.math.abs

/**
 * Picks which of the positions found by [DynamicInvertedIndex] fill a candidate budget, preferring material like the
 * query's.
 *
 * A depth-10 line is a noisy sample of what a position is about, so BM25 alone ranks many positions too low whose deeper
 * lines agree with the query's. Similar material makes such agreement likelier. The first [PROTECTED] places stay plain
 * BM25, because the preference helps coverage but blurs the best matches.
 */
object MaterialPreference {
    /** Leading candidates kept in plain BM25 order. */
    const val PROTECTED = 40

    // Chosen on the second benchmark corpus only; see docs/experiments/dynamic-retrieval-material-preference.md.
    private const val PENALTY_PER_PAWN = 0.03
    private const val PIECES = "QRBNP"
    private val VALUES = intArrayOf(9, 5, 3, 3, 1, 9, 5, 3, 3, 1)

    /** FEN character to its place in a material count: White's pieces, then Black's; -1 for the rest. */
    private val SLOTS = IntArray(128) { (PIECES + PIECES.lowercase()).indexOf(it.toChar()) }

    /**
     * At most [budget] of [ranked], which must hold every match of the query, best BM25 score first. After the first
     * [PROTECTED], a candidate ranks by its share of the best score, less a penalty per pawn of material difference;
     * ties keep their order. Scores are returned unchanged, so they need not fall monotonically.
     *
     * @throws IllegalArgumentException when [budget] is not positive.
     */
    fun select(
        ranked: List<ScoredCandidate>,
        queryFen: String,
        budget: Int,
    ): List<ScoredCandidate> {
        require(budget > 0) { "budget must be positive, but was: $budget" }
        if (budget <= PROTECTED || ranked.size <= PROTECTED) return ranked.take(budget)
        val room = budget - PROTECTED
        val material = material(queryFen)
        val best = ranked.first().score
        val worstFirst = PriorityQueue(compareBy<Pair<Int, Double>> { it.second }.thenByDescending { it.first })
        for (i in PROTECTED until ranked.size) {
            val share = ranked[i].score / best
            // The penalty only lowers a share and shares only fall, so nothing further down can still get in.
            if (worstFirst.size == room && share <= worstFirst.peek().second) break
            val value = share - PENALTY_PER_PAWN * distance(material, material(ranked[i].canonicalFen))
            if (worstFirst.size == room) {
                if (value <= worstFirst.peek().second) continue
                worstFirst.poll()
            }
            worstFirst += i to value
        }
        return ranked.take(PROTECTED) + worstFirst.sortedWith(worstFirst.comparator().reversed()).map { ranked[it.first] }
    }

    /** Piece counts by type, the side to move's first. One pass without substrings, as it runs for most matches of a query. */
    private fun material(fen: String): IntArray {
        val counts = IntArray(2 * PIECES.length)
        val boardEnd = fen.indexOf(' ')
        val blackToMove = fen[boardEnd + 1].lowercaseChar() == 'b'
        for (i in 0 until boardEnd) {
            val slot = SLOTS[fen[i].code]
            if (slot >= 0) counts[if (blackToMove) (slot + PIECES.length) % counts.size else slot]++
        }
        return counts
    }

    private fun distance(
        a: IntArray,
        b: IntArray,
    ): Int {
        var sum = 0
        for (i in a.indices) sum += VALUES[i] * abs(a[i] - b[i])
        return sum
    }
}
