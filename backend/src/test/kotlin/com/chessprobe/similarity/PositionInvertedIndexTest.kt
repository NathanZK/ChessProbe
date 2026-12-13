package com.chessprobe.similarity

import com.chessprobe.similarity.clustering.isPawnToken
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.UUID

private data class ShortlistCase(
    val query: PositionDocument,
    val alpha: Double?,
    val limit: Int,
    val side: String,
)

class PositionInvertedIndexTest {
    private val extractor = RelationalPawnTokenExtractor()

    private val fen1 = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val fen2 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
    private val fen3 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
    private val fen4 = "8/5pk1/4p1p1/7p/4P3/5PP1/5K1P/8 w - - 0 40"

    @Test
    fun `queryCandidates caps results to maxCandidates`() {
        val index = PositionInvertedIndex()
        val docs =
            (1..250).map { i ->
                val fen = if (i % 2 == 0) fen2 else fen3
                extractor.extractDocument(UUID.randomUUID(), fen, includeReachability = true)
            }
        index.index(docs)

        val queryDoc = extractor.extractDocument(UUID.randomUUID(), fen1, includeReachability = false)
        val candidates = index.queryCandidates(queryDoc.terms.keys, maxCandidates = 200)

        assertTrue(candidates.size <= 200, "Candidate count must be capped at 200, but was ${candidates.size}")
    }

    @Test
    fun `queryCandidates ranks positions by token overlap count`() {
        val index = PositionInvertedIndex()
        val docSimilar = extractor.extractDocument(UUID.randomUUID(), fen3, includeReachability = true)
        val docUnrelated = extractor.extractDocument(UUID.randomUUID(), fen4, includeReachability = true)

        index.index(listOf(docSimilar, docUnrelated))

        val queryDoc = extractor.extractDocument(UUID.randomUUID(), fen1, includeReachability = false)
        val candidates = index.queryCandidates(queryDoc.terms.keys, maxCandidates = 10)

        assertEquals(2, candidates.size)
        assertEquals(docSimilar.positionId, candidates[0].positionId, "More similar position should rank first in candidate generation")
    }

    @Test
    fun `queryCandidates returns empty list when index is empty or no terms match`() {
        val index = PositionInvertedIndex()
        val queryDoc = extractor.extractDocument(UUID.randomUUID(), fen1, includeReachability = false)
        val candidates = index.queryCandidates(queryDoc.terms.keys, maxCandidates = 200)

        assertTrue(candidates.isEmpty())
    }

    @Test
    fun `generateCandidates filters candidates by active turn before truncation preventing pool starvation`() {
        val index = PositionInvertedIndex()
        // Index 200 Black-to-move documents with high term overlap
        val blackDocs =
            (1..200).map {
                extractor.extractDocument(
                    UUID.randomUUID(),
                    "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                    includeReachability = true,
                )
            }
        // Index 5 White-to-move documents with lower term overlap
        val whiteDocs =
            (1..5).map {
                extractor.extractDocument(
                    UUID.randomUUID(),
                    "8/5pk1/4p1p1/7p/4P3/5PP1/5K1P/8 w - - 0 40",
                    includeReachability = true,
                )
            }
        index.index(blackDocs + whiteDocs)

        // Query with terms overlapping both, active turn = "w"
        val queryTerms = setOf("piece|white|pawn|f3", "piece|white|king|f2", "piece|white|pawn|e4")
        val candidates = index.generateCandidates(queryTerms, activeTurn = "w", maxCandidates = 200)

        assertEquals(5, candidates.size, "Should return all 5 White candidates; Black candidates must not starve pool")
        assertTrue(candidates.all { it.sideToMove == "w" }, "All candidates must have sideToMove == 'w'")
    }

    @Test
    fun `generateCandidates overloads preserve backward compatibility and case insensitivity`() {
        val index = PositionInvertedIndex()
        val whiteDoc = extractor.extractDocument(UUID.randomUUID(), fen1, includeReachability = true)
        val blackDoc = extractor.extractDocument(UUID.randomUUID(), fen2, includeReachability = true)
        index.index(listOf(whiteDoc, blackDoc))

        val queryTerms = whiteDoc.terms.keys
        val defaultCandidates = index.generateCandidates(queryTerms)
        val explicitWhiteCandidates = index.generateCandidates(queryTerms, activeTurn = "w")
        val upperCaseWhiteCandidates = index.generateCandidates(queryTerms, activeTurn = "W")
        val blackCandidates = index.generateCandidates(queryTerms, activeTurn = "b")

        assertEquals(explicitWhiteCandidates.map { it.positionId }, defaultCandidates.map { it.positionId })
        assertEquals(explicitWhiteCandidates.map { it.positionId }, upperCaseWhiteCandidates.map { it.positionId })
        assertEquals(listOf(whiteDoc.positionId), explicitWhiteCandidates.map { it.positionId })
        assertEquals(listOf(blackDoc.positionId), blackCandidates.map { it.positionId })
    }

