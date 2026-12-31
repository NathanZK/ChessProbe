package com.chessprobe.dto

import com.chessprobe.service.explanation.ChessIdeaKind

/**
 * What a mistake allowed or missed.
 *
 * @property reply the opponent's strongest answer and the moves after it, in SAN; empty when none is sure.
 * @property idea the one idea behind the mistake; null when the evidence carries none, which is the usual case.
 */
data class MistakeExplanationResponse(
    val reply: List<String> = emptyList(),
    val idea: MistakeIdea? = null,
)

/**
 * A `ChessIdea` as the page needs it: [move] in SAN, pieces by name and [square] such as "e5".
 *
 * [revealsBestMove] ideas give the answer away, so they wait until the puzzle is solved.
 */
data class MistakeIdea(
    val kind: ChessIdeaKind,
    val move: String,
    val piece: String?,
    val square: String?,
    val forPawn: Boolean,
    val targets: List<String>,
    val mateIn: Int?,
    val revealsBestMove: Boolean,
)
