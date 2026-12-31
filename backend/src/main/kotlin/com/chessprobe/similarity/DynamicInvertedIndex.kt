package com.chessprobe.similarity

import java.util.PriorityQueue
import java.util.UUID
import kotlin.math.ln

/**
 * A dynamic-index hit for one query.
 *
 * @property positionId id of the matched position.
 * @property canonicalFen the matched position's 4-field canonical FEN.
 * @property score BM25 relevance against the query tokens: positive, unbounded, comparable only within
 *   one query.
 */
data class ScoredCandidate(
    val positionId: UUID,
    val canonicalFen: String,
    val score: Double,
)

/**
 * Cost of one [DynamicInvertedIndex] retrieval, for diagnostics.
 *
 * @property postingsVisited posting-list entries read across all query terms, before side-to-move
 *   filtering.
 * @property candidateCount candidates with a positive score, before the `maxCandidates` cut.
 * @property traversalLatencyMs wall-clock time of the retrieval, in milliseconds.
 */
data class TraversalMetrics(
    val postingsVisited: Long,
    val candidateCount: Int,
    val traversalLatencyMs: Double,
)

/**
 * Inverted index over dynamic (tactical-continuation) [PositionDocument]s that retrieves candidates by
 * BM25 score (k1 = 1.2, b = 0.75) with statistics over the whole indexed corpus.
 *
 * Indexing is not thread-safe: build it fully (via the constructor or [index]) before sharing. After that,
 * concurrent retrievals are safe. Only terms with a positive weight are posted.
 *
 * Documents and terms get dense numbers and postings are primitive arrays, so a query adds up its scores in a reused
 * array instead of a set and a sorted list of every match.
 */
