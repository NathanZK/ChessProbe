package com.chessprobe.domain

/** What the evidence says about a position cluster. */
enum class CommunityPatternClassification {
    /** At least 10 mistake positions, with mistakes in at least 2 distinct games; checks may still be pending. */
    RECURRING_WEAKNESS,

    /** Not yet a weakness, and some played move has no final verdict. */
    EVALUATION_INCOMPLETE,

    /** Not a weakness, and every played move has a final verdict. */
    INSUFFICIENT_EVIDENCE,
}
