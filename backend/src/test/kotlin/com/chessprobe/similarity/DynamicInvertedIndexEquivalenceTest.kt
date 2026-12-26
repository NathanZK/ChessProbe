package com.chessprobe.similarity

import org.junit.jupiter.api.Test
import java.util.UUID
import kotlin.math.ln
import kotlin.random.Random
import kotlin.test.assertEquals

/** Holds [DynamicInvertedIndex] to the exact answers of the plain map-and-full-sort BM25 it replaced. */
class DynamicInvertedIndexEquivalenceTest {
    private class ReferenceIndex {
        val documents = mutableMapOf<UUID, PositionDocument>()
        private val postings = mutableMapOf<String, MutableList<UUID>>()
        private val docLengths = mutableMapOf<UUID, Double>()
        private var avgDocLen = 0.0

        val footprint: Long
            get() = documents.size * 630L + postings.values.sumOf { it.size } * 32L + 1024L

        fun index(docs: List<PositionDocument>) {
            docs.forEach { doc ->
                documents[doc.positionId] = doc
                docLengths[doc.positionId] = doc.terms.values.sum()
                doc.terms
                    .filterValues { it > 0.0 }
                    .keys
                    .forEach { postings.getOrPut(it) { mutableListOf() }.add(doc.positionId) }
            }
            avgDocLen = if (documents.isNotEmpty()) docLengths.values.sum() / documents.size else 0.0
        }

        /** All matches in ranking order, and the number of postings read. */
        fun retrieve(
            query: Set<String>,
            turn: String,
        ): Pair<List<ScoredCandidate>, Long> {
            val side = mapOf("w" to "w", "white" to "w", "b" to "b", "black" to "b")[turn.trim().lowercase()]
            if (query.isEmpty() || documents.isEmpty() || side == null) return emptyList<ScoredCandidate>() to 0L
            val visited = query.sumOf { postings[it]?.size?.toLong() ?: 0L }
            val ids = query.flatMap { postings[it].orEmpty() }.toSet()
            val matches =
                ids
                    .map { documents.getValue(it) }
                    .filter { it.sideToMove == side && avgDocLen != 0.0 }
                    .map { ScoredCandidate(it.positionId, it.canonicalFen, score(it, query)) }
                    .filter { it.score > 0.0 }
                    .sortedWith(
                        compareByDescending<ScoredCandidate> { it.score }.thenBy { it.canonicalFen }.thenBy { it.positionId },
                    )
            return matches to visited
        }

        private fun score(
            doc: PositionDocument,
            query: Set<String>,
        ): Double {
            val normalization = 1.2 * (1.0 - 0.75 + 0.75 * docLengths.getValue(doc.positionId) / avgDocLen)
            var score = 0.0
            for (term in query.sorted()) {
                val tf = doc.terms[term] ?: continue
                if (tf <= 0.0) continue
                val df = postings[term]?.size ?: 0
                val idf = ln(1.0 + (documents.size - df + 0.5) / (df + 0.5))
                score += idf * (tf * (1.2 + 1.0)) / (tf + normalization)
            }
            return score
        }
    }

    private val vocabulary = List(14) { "t$it" }
    private val weights = listOf(0.0, 0.3, 1.0, 1.0, 2.0, 2.7, 5.0)

    private fun Random.document(id: UUID): PositionDocument {
        val terms = List(nextInt(0, 7)) { vocabulary.random(this) to weights.random(this) }.toMap()
        // Few FENs and few distinct term bags, so scores and FENs tie often.
        val fen = "8/8/8/8/8/8/${nextInt(4)}/8 ${if (nextBoolean()) "w" else "b"} - -"
        return PositionDocument(positionId = id, fen = fen, canonicalFen = fen, terms = terms)
    }

    private fun assertSame(
        random: Random,
        reference: ReferenceIndex,
        index: DynamicInvertedIndex,
    ) {
        val query = List(random.nextInt(0, 8)) { (vocabulary + "unknown").random(random) }.toSet()
        val turn = listOf("w", "b", "White", " black ", "x").random(random)
        val limit = listOf(1, 2, 7, 1_000).random(random)
        val (expected, visited) = reference.retrieve(query, turn)

        val (actual, metrics) = index.retrieveCandidatesWithMetrics(query, turn, limit)

        assertEquals(
            expected.take(limit).map { it.positionId to it.score.toRawBits() },
            actual.map { it.positionId to it.score.toRawBits() },
        )
        assertEquals(expected.take(limit).map { it.canonicalFen }, actual.map { it.canonicalFen })
        assertEquals(visited to expected.size, metrics.postingsVisited to metrics.candidateCount)
        assertEquals(metrics, index.lastTraversalMetrics)
    }

    @Test
    fun `matches the reference over seeded corpora, including later batches and re-indexed positions`() {
        repeat(200) { seed ->
            val random = Random(seed)
            val reference = ReferenceIndex()
            val index = DynamicInvertedIndex()
            val ids = List(random.nextInt(1, 40)) { UUID(random.nextLong(), random.nextLong()) }

            repeat(3) { batch ->
                // The first batch is distinct positions; later ones add and replace.
                val chosen = if (batch == 0) ids.take(ids.size / 2 + 1) else List(random.nextInt(0, 8)) { ids.random(random) }
                val docs = chosen.map { random.document(it) }
                reference.index(docs)
                index.index(docs)

                assertEquals(reference.documents.size, index.size)
                assertEquals(reference.footprint, index.estimatedHeapFootprintBytes())
                repeat(25) { assertSame(random, reference, index) }
            }
        }
    }
}
