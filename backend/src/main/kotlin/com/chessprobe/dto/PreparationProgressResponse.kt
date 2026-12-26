package com.chessprobe.dto

/**
 * Body of `GET /api/similarity/preparation`: how far the account's stored dynamic continuations have got.
 *
 * [state] is `NOT_STARTED`, `RUNNING`, `READY` or `PARTLY_FAILED`. [preparedPositions] counts only positions with a
 * completed continuation; pending and failed ones are not prepared. [totalPositions] is the account's distinct
 * positions, so an account with no positions is `READY` at 0 of 0. [state] covers the engine lines only.
 * [checkedPositions] counts positions whose every move played by the account has been judged, at search [depth].
 */
data class PreparationProgressResponse(
    val state: String,
    val preparedPositions: Int,
    val totalPositions: Int,
    val checkedPositions: Int,
    val depth: Int,
)
