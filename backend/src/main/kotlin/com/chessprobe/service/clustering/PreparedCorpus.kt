package com.chessprobe.service.clustering

import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import org.springframework.stereotype.Component
import java.util.UUID

/** Which positions are prepared under the current engine configuration, and which configuration that is. */
@Component
class PreparedCorpus(
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val coordinator: DynamicContinuationCoordinator,
) {
    /** The configuration hash preparation currently runs under. */
    val configHash: String get() = coordinator.defaultConfigHash

    /** Search depth of preparation. */
    val depth: Int get() = DynamicContinuationCoordinator.PREPARATION_DEPTH

    /** Those of [positionIds] with a COMPLETED line under [configHash]. */
    fun preparedOf(
        positionIds: Collection<UUID>,
        configHash: String,
    ): Set<UUID> =
        positionIds
            .chunked(ID_CHUNK)
            .flatMap { artifactRepository.findByPositionIdInAndConfigHash(it, configHash) }
            .filter { it.status == PositionContinuationStatus.COMPLETED }
            .mapTo(mutableSetOf()) { it.positionId }

    private companion object {
        const val ID_CHUNK = 10_000
    }
}
