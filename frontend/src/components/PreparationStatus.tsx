import React from 'react';
import { isUnsettled, PREPARATION_PARTLY_FAILED } from '@/hooks/useSimilarityPreparation';
import type { SimilarityPreparation } from '@/services/api';

/** How far the positions are prepared and the played moves checked; nothing once both are done. */
export function PreparationStatus({ preparation, timeLeft, id }: {
  preparation: SimilarityPreparation | null;
  timeLeft: string | null;
  /** Names the progress line, so a button waiting on it can point there. */
  id?: string;
}) {
  if (!preparation) return null;
  const { state, preparedPositions, totalPositions, checkedPositions } = preparation;
  let progress: string | null = null;
  if (isUnsettled(preparation)) progress = `Preparing your positions: ${preparedPositions} of ${totalPositions}. You can build once this is done.${timeLeft ? ` ${timeLeft}` : ''}`;
  else if (checkedPositions < preparedPositions) progress = `Checking the moves you played: ${checkedPositions} of ${preparedPositions} positions.`;
  return (
    <>
      {progress && <p id={id} role="status" className="text-caption text-on-surface-variant">{progress}</p>}
      {state === 'PARTLY_FAILED' && <p role="status" className="text-caption text-on-surface-variant">{PREPARATION_PARTLY_FAILED}</p>}
    </>
  );
}
