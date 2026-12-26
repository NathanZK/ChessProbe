import React from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { isUnsettled } from '@/hooks/useSimilarityPreparation';
import type { ClusterFreshnessResponse, ClusterType, ClusterTypeFreshness, SimilarityPreparation } from '@/services/api';
import { plural } from '@/utils/plural';
import { clusterTypeName } from '@/utils/puzzleQueue';

/** How the clusters' preparation differs from the one the positions get now; null when it does not. */
function outdated(types: ClusterFreshnessResponse['types'], depth: number): string | null {
  const built = (Object.entries(types) as [ClusterType, ClusterTypeFreshness][]).filter(([, type]) => type.built);
  if (built.every(([, type]) => type.current)) return null;
  const depths = built.flatMap(([name, type]) => (type.preparationDepth === null ? [] : [{ name: clusterTypeName(name), depth: type.preparationDepth }]));
  if (depths.every((type) => type.depth === depth)) return 'The engine settings have changed since these clusters were built.';
  if (new Set(depths.map((type) => type.depth)).size === 1) return `These clusters were built at depth ${depths[0].depth}.`;
  const [first, second] = depths;
  return `${first.name} clusters were built at depth ${first.depth} and ${second.name} clusters at depth ${second.depth}.`;
}

/** Why the listed clusters are behind (new games, another preparation), with the one button that rebuilds them. */
export function ClusterStaleness({
  types,
  preparation,
  built,
  newGames,
  hideButton,
  disabled,
  describedBy,
  onRebuild,
}: {
  types: ClusterFreshnessResponse['types'];
  preparation: SimilarityPreparation | null;
  built: boolean;
  newGames: number;
  /** Another rebuild button is showing. */
  hideButton: boolean;
  disabled: boolean;
  /** The id of the text saying why the button is disabled. */
  describedBy?: string;
  onRebuild: () => void;
}) {
  const preparing = isUnsettled(preparation);
  const changed = preparation && outdated(types, preparation.depth);
  const games = built && newGames > 0;
  if (!games && !changed) return null;
  // Clusters built before the depth was recorded also recorded only the analysed games, so the rest are not all new.
  const uncounted = Object.values(types).some((type) => type.built && type.preparationDepth === null);
  // Offered during preparation too: the build then waits for it.
  const offer = games || built;
  return (
    <div className="flex flex-wrap items-center gap-3 text-caption text-on-surface">
      {games && <span>{uncounted ? 'These clusters do not include all your games.' : `${plural(newGames, 'new game')} since these clusters were built.`}</span>}
      {changed && (
        <span>{`${changed} Your positions are ${preparing ? 'being' : 'now'} prepared at depth ${preparation.depth}.`}</span>
      )}
      {offer && !hideButton && (
        <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={disabled} aria-describedby={describedBy} onClick={onRebuild}>
          Rebuild clusters
        </button>
      )}
    </div>
  );
}
