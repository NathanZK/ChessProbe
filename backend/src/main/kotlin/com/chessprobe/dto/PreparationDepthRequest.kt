package com.chessprobe.dto

/** Body of `PUT /api/accounts/{accountId}/preparation-depth`. */
data class PreparationDepthRequest(
    /** The wanted preparation depth in plies: 10, 12, 14, 16, 18 or 20. */
    val depth: Int,
)
