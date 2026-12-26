package com.chessprobe.service.weakness

import com.chessprobe.service.similarity.PreparationProgress
import com.chessprobe.service.similarity.SimilarityPreparationService
import org.mockito.kotlin.any
import org.mockito.kotlin.mock

/** A preparation service that reports every account as ready to build. */
fun settledPreparation(): SimilarityPreparationService {
    val settled = mock<PreparationProgress> { on { isSettled }.thenReturn(true) }
    return mock { on { progress(any()) }.thenReturn(settled) }
}
