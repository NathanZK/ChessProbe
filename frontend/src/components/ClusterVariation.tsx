'use client';

import React, { useState } from 'react';
import { BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import { formatLastPlayed } from './ExactPositionCard';
import { OccurrenceList } from './OccurrenceList';
import { analyzePosition, type ClusterMemberPosition, type PositionOccurrence } from '@/services/api';
import { errorMessageOf } from '@/utils/errorMessage';
import { plural } from '@/utils/plural';

const NOT_CONFIRMED = 'The analysis for practice did not confirm a mistake here, so there is nothing to practise.';

/** Newest first, undated last. */
const newestFirst = (rows: PositionOccurrence[]) => {
  const time = (row: PositionOccurrence) => (row.playedAt ? Date.parse(row.playedAt) : -Infinity);
  return [...rows].sort((a, b) => (time(a) === time(b) ? 0 : time(b) > time(a) ? 1 : -1));
};

/** Practice, or first the deeper analysis it needs. One button element throughout, so focus stays on it. */
function PracticeAction({ position, accountId, onPractice, onAnalysed }: {
  position: ClusterMemberPosition;
  accountId?: string;
  onPractice: () => void;
  onAnalysed: () => Promise<void>;
}) {
  const [status, setStatus] = useState<'idle' | 'busy' | 'analysed'>('idle');
  const [error, setError] = useState<string | null>(null);
  const { practisable } = position;
  if (!practisable && status === 'analysed') return <p role="status" className="text-on-surface-variant">{NOT_CONFIRMED}</p>;
  if (!practisable && !accountId) return null;

  const analyse = async () => {
    if (status === 'busy' || !accountId) return;
    setStatus('busy');
    setError(null);
    try {
      await analyzePosition(position.positionId, accountId);
      await onAnalysed();
      setStatus('analysed');
    } catch (err: unknown) {
      setError(errorMessageOf(err) ?? 'Failed to analyse the position.');
      setStatus('idle');
    }
  };
  let label = status === 'busy' ? 'Analysing...' : 'Analyse to practise';
  if (practisable) label = 'Practice position';

  return (
    <>
      <button
        type="button"
        className={`${CARD_PRIMARY_BUTTON} aria-disabled:opacity-50`}
        aria-disabled={status === 'busy' && !practisable}
        onClick={practisable ? onPractice : () => void analyse()}
      >
        {label}
      </button>
      {error && <p role="alert" className="w-full text-error">{error}</p>}
    </>
  );
}

export function ClusterVariation({ position, accountId, onPractice, onAnalysed, onFindSimilar }: {
  position: ClusterMemberPosition;
  accountId?: string;
  /** Absent for a group not confirmed as a weakness, which offers no practice. */
  onPractice?: () => void;
  onAnalysed: () => Promise<void>;
  onFindSimilar?: () => void;
}) {
  const rows = newestFirst(position.occurrences ?? []);
  const count = position.occurrenceCount ?? rows.length;
  const lastPlayed = formatLastPlayed(position.lastPlayedAt ?? rows[0]?.playedAt);
  const others = position.representedPositionCount - 1;
  return (
    <BoardCard
      variationId={position.positionId}
      fen={position.fen}
      orientation={position.playerColor}
      band={position.headlineBand}
      badge={plural(count, 'time')}
      actions={
        <>
          {onPractice && <PracticeAction position={position} accountId={accountId} onPractice={onPractice} onAnalysed={onAnalysed} />}
          {onFindSimilar && (
            <button type="button" className={CARD_BUTTON} onClick={onFindSimilar}>Find similar positions</button>
          )}
        </>
      }
    >
      {lastPlayed && <p>{lastPlayed}</p>}
      <p>{`${plural(position.mistakeOccurrenceCount, 'mistake')} in ${plural(position.evaluatedOccurrenceCount, 'checked game')}`}</p>
      {others > 0 && <p>{`Also stands for ${plural(others, 'near-identical position')} from the same games.`}</p>}
      <OccurrenceList count={count} load={() => Promise.resolve(rows)} />
    </BoardCard>
  );
}
