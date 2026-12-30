'use client';

import React from 'react';
import { calculateWhitePercent } from '../utils/formatters';
import { formatEvaluation } from '../utils/gameAnalysisFilters';

interface EvalBarProps {
  evalCp?: number;
  /** Nobody has scored this position. Never shown as "?", which reads as the mark of a bad move (F220). */
  isUnknown?: boolean;
}

export const EvalBar: React.FC<EvalBarProps> = ({ evalCp = 0, isUnknown = false }) => {
  const whitePercent = calculateWhitePercent(isUnknown ? 0 : evalCp);

  // 10000 is a mate that is on the board, not one still to come.
  const mated = Math.abs(evalCp) >= 10000;
  const displayEval = mated ? (evalCp > 0 ? '1-0' : '0-1') : evalCp === 0 ? '+0.00' : formatEvaluation(evalCp);

  return (
    <div data-testid="eval-bar" className="flex flex-col items-center h-[500px] lg:h-[560px] xl:h-[600px] w-12 bg-slate-950 rounded-xl overflow-hidden border border-slate-800 shadow-inner relative select-none">
      {/* Top Black Portion */}
      <div
        className="w-full bg-slate-900 transition-all duration-500 ease-out"
        style={{ height: `${100 - whitePercent}%` }}
      />

      {/* Bottom White Portion (Chess.com White/Light Slate) */}
      <div
        className="w-full bg-slate-100 transition-all duration-500 ease-out shadow-inner"
        style={{ height: `${whitePercent}%` }}
      />

      {/* Evaluation Text Pill Overlay */}
      <div className="absolute inset-x-0 bottom-2 flex justify-center pointer-events-none">
        <span data-mono title={isUnknown ? 'Not evaluated yet' : undefined} className={`text-caption font-bold px-0.5 py-0.5 rounded-md border shadow-md ${
          isUnknown
            ? 'bg-slate-800/90 text-slate-400 border-slate-600'
            : 'bg-slate-900/90 text-slate-100 border-slate-700'
        }`}>
          {isUnknown ? 'N/A' : displayEval}
        </span>
      </div>
    </div>
  );
};
