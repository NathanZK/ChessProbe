package com.chessprobe.similarity

import com.chessprobe.similarity.clustering.isPawnToken
import java.util.PriorityQueue
import java.util.UUID
import kotlin.math.ln

/**
 * In-memory inverted index over structural [PositionDocument]s that shortlists candidates by summed IDF of
 * shared tokens (term weights are ignored); full BM25 scoring happens later in [PositionSimilarityScorer].
 *
 * Not thread-safe for writes: build it with [index] before sharing; concurrent queries afterwards are safe.
 *
 * Documents get a dense ordinal and postings hold ordinals, so a query adds up its scores in a reused array instead of
 * a map keyed by UUID: the same sums in the same order, without a boxed entry per shared token. This is what keeps
 * building a similarity graph over tens of thousands of positions (one query per position) within a desktop's memory.
 */
class PositionInvertedIndex : PositionSimilarityCandidateGenerator {
    private val ordinals = mutableMapOf<UUID, Int>()
    private val documents = mutableListOf<PositionDocument>()
    private val postings = mutableMapOf<String, IntPostings>()
    private val scratch = ThreadLocal<ScoreScratch>()

    /** A growing list of document ordinals that does not box them. */
    private class IntPostings {
        var values = IntArray(4)
        var size = 0

        fun add(value: Int) {
            if (size == values.size) values = values.copyOf(size * 2)
            values[size++] = value
        }
    }

    /** One thread's score array; [stamp] marks which entries belong to the query being answered, so nothing is cleared. */
    private class ScoreScratch(
        capacity: Int,
    ) {
        val scores = DoubleArray(capacity)
        val stamp = IntArray(capacity)
        var touched = IntArray(64)
        var touchedCount = 0
        var generation = 0

        fun begin() {
            generation++
            touchedCount = 0
        }

        fun add(
            ordinal: Int,
            weight: Double,
        ) {
            if (stamp[ordinal] != generation) {
                stamp[ordinal] = generation
                scores[ordinal] = weight
                if (touchedCount == touched.size) touched = touched.copyOf(touchedCount * 2)
                touched[touchedCount++] = ordinal
            } else {
                scores[ordinal] += weight
            }
        }
    }

    /**
     * Adds [docs] to the index. A position indexed twice replaces its document but keeps duplicate
     * postings, inflating its scores, so index each position once.
     */
    fun index(docs: Collection<PositionDocument>) {
        docs.forEach { doc ->
            val ordinal = ordinals[doc.positionId]
            val own =
                if (ordinal == null) {
                    documents.add(doc)
                    documents.size - 1
                } else {
                    documents[ordinal] = doc
                    ordinal
                }
            ordinals[doc.positionId] = own
            doc.terms.keys.forEach { term ->
                postings.computeIfAbsent(term) { IntPostings() }.add(own)
            }
        }
    }

