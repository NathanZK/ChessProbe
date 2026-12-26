import React from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';

/** How one weakness's practice went, counted by each puzzle's first answer. */
export interface DrillResult {
  /** The weakness practised. */
  clusterId?: string;
  solved: number;
  missed: number;
  total: number;
}

/** Shown in the Library after "Done": the result, when the misses return, and the next weakness to practise. */
export function PracticeResult({ name, result, saved, next, isStarting, onNext }: {
  name: string;
  result: DrillResult;
  /** The answers are kept, so they decide the order next time; a guest's are not. */
  saved: boolean;
  /** The next weakness's name; absent after the last. */
  next?: string;
  isStarting: boolean;
  onNext: () => void;
}) {
  const { solved, missed, total } = result;
  const unanswered = total - solved - missed;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-surface-container-low p-4 text-body text-on-surface">
      <p>
        <span className="font-bold">{`${name}: ${solved} of ${total} solved at the first try.`}</span>
        {unanswered > 0 && ` ${unanswered} not answered.`}
        {saved && missed > 0 && ' What you missed moves up the next time you practise this weakness.'}
      </p>
      {next && (
        <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={isStarting} onClick={onNext}>
          {isStarting ? 'Opening...' : `Practise ${next}`}
        </button>
      )}
    </div>
  );
}
