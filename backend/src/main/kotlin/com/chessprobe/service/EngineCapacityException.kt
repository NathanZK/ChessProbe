package com.chessprobe.service

/**
 * No Stockfish process slot became free in time (`chess.stockfish.max-processes`). It is not an engine failure: no
 * engine ran and nothing was evaluated, so callers must not store or show an empty result. It surfaces as 503.
 */
class EngineCapacityException(
    message: String,
) : RuntimeException(message)

/** A launch was refused on purpose: the service is shutting down, or `chess.stockfish.require-mock` forbids the path. */
class EngineLaunchRefusedException(
    message: String,
) : IllegalStateException(message)

/** True when [this] is a launch that did not happen (busy or refused): not an engine answer. */
internal fun Throwable.launchRefused(): Boolean = this is EngineCapacityException || this is EngineLaunchRefusedException

/** True when no engine result exists: a refused launch, or the caller was interrupted (shutdown): not a failed search. */
internal fun Throwable.engineNeverRan(): Boolean = launchRefused() || this is InterruptedException
