import React from 'react';
import { isUnsettled, PREPARATION_PARTLY_FAILED } from '@/hooks/useSimilarityPreparation';
import type { SimilarityPreparation } from '@/services/api';

/** How far the positions are prepared and the played moves checked; nothing once both are done. */
export function PreparationStatus({ preparation, timeLeft, next }: {
  preparation: SimilarityPreparation | null;
  timeLeft: string | null;
  /** What the player can do while positions are being prepared. */
  next?: string | false | null;
}) {
  if (!preparation) return null;
  const { state, preparedPositions, totalPositions, checkedPositions } = preparation;
  let progress: string | null = null;
  if (isUnsettled(preparation)) progress = `Preparing your positions: ${preparedPositions} of ${totalPositions}.${timeLeft ? ` ${timeLeft}` : ''}${next ? ` ${next}` : ''}`;
  else if (checkedPositions < preparedPositions) progress = `Checking the moves you played: ${checkedPositions} of ${preparedPositions} positions.`;
  return (
    <>
      {progress && <p role="status" className="text-caption text-on-surface-variant">{progress}</p>}
      {state === 'PARTLY_FAILED' && <p role="status" className="text-caption text-on-surface-variant">{PREPARATION_PARTLY_FAILED}</p>}
    </>
  );
}