    @Test
    fun `generateCandidates with alpha 1_0 prioritizes pawn matches over piece matches`() {
        val index = PositionInvertedIndex()
        // docPawn shares 2 pawn tokens and 0 piece tokens with query
        val docPawn =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "fenPawn w - -",
                canonicalFen = "fenPawn w - -",
                terms = mapOf("Ie4" to 1.0, "Id4" to 1.0),
            )
        // docPiece shares 0 pawn tokens and 10 piece tokens with query
        val docPiece =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "fenPiece w - -",
                canonicalFen = "fenPiece w - -",
                terms = (1..10).associate { "piece|white|knight|s$it" to 1.0 },
            )
        index.index(listOf(docPawn, docPiece))

        val queryTerms = setOf("Ie4", "Id4") + (1..10).map { "piece|white|knight|s$it" }

        // With alpha = 1.0, docPawn must rank first
        val pawnFirst = index.generateCandidates(queryTerms, activeTurn = "w", alpha = 1.0)
        assertEquals(docPawn.positionId, pawnFirst[0].positionId)

        // With alpha = 0.0, docPiece must rank first
        val pieceFirst = index.generateCandidates(queryTerms, activeTurn = "w", alpha = 0.0)
        assertEquals(docPiece.positionId, pieceFirst[0].positionId)
    }

    @Test
    fun `generateCandidates breaks score ties using canonicalFen ascending`() {
        val index = PositionInvertedIndex()
        val docZ =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "z_fen w - - 0 1",
                canonicalFen = "z_fen w - - 0 1",
                terms = mapOf("P(e4)" to 1.0),
            )
        val docA =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "a_fen w - - 0 1",
                canonicalFen = "a_fen w - - 0 1",
                terms = mapOf("P(e4)" to 1.0),
            )
        index.index(listOf(docZ, docA))

        val candidates = index.generateCandidates(setOf("P(e4)"), activeTurn = "w", maxCandidates = 10)
        assertEquals(2, candidates.size)
        assertEquals("a_fen w - - 0 1", candidates[0].canonicalFen)
        assertEquals("z_fen w - - 0 1", candidates[1].canonicalFen)
    }

    @Test
    fun `generateCandidates rejects invalid alpha`() {
        val index = PositionInvertedIndex()
        val doc = extractor.extractDocument(UUID.randomUUID(), fen1, includeReachability = false)
        index.index(listOf(doc))

        org.junit.jupiter.api.assertThrows<IllegalArgumentException> {
            index.generateCandidates(doc.terms.keys, activeTurn = "w", maxCandidates = 10, alpha = -0.1)
        }
        org.junit.jupiter.api.assertThrows<IllegalArgumentException> {
            index.generateCandidates(doc.terms.keys, activeTurn = "w", maxCandidates = 10, alpha = 1.1)
        }
        org.junit.jupiter.api.assertThrows<IllegalArgumentException> {
            index.generateCandidates(doc.terms.keys, activeTurn = "w", maxCandidates = 10, alpha = Double.NaN)
        }
    }

    @Test
    fun `queryCandidates forwards alpha parameter and alters candidate ranking between pawn and piece weighting`() {
        val index = PositionInvertedIndex()
        val docPawn =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "fenPawn w - -",
                canonicalFen = "fenPawn w - -",
                terms = mapOf("Ie4" to 1.0, "Id4" to 1.0),
            )
        val docPiece =
            PositionDocument(
                positionId = UUID.randomUUID(),
                fen = "fenPiece w - -",
                canonicalFen = "fenPiece w - -",
                terms = (1..10).associate { "piece|white|knight|s$it" to 1.0 },
            )
        index.index(listOf(docPawn, docPiece))

        val queryTerms = setOf("Ie4", "Id4") + (1..10).map { "piece|white|knight|s$it" }

        val pawnFirst = index.queryCandidates(queryTerms, activeTurn = "w", alpha = 1.0)
        assertEquals(docPawn.positionId, pawnFirst[0].positionId)

        val pieceFirst = index.queryCandidates(queryTerms, activeTurn = "w", alpha = 0.0)
        assertEquals(docPiece.positionId, pieceFirst[0].positionId)
    }

    private fun termFactors(
        queryTerms: Set<String>,
        alpha: Double?,
    ): (String) -> Double {
        if (alpha == null) return { 1.0 }
        val pawns = queryTerms.count { isPawnToken(it) }
        val pieces = queryTerms.size - pawns
        val pawnShare = if (pawns > 0 && alpha > 0.0) alpha / pawns else 0.0
        val pieceShare = if (pieces > 0 && alpha < 1.0) (1.0 - alpha) / pieces else 0.0
        return { term -> if (isPawnToken(term)) pawnShare else pieceShare }
    }

    /**
     * The scoring the index used before it kept scores in an array: a UUID-keyed map of summed IDF, sorted in full.
     * Its order among equal scores and equal canonical FENs was map order; the oracle breaks that tie by position id,
     * which is the one fixed order the index now guarantees.
     */
    private fun mapBasedShortlist(
        docs: List<PositionDocument>,
        queryTerms: Set<String>,
        side: String,
        maxCandidates: Int,
        alpha: Double?,
    ): List<UUID> {
        val postings = HashMap<String, MutableList<UUID>>()
        docs.forEach { d -> d.terms.keys.forEach { postings.getOrPut(it) { mutableListOf() }.add(d.positionId) } }
        val factorOf = termFactors(queryTerms, alpha)
        val scores = HashMap<UUID, Double>()
        queryTerms.forEach { term ->
            val list = postings[term]
            if (factorOf(term) > 0.0 && list != null) {
                val idf = kotlin.math.ln(1.0 + ((docs.size - list.size + 0.5) / (list.size + 0.5)))
                list.forEach { scores.merge(it, factorOf(term) * idf, Double::plus) }
            }
        }
        val byId = docs.associateBy { it.positionId }
        return scores.entries
            .map { byId.getValue(it.key) to it.value }
            .filter { it.first.sideToMove == side }
            .sortedWith(
                compareByDescending<Pair<PositionDocument, Double>> {
                    it.second
                }.thenBy { it.first.canonicalFen }.thenBy { it.first.positionId },
            ).take(maxCandidates)
            .map { it.first.positionId }
    }

    @Test
    fun `the array based shortlist is the same as summing scores in a map, for every query, alpha and limit`() {
        val random = java.util.Random(20261213)
        val vocabulary = (0 until 40).map { if (it % 2 == 0) "Ie$it" else "piece|white|knight|s$it" }
        var previousTerms: Map<String, Double> = emptyMap()
        val docs =
            (0 until 400).map { n ->
                // Every tenth position repeats the term set of the one before it, so equal scores really occur.
                val terms =
                    vocabulary.filter { random.nextInt(100) < 30 }.associateWith { 1.0 }.let {
                        if (n % 10 ==
                            9
                        ) {
                            previousTerms
                        } else {
                            it
                        }
                    }
                previousTerms = terms
                // Several positions share a canonical FEN and a score, so ties are exercised.
                val side = if (random.nextBoolean()) "w" else "b"
                PositionDocument(UUID(0, n.toLong()), "f$n $side - -", "tie${n % 7} $side - -", terms)
            }
        val index = PositionInvertedIndex()
        index.index(docs)

        val cases =
            docs.take(120).flatMap { query ->
                listOf(null, 0.0, 0.35, 1.0).flatMap { alpha ->
                    listOf(1, 7, 50, 1000).flatMap { limit -> listOf("w", "b").map { side -> ShortlistCase(query, alpha, limit, side) } }
                }
            }
        cases.forEach { (query, alpha, limit, side) ->
            val expected = mapBasedShortlist(docs, query.terms.keys, side, limit, alpha)
            val actual = index.queryCandidates(query.terms.keys, side, limit, alpha).map { it.positionId }
            assertEquals(expected, actual, "side=$side alpha=$alpha limit=$limit query=${query.positionId}")
        }
    }

    @Test
    fun `an empty query, no side match and a zero limit give no candidates`() {
        val index = PositionInvertedIndex()
        val doc = PositionDocument(UUID.randomUUID(), "f w - -", "f w - -", mapOf("Ie4" to 1.0))
        index.index(listOf(doc))
        assertTrue(index.queryCandidates(emptySet(), "w").isEmpty())
        assertTrue(index.queryCandidates(setOf("Ie4"), "b").isEmpty())
        assertTrue(index.queryCandidates(setOf("Ie4"), "w", maxCandidates = 0).isEmpty())
    }

    @Test
    fun `a position indexed twice keeps its duplicate postings, and indexing after a query is seen by the next query`() {
        val index = PositionInvertedIndex()
        val a = PositionDocument(UUID(0, 1), "a w - -", "a w - -", mapOf("Ie4" to 1.0, "Id4" to 1.0))
        val b = PositionDocument(UUID(0, 2), "b w - -", "b w - -", mapOf("Ie4" to 1.0))
        index.index(listOf(a, b))
        assertEquals(listOf(a.positionId, b.positionId), index.queryCandidates(setOf("Ie4", "Id4"), "w").map { it.positionId })

        // Indexing a again doubles its postings (as before the array change), and a new document is found at once.
        val c = PositionDocument(UUID(0, 3), "c w - -", "c w - -", mapOf("Id4" to 1.0, "Ie4" to 1.0, "Ic4" to 1.0))
        index.index(listOf(a, c))
        val ranked = index.queryCandidates(setOf("Ie4", "Id4", "Ic4"), "w").map { it.positionId }
        assertEquals(setOf(a.positionId, b.positionId, c.positionId), ranked.toSet())
        assertTrue(ranked.indexOf(a.positionId) < ranked.indexOf(b.positionId), "a has doubled postings and shares more terms than b")
    }
}
