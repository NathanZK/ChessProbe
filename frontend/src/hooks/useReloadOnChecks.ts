import { useEffect, useRef } from 'react';
import type { SimilarityPreparation } from '@/services/api';

export const RELOAD_WHILE_CHECKING_MS = 30_000;

/** Re-reads the list when checking the played moves finishes and, while something `waiting` shows, as it advances. */
export function useReloadOnChecks(preparation: SimilarityPreparation | null, waiting: boolean, reload: () => void) {
  const seenRef = useRef<{ done: boolean; checked: number; at: number } | null>(null);
  useEffect(() => {
    if (!preparation) return;
    const { state, checkedPositions: checked, preparedPositions } = preparation;
    const done = (state === 'READY' || state === 'PARTLY_FAILED') && checked >= preparedPositions;
    const seen = seenRef.current;
    const finished = !!seen && done && !seen.done;
    const advanced = !!seen && waiting && checked > seen.checked && Date.now() - seen.at >= RELOAD_WHILE_CHECKING_MS;
    if (!seen || finished || advanced) seenRef.current = { done, checked, at: Date.now() };
    else seen.done = done;
    if (finished || advanced) reload();
  }, [preparation, waiting, reload]);
}
