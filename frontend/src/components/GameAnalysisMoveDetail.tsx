'use client';

import React from 'react';
import { Layers, Search, Swords } from 'lucide-react';
import { lossText, moveNumberText, thinkTimeText } from './GameAnalysisPliesList';
import type { AnalyzedPly } from '../services/api';
import { toWhitePerspective } from '../utils/chessMove';
import { formatEvaluation } from '../utils/gameAnalysisFilters';

export interface GameAnalysisMoveDetailProps {
  ply: AnalyzedPly;
  /** The threshold the list is filtered by: at or above it the move is called a mistake to practise. */
  evalLossThreshold: number;
  onPractice?: () => void;
  /** The reader has asked for this move's best move. */
  bestShown: boolean;
  onToggleBest: () => void;
  onFindSimilar?: () => void;
  /** The way to the move's "Similar" tab; `label` says what has been found. */
  viewSimilar?: { label: string; onClick: () => void };
}

/** The best move; `hideable` keeps it back above a button that asks you to find it. */
function BestMove({ ply, hideable, shown, onToggle }: { ply: AnalyzedPly; hideable: boolean; shown: boolean; onToggle: () => void }) {
  // Stored for the side to move; written as the bar beside it shows it.
  const bestEval = ply.bestEvalCp === null || ply.bestEvalCp === undefined ? null : toWhitePerspective(ply.bestEvalCp, ply.playerColor);
  return (
    <div className="flex flex-wrap items-baseline gap-x-3">
      {(shown || !hideable) && (
        <p className="font-semibold text-on-surface">
          {`Best move: ${ply.bestMove}${bestEval === null ? '' : ` (${formatEvaluation(bestEval)})`}`}
        </p>
      )}
      {hideable && (
        <button type="button" onClick={onToggle} className="font-semibold text-primary underline cursor-pointer">
          {shown ? 'Hide best move' : 'Show best move'}
        </button>
      )}
    </div>
  );
}

export const GameAnalysisMoveDetail: React.FC<GameAnalysisMoveDetailProps> = ({ ply, evalLossThreshold, onPractice, bestShown, onToggleBest, onFindSimilar, viewSimilar }) => {
  const time = thinkTimeText(ply.decisionTimeMs);
  const isMistake = ply.evalLoss !== null && ply.evalLoss !== undefined && ply.evalLoss >= evalLossThreshold;
  return (
    <div data-testid="move-detail" className="space-y-2 rounded-lg border border-outline-variant bg-surface-container-high p-3 text-caption">
      <h3 className="text-body font-bold text-on-surface">
        {moveNumberText(ply)} <span className="text-primary">{ply.movePlayed}</span>
      </h3>
      <p className="text-on-surface-variant">{[lossText(ply), time].filter(Boolean).join(' · ')}</p>
      {ply.bestMove && <BestMove ply={ply} hideable={Boolean(onPractice) && ply.bestMove !== ply.movePlayed} shown={bestShown} onToggle={onToggleBest} />}
      <div className="flex flex-wrap gap-2 pt-1">
        {onPractice && (
          <button type="button" onClick={onPractice} className="flex items-center gap-2 rounded bg-primary px-3 py-1.5 font-bold text-on-primary-container hover:bg-primary/90 cursor-pointer">
            <Swords className="w-4 h-4" />
            <span>{isMistake ? 'Practice this mistake' : 'Practice this position'}</span>
          </button>
        )}
        {viewSimilar && (
          <button type="button" onClick={viewSimilar.onClick} className="flex items-center gap-2 rounded border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface cursor-pointer">
            <Layers className="w-4 h-4" />
            <span>{viewSimilar.label}</span>
          </button>
        )}
        {onFindSimilar && (
          <button type="button" onClick={onFindSimilar} className="flex items-center gap-2 rounded border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface cursor-pointer">
            <Search className="w-4 h-4" />
            <span>Find similar positions</span>
          </button>
        )}
      </div>
    </div>
  );
};