class DynamicInvertedIndex(
    docs: Collection<PositionDocument> = emptyList(),
) {
    private val ordinals = mutableMapOf<UUID, Int>()
    private val documents = mutableListOf<PositionDocument>()
    private val termIds = mutableMapOf<String, Int>()
    private val postings = mutableListOf<TermPostings>()
    private val scratch = ThreadLocal<ScoreScratch>()

    /** BM25 length normalization per document ordinal. */
    private var normalizations = DoubleArray(0)
    private var avgDocLen: Double = 0.0

    /** One term's document ordinals and the term's weight in each; a weight of 0 marks an entry a re-index retired. */
    private class TermPostings {
        var ordinals = IntArray(4)
        var frequencies = DoubleArray(4)
        var size = 0

        fun add(
            ordinal: Int,
            frequency: Double,
        ) {
            if (size == ordinals.size) {
                ordinals = ordinals.copyOf(size * 2)
                frequencies = frequencies.copyOf(size * 2)
            }
            ordinals[size] = ordinal
            frequencies[size++] = frequency
        }

        fun replace(
            ordinal: Int,
            frequency: Double,
        ) {
            for (i in 0 until size) {
                if (ordinals[i] == ordinal) frequencies[i] = frequency
            }
        }
    }

    /** One thread's score arrays; only the [touched] entries of the last query are cleared before the next. */
    private class ScoreScratch(
        capacity: Int,
    ) {
        val scores = DoubleArray(capacity)

        /** 1-based number of the last query term added to each ordinal; 0 when untouched. */
        val lastTerm = IntArray(capacity)
        val touched = IntArray(capacity)
        var touchedCount = 0

        fun begin() {
            for (i in 0 until touchedCount) lastTerm[touched[i]] = 0
            touchedCount = 0
        }

        fun add(
            ordinal: Int,
            termNumber: Int,
            weight: Double,
        ) {
            if (lastTerm[ordinal] == 0) {
                scores[ordinal] = 0.0
                touched[touchedCount++] = ordinal
            }
            lastTerm[ordinal] = termNumber
            scores[ordinal] += weight
        }
    }

    /** Number of distinct positions indexed. */
    val size: Int
        get() = documents.size

    /**
     * Metrics of the most recent retrieval on any thread, or `null` before the first one; last writer wins
     * under concurrency.
     */
    @Volatile
    var lastTraversalMetrics: TraversalMetrics? = null
        private set

    init {
        if (docs.isNotEmpty()) {
            index(docs)
        }
    }

    /**
     * Adds [docs] and recomputes corpus statistics. Re-indexing a position already present replaces its
     * document but double-counts its postings, so index each position once.
     */
    fun index(docs: Collection<PositionDocument>) {
        docs.forEach { add(it) }
        val lengths = DoubleArray(documents.size) { documents[it].terms.values.sum() }
        avgDocLen = if (documents.isNotEmpty()) lengths.sum() / documents.size else 0.0
        normalizations = DoubleArray(lengths.size) { K1 * (1.0 - B + B * lengths[it] / avgDocLen) }
    }

    private fun add(doc: PositionDocument) {
        val existing = ordinals[doc.positionId]
        val ordinal = existing ?: documents.size
        if (existing == null) {
            ordinals[doc.positionId] = ordinal
            documents.add(doc)
        } else {
            // Scores always come from the newest document, so older entries take its weights.
            documents[ordinal].terms.filterValues { it > 0.0 }.keys.forEach { term ->
                postings[termIds.getValue(term)].replace(ordinal, doc.terms[term]?.takeIf { it > 0.0 } ?: 0.0)
            }
            documents[ordinal] = doc
        }
        doc.terms.forEach { (term, frequency) ->
            if (frequency > 0.0) postingsFor(term).add(ordinal, frequency)
        }
    }

    private fun postingsFor(term: String): TermPostings {
        val id = termIds.getOrPut(term) { postings.size }
        if (id == postings.size) postings.add(TermPostings())
        return postings[id]
    }

    /**
     * Returns the top [maxCandidates] positions whose side to move matches [activeTurn] and that share at
     * least one positive-weight token with [queryTerms], best score first (ties by canonical FEN, then id).
     *
     * [activeTurn] accepts `w`/`b` or `white`/`black` (case-insensitive); any other value yields an empty
     * list. Updates [lastTraversalMetrics].
     *
     * @throws IllegalArgumentException when [maxCandidates] is not positive.
     */
    fun retrieveCandidates(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = 100,
    ): List<ScoredCandidate> = retrieveCandidatesWithMetrics(queryTerms, activeTurn, maxCandidates).first

    /**
     * Same as [retrieveCandidates], also returning the [TraversalMetrics] of this call.
     */
    fun retrieveCandidatesWithMetrics(
        queryTerms: Set<String>,
        activeTurn: String,
        maxCandidates: Int = 100,
    ): Pair<List<ScoredCandidate>, TraversalMetrics> {
        require(maxCandidates > 0) { "maxCandidates must be positive, but was: $maxCandidates" }

        val startNs = System.nanoTime()
        val validTurn = normalizeActiveTurn(activeTurn)

        if (queryTerms.isEmpty() || documents.isEmpty() || validTurn == null) {
            val emptyMetrics = buildMetrics(startNs, postingsVisited = 0L, candidateCount = 0)
            lastTraversalMetrics = emptyMetrics
            return Pair(emptyList(), emptyMetrics)
        }

        // Summed in sorted term order, so a score does not depend on the query set's iteration order.
        val queryPostings = queryTerms.sorted().mapNotNull { term -> termIds[term]?.let { postings[it] } }
        val scores = accumulateScores(queryPostings, validTurn)
        val (result, candidateCount) = bestCandidates(scores, maxCandidates)

        val metrics = buildMetrics(startNs, queryPostings.sumOf { it.size.toLong() }, candidateCount)
        lastTraversalMetrics = metrics
        return Pair(result, metrics)
    }

    /**
     * The score a position with exactly the tokens [queryTokens] (token to count) gets for that same query: what a
     * retrieved score is measured against, since the raw scores of two queries cannot be compared.
     */
    fun selfScore(queryTokens: Map<String, Double>): Double {
        if (avgDocLen == 0.0) return 0.0
        val normalization = K1 * (1.0 - B + B * queryTokens.values.sum() / avgDocLen)
        return queryTokens.filterValues { it > 0.0 }.toSortedMap().entries.sumOf { (term, tf) ->
            idf(termIds[term]?.let { postings[it].size } ?: 0) * (tf * (K1 + 1.0)) / (tf + normalization)
        }
    }

    private fun idf(documentFrequency: Int): Double = ln(1.0 + (documents.size - documentFrequency + 0.5) / (documentFrequency + 0.5))

    private fun normalizeActiveTurn(activeTurn: String): String? =
        when (activeTurn.trim().lowercase()) {
            "w", "white" -> "w"
            "b", "black" -> "b"
            else -> null
        }

    private fun accumulateScores(
        queryPostings: List<TermPostings>,
        sideToMove: String,
    ): ScoreScratch {
        val scores = scratchFor(documents.size)
        scores.begin()
        if (avgDocLen == 0.0) return scores

        queryPostings.forEachIndexed { termIndex, list ->
            val idf = idf(list.size)
            for (i in 0 until list.size) {
                val ordinal = list.ordinals[i]
                val tf = list.frequencies[i]
                // A re-indexed position is posted twice but scored once.
                if (tf <= 0.0 || scores.lastTerm[ordinal] == termIndex + 1) continue
                if (documents[ordinal].sideToMove != sideToMove) continue
                scores.add(ordinal, termIndex + 1, idf * (tf * (K1 + 1.0)) / (tf + normalizations[ordinal]))
            }
        }
        return scores
    }

    private fun scratchFor(capacity: Int): ScoreScratch {
        val existing = scratch.get()
        if (existing != null && existing.scores.size >= capacity) return existing
        return ScoreScratch(capacity).also { scratch.set(it) }
    }

    /** The best [maxCandidates] positive scores in ranking order, and how many positive scores there were. */
    private fun bestCandidates(
        scores: ScoreScratch,
        maxCandidates: Int,
    ): Pair<List<ScoredCandidate>, Int> {
        // The head of this queue is the worst candidate kept so far.
        val kept = PriorityQueue(minOf(maxCandidates, scores.touchedCount) + 1, CANDIDATE_COMPARATOR.reversed())
        var positive = 0
        for (i in 0 until scores.touchedCount) {
            val ordinal = scores.touched[i]
            val score = scores.scores[ordinal]
            if (score > 0.0) {
                positive++
                kept.offer(ordinal, score, maxCandidates)
            }
        }
        return kept.sortedWith(CANDIDATE_COMPARATOR) to positive
    }

    private fun PriorityQueue<ScoredCandidate>.offer(
        ordinal: Int,
        score: Double,
        maxCandidates: Int,
    ) {
        // A score below the worst kept one cannot enter, so no candidate is built for it.
        if (size >= maxCandidates && score < peek().score) return
        val doc = documents[ordinal]
        add(ScoredCandidate(doc.positionId, doc.canonicalFen, score))
        if (size > maxCandidates) poll()
    }

    private fun buildMetrics(
        startNs: Long,
        postingsVisited: Long,
        candidateCount: Int,
    ): TraversalMetrics =
        TraversalMetrics(
            postingsVisited = postingsVisited,
            candidateCount = candidateCount,
            traversalLatencyMs = (System.nanoTime() - startNs) / 1_000_000.0,
        )

    /**
     * Rough heap size of the index in bytes, from fixed per-document and per-posting estimates rather than
     * measurement; used for cache diagnostics.
     */
    fun estimatedHeapFootprintBytes(): Long {
        val docCount = documents.size.toLong()
        val totalPostings = postings.sumOf { it.size.toLong() }
        return docCount * 630L + totalPostings * 32L + 1024L
    }

    /**
     * BM25 parameters (standard `k1 = 1.2`, `b = 0.75`) and the deterministic ranking order: score descending, then
     * canonical FEN, then position id.
     */
    companion object {
        private const val K1 = 1.2
        private const val B = 0.75

        private val CANDIDATE_COMPARATOR =
            Comparator<ScoredCandidate> { a, b ->
                val scoreCmp = b.score.compareTo(a.score)
                if (scoreCmp != 0) return@Comparator scoreCmp
                val fenCmp = a.canonicalFen.compareTo(b.canonicalFen)
                if (fenCmp != 0) return@Comparator fenCmp
                a.positionId.compareTo(b.positionId)
            }
    }
}