    /**
     * Shortlists candidates for [activeTurn]; same as [generateCandidates] with [alpha].
     */
    fun queryCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
        alpha: Double? = null,
    ): List<PositionDocument> = generateCandidates(queryTerms, activeTurn, maxCandidates, alpha = alpha)

    /**
     * Shortlists candidates assuming White to move; kept for legacy callers. Prefer the overload that
     * takes the side to move.
     */
    fun queryCandidates(
        queryTerms: Set<String>,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
    ): List<PositionDocument> = generateCandidates(queryTerms, maxCandidates)

    override fun generateCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int,
    ): List<PositionDocument> = generateCandidates(queryTerms, activeTurn, maxCandidates, alpha = null)

    /**
     * Returns up to [maxCandidates] indexed documents sharing at least one token with [queryTerms] and
     * whose side to move equals [activeTurn] (case-insensitive `w`/`b`), best first (ties by canonical FEN).
     *
     * Each shared token adds its BM25-style IDF over the whole index. With [alpha] `null` all tokens weigh
     * 1; otherwise pawn-structure tokens share a total weight of [alpha] and piece tokens share
     * `1 - alpha`, split evenly within each group. Returns an empty list for empty [queryTerms] or an
     * empty index.
     *
     * @throws IllegalArgumentException when [alpha] is not finite or outside [0.0, 1.0].
     */
    fun generateCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = PositionSimilarityCandidateGenerator.DEFAULT_MAX_CANDIDATES,
        alpha: Double? = null,
    ): List<PositionDocument> {
        if (alpha != null) {
            require(alpha.isFinite() && alpha in 0.0..1.0) { "alpha must be finite and in [0.0, 1.0]" }
        }

        val totalDocs = documents.size
        if (queryTerms.isEmpty() || totalDocs == 0) return emptyList()

        val scores = accumulatePostingScores(queryTerms, totalDocs, alpha)
        if (scores.touchedCount == 0) return emptyList()

        return bestCandidates(scores, activeTurn.lowercase(), maxCandidates)
    }

    /** The best [maxCandidates] scored documents on the side to move: highest score first, then canonical FEN, then id. */
    private fun bestCandidates(
        scores: ScoreScratch,
        sideToMove: String,
        maxCandidates: Int,
    ): List<PositionDocument> {
        if (maxCandidates <= 0) return emptyList()
        val better =
            compareByDescending<Pair<PositionDocument, Double>> { it.second }
                .thenBy { it.first.canonicalFen }
                .thenBy { it.first.positionId }
        // The head of this queue is the worst candidate kept so far.
        val kept = PriorityQueue(minOf(maxCandidates, 256) + 1, better.reversed())
        for (i in 0 until scores.touchedCount) {
            val ordinal = scores.touched[i]
            val doc = documents[ordinal]
            if (doc.sideToMove != sideToMove) continue
            val entry = doc to scores.scores[ordinal]
            if (kept.size < maxCandidates) {
                kept.add(entry)
            } else if (better.compare(entry, kept.peek()) < 0) {
                kept.poll()
                kept.add(entry)
            }
        }
        return kept.sortedWith(better).map { it.first }
    }

    private fun accumulatePostingScores(
        queryTerms: Set<String>,
        totalDocs: Int,
        alpha: Double?,
    ): ScoreScratch {
        val pawnMultiplier = computePawnMultiplier(queryTerms, alpha)
        val pieceMultiplier = computePieceMultiplier(queryTerms, alpha)
        val candidateScores = scratchFor(totalDocs)
        candidateScores.begin()

        queryTerms.forEach { term ->
            val factor = resolveTermFactor(term, alpha, pawnMultiplier, pieceMultiplier)
            if (factor > 0.0) {
                accumulateTermPostings(term, factor, totalDocs, candidateScores)
            }
        }
        return candidateScores
    }

    private fun scratchFor(capacity: Int): ScoreScratch {
        val existing = scratch.get()
        if (existing != null && existing.scores.size >= capacity) return existing
        return ScoreScratch(capacity).also { scratch.set(it) }
    }

    private fun computePawnMultiplier(
        queryTerms: Set<String>,
        alpha: Double?,
    ): Double {
        if (alpha == null) return 1.0
        val count = queryTerms.count { isPawnToken(it) }
        return if (count > 0 && alpha > 0.0) alpha / count.toDouble() else 0.0
    }

    private fun computePieceMultiplier(
        queryTerms: Set<String>,
        alpha: Double?,
    ): Double {
        if (alpha == null) return 1.0
        val pawnCount = queryTerms.count { isPawnToken(it) }
        val pieceCount = queryTerms.size - pawnCount
        return if (pieceCount > 0 && alpha < 1.0) (1.0 - alpha) / pieceCount.toDouble() else 0.0
    }

    private fun resolveTermFactor(
        term: String,
        alpha: Double?,
        pawnMultiplier: Double,
        pieceMultiplier: Double,
    ): Double =
        when {
            alpha == null -> 1.0
            isPawnToken(term) -> pawnMultiplier
            else -> pieceMultiplier
        }

    private fun accumulateTermPostings(
        term: String,
        factor: Double,
        totalDocs: Int,
        scores: ScoreScratch,
    ) {
        val postingList = postings[term] ?: return
        val df = postingList.size
        val idf = ln(1.0 + ((totalDocs - df + 0.5) / (df + 0.5)))
        val weightedIdf = factor * idf
        for (i in 0 until postingList.size) {
            scores.add(postingList.values[i], weightedIdf)
        }
    }
}
