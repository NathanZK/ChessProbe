package com.chessprobe.service.clustering

import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import org.springframework.stereotype.Component
import java.util.UUID

/** Which positions are prepared under a configuration, and the configuration of each preparation depth. */
@Component
class PreparedCorpus(
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val coordinator: DynamicContinuationCoordinator,
) {
    /** The configuration hash of the default depth, which clusters built before the hash was recorded used. */
    val defaultConfigHash: String get() = coordinator.defaultConfigHash

    /** The configuration preparation runs under at [depth]. */
    fun config(depth: Int): PreparationConfig = coordinator.config(depth)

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
