import React, { useEffect, useState } from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { isDemo } from '@/demo/demoMode';
import { fetchPracticeSince, type PracticeSince } from '@/services/api';
import { plural } from '@/utils/plural';

/**
 * What was practised since local midnight, above the progress rows, which speak only of games played later. Nothing
 * while it is read, when the read fails, or when there is nothing practised today or before.
 */
export function TodayPractice({ accountId, hasProgress, onGoToPractice }: {
  accountId: string;
  hasProgress: boolean;
  onGoToPractice: () => void;
}) {
  const [today, setToday] = useState<PracticeSince | null>(null);

  useEffect(() => {
    // The demo records no such answer: today is the visitor's, not the recording's.
    if (isDemo) return;
    let current = true;
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    fetchPracticeSince(accountId, midnight)
      .then((read) => {
        if (current) setToday(read);
      })
      .catch((error: unknown) => console.error("Failed to read today's practice:", error));
    return () => {
      current = false;
    };
  }, [accountId]);

  if (!today || (today.practised === 0 && !hasProgress)) return null;
  if (today.practised === 0) {
    return (
      <p className="flex flex-wrap items-center gap-3 text-body text-on-surface">
        <span>You haven&apos;t practised today.</span>
        <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onGoToPractice}>Go to Practice Puzzles</button>
      </p>
    );
  }
  return (
    <p className="text-body text-on-surface">
      {`Today you practised ${plural(today.practised, 'position')}: ${today.solvedFirstTime} solved first time, ${today.missed} missed.${hasProgress ? ' Games you play from now on will show whether it helped.' : ''}`}
    </p>
  );
}
