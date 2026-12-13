package com.chessprobe.service

/** What a bounded forcing search printed: its last principal variation and score, and whether it reached its node limit. */
internal data class SearchOutput(
    val pvMoves: List<String>,
    val score: EvalScore?,
    val nodeLimitReached: Boolean,
)

/** Folds one `info` line of a search into [current]: the newest score and PV win, and the node limit is remembered. */
internal fun parseSearchInfo(
    line: String,
    maxNodes: Long,
    current: SearchOutput,
): SearchOutput {
    val score = StockfishService.parseEngineScore(line, invert = true) ?: current.score
    val nodeLimitReached = current.nodeLimitReached || isNodeLimitLine(line, maxNodes)
    val extractedPv = extractPvMoves(line)
    val pvMoves = if (extractedPv.isNotEmpty()) extractedPv else current.pvMoves
    return SearchOutput(pvMoves, score, nodeLimitReached)
}

private fun isNodeLimitLine(
    line: String,
    maxNodes: Long,
): Boolean {
    if (!line.contains(" nodes ")) return false
    val tokens = line.split("\\s+".toRegex())
    val idx = tokens.indexOf("nodes")
    if (idx == -1 || idx + 1 >= tokens.size) return false
    val nodes = tokens[idx + 1].toLongOrNull() ?: return false
    return nodes >= maxNodes
}

private fun extractPvMoves(line: String): List<String> {
    if (!line.contains(" pv ")) return emptyList()
    val tokens = line.split("\\s+".toRegex())
    val idx = tokens.indexOf("pv")
    if (idx == -1 || idx + 1 >= tokens.size) return emptyList()
    return tokens.subList(idx + 1, tokens.size).filter { it.isNotBlank() }
}
