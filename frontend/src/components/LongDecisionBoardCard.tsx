'use client';

import React, { useState } from 'react';
import { BoardCard, CARD_BUTTON, CARD_LEAD, CARD_LINK, CARD_PRIMARY_BUTTON } from './BoardCard';
import type { LongDecisionOccurrence } from '@/services/api';
import { formatPlayedDate } from '@/utils/formatters';
import { decisionSeverityLabel } from '@/utils/severityNames';
import { CalendarDays, Clock3, UserRound } from 'lucide-react';
import { PILL, PILL_TONE } from './Panel';
import { buildExactPlyChessComUrl, isValidChessComUrl } from '@/utils/urlUtils';

/** The severity pill's colour; any other severity keeps the neutral pill, so every card has the same shape. */
const SEVERITY_TONE: Record<string, keyof typeof PILL_TONE> = { CRITICAL: 'bad', SIGNIFICANT: 'warn' };

export const SPEED_NAMES = { BULLET: 'Bullet', BLITZ: 'Blitz', RAPID: 'Rapid', CLASSICAL: 'Classical' } as const;

export interface LongDecisionBoardCardProps {
  occurrence: LongDecisionOccurrence;
  onExplorePosition?: (occurrence: LongDecisionOccurrence) => boolean | void;
  onFindSimilar?: (fen: string, excludeGameId?: string) => void;
}

export function LongDecisionBoardCard({ occurrence, onExplorePosition, onFindSimilar }: LongDecisionBoardCardProps) {
  const [practiceFailed, setPracticeFailed] = useState(false);
  const gameUrl = isValidChessComUrl(occurrence.chessComUrl)
    ? occurrence.chessComUrl.trim()
    : buildExactPlyChessComUrl(occurrence.platformGameId, occurrence.plyNumber, occurrence.timeControl);

  return (
    <BoardCard
      fen={occurrence.fen}
      orientation={occurrence.playerColor}
      badge={SPEED_NAMES[occurrence.timeControl]}
      headline={
        <>
          <Clock3 aria-hidden="true" className="h-3 w-3" />
          {decisionSeverityLabel(occurrence.severity)}
        </>
      }
      headlineClass={`${PILL} ${PILL_TONE[SEVERITY_TONE[String(occurrence.severity).toUpperCase()] ?? 'neutral']}`}
      actions={
        <>
          {onExplorePosition && (
            <button type="button" className={CARD_PRIMARY_BUTTON} onClick={() => setPracticeFailed(onExplorePosition(occurrence) === false)}>
              Practice this decision
            </button>
          )}
          {onFindSimilar && (
            <button type="button" className={CARD_BUTTON} onClick={() => onFindSimilar(occurrence.fen, occurrence.gameId)}>Find similar positions</button>
          )}
          {gameUrl && (
            <a href={gameUrl} target="_blank" rel="noopener noreferrer" className={CARD_LINK}>View game</a>
          )}
        </>
      }
    >
      <p data-mono className={`${CARD_LEAD} flex items-center gap-2`}>
        <Clock3 aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
        {`${(occurrence.decisionTimeMs / 1000).toFixed(1)} s`}
      </p>
      <p className="flex items-center gap-1.5 text-body">
        <UserRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
        {`Opponent: ${occurrence.opponentUsername || 'Unavailable'}`}
      </p>
      <p data-mono className="flex items-center gap-1.5">
        <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
        {formatPlayedDate(occurrence.playedAt)}
      </p>
      {practiceFailed && (
        <p role="alert" className="text-error">Could not start practice for this decision. Your current state was not changed.</p>
      )}
    </BoardCard>
  );
}
