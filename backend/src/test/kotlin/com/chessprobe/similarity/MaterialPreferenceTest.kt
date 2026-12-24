package com.chessprobe.similarity

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.util.UUID

class MaterialPreferenceTest {
    private val query = "4k3/8/8/8/8/8/4P3/R3K3 w - - 0 1"
    private val same = "3k4/8/8/8/8/4P3/8/R3K3 w - -"
    private val queenMore = "3k4/8/8/8/8/4P3/8/RQ2K3 w - -"

    private fun ranked(
        size: Int,
        score: (Int) -> Double = { 10.0 - it * 0.01 },
        fen: (Int) -> String,
    ) = List(size) { ScoredCandidate(UUID(0, it.toLong()), fen(it), score(it)) }

    @Test
    fun `the protected places and small budgets keep the BM25 order`() {
        val all = ranked(100) { if (it == 99) same else queenMore }
        assertEquals(all.take(40), MaterialPreference.select(all, query, 60).take(40))
        assertEquals(all.take(25), MaterialPreference.select(all, query, 25))
        assertEquals(all.take(30), MaterialPreference.select(all.take(30), query, 60))
        assertEquals(emptyList<ScoredCandidate>(), MaterialPreference.select(emptyList(), query, 60))
    }

    @Test
    fun `after the protected places the same material passes a slightly better score`() {
        val all = ranked(100) { if (it >= 90) same else queenMore }
        val expected = (0 until 40) + (90 until 100) + (40 until 50)
        assertEquals(expected.map { all[it] }, MaterialPreference.select(all, query, 60))
    }

    @Test
    fun `a much better score still beats the same material`() {
        val all = ranked(42, score = { if (it == 41) 1.0 else 10.0 }) { if (it == 41) same else queenMore }
        assertEquals(all.take(41), MaterialPreference.select(all, query, 41))
    }

    @Test
    fun `material is compared from the side to move`() {
        val mirrored = "r3k3/4p3/8/8/8/8/8/4K3 b - -"
        val swapped = "r3k3/4p3/8/8/8/8/8/4K3 w - -"
        val all = ranked(42, score = { 10.0 }) { if (it == 41) mirrored else swapped }
        assertEquals(all.take(40) + all[41], MaterialPreference.select(all, query, 41))
        // The validator lets an uppercase side to move through.
        assertEquals(all.take(40) + all[41], MaterialPreference.select(all, "$mirrored 0 1".replace(" b ", " B "), 41))
    }

    @Test
    fun `equal values keep the BM25 order`() {
        val all = ranked(100, score = { 10.0 }) { same }
        assertEquals(all.take(60), MaterialPreference.select(all, query, 60))
    }

    @Test
    fun `scores count relative to the best one`() {
        // A tenth of the best score less: more than one pawn costs, less than a queen, whatever the scale of the scores.
        val pawnMore = "3k4/8/8/8/8/4P3/4P3/R3K3 w - -"
        for (best in listOf(1.0, 100.0)) {
            val score = { i: Int -> if (i == 41) best * 0.9 else best }
            val nearly = ranked(42, score) { if (it == 41) same else pawnMore }
            assertEquals(nearly.take(41), MaterialPreference.select(nearly, query, 41))
            val far = ranked(42, score) { if (it == 41) same else queenMore }
            assertEquals(far.take(40) + far[41], MaterialPreference.select(far, query, 41))
        }
    }

    @Test
    fun `each piece counts with its value`() {
        // One piece more than the query. Bishop, knight, bishop stay in this order only if both cost the same.
        val fens = listOf("Q", "R", "B", "N", "B", "P").map { "3k4/8/8/8/8/4P3/8/R${it}2K3 w - -" }
        val all = ranked(46, score = { 10.0 }) { if (it < 40) same else fens[it - 40] }
        val nearestFirst = listOf(45, 42, 43, 44, 41, 40)
        for (places in 1..5) {
            val expected = (0 until 40) + nearestFirst.take(places)
            assertEquals(expected.map { all[it] }, MaterialPreference.select(all, query, 40 + places))
        }
    }

    @Test
    fun `a budget must be positive`() {
        assertThrows<IllegalArgumentException> { MaterialPreference.select(emptyList(), query, 0) }
    }

    @Test
    fun `stopping early returns what ranking every candidate would`() {
        val fens = listOf(same, queenMore, "3k4/8/8/8/8/4P3/8/4K3 w - -", "3kr3/pp6/8/8/8/4P3/8/R3K3 w - -")
        val distance = listOf(0, 9, 5, 7)
        val all = ranked(500, score = { 10.0 / (1 + it * 0.02) }) { fens[it * 7 % 4] }
        val tail = (40 until 500).sortedByDescending { all[it].score / all[0].score - 0.03 * distance[it * 7 % 4] }
        assertEquals(all.take(40) + tail.take(60).map { all[it] }, MaterialPreference.select(all, query, 100))
    }
}
