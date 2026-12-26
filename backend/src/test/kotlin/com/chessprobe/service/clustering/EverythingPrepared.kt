package com.chessprobe.service.clustering

import org.mockito.kotlin.any
import org.mockito.kotlin.mock
import java.util.UUID

/** A corpus in which every position asked about is prepared. */
fun everythingPrepared(): PreparedCorpus =
    mock {
        on { configHash }.thenReturn("test-hash")
        on { preparedOf(any(), any()) }.thenAnswer { it.getArgument<Collection<UUID>>(0).toSet() }
    }
