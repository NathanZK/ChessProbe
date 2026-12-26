import { useCallback, useEffect, useState } from 'react';
import { fetchSimilarityPreparation, SimilarityPreparation } from '../services/api';
import { observePace, timeLeft, type PaceWindow } from '../utils/preparationPace';

/** What every page says when some positions could not be prepared (PO-DEC-15, PO-DEC-33). */
export const PREPARATION_PARTLY_FAILED = "Some positions couldn't be prepared for similar-position search.";

const POLL_MS = 3000;
const RETRY_MS = 10000;

/** Whether engine lines are still being prepared, so clusters cannot be built yet. */
export const isUnsettled = (preparation: SimilarityPreparation | null) =>
  preparation?.state === 'RUNNING' || preparation?.state === 'NOT_STARTED';

interface Selector {
  accountId?: string;
  username?: string;
}

/**
 * How far an account's positions are prepared for similar-position search, re-read while the preparation runs.
 * Pass an `accountId` when signed in, a `username` as a guest, and neither to stay idle. `null` until read.
 */
export function useSimilarityPreparation(selector: Selector): SimilarityPreparation | null {
  return useRestartableSimilarityPreparation(selector).preparation;
}

/**
 * [useSimilarityPreparation] with the time left at the pace seen here, and a `restart` for an answer that changed
 * the preparation: it is shown at once and reading starts again.
 */
export function useRestartableSimilarityPreparation({ accountId, username }: Selector) {
  const [read, setRead] = useState<{ key: string; preparation: SimilarityPreparation; pace: PaceWindow } | null>(null);
  const [run, setRun] = useState(0);
  const key = accountId ?? username ?? '';

  const show = useCallback(
    (preparation: SimilarityPreparation) => {
      const now = Date.now();
      setRead((last) => ({ key, preparation, pace: observePace(last?.key === key ? last.pace : null, preparation, now) }));
    },
    [key]
  );

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const preparation = await fetchSimilarityPreparation(accountId ? { accountId } : { username: key });
        if (cancelled) return;
        show(preparation);
        // Lines first, then the played moves are checked: both have to finish.
        if (isUnsettled(preparation) || preparation.checkedPositions < preparation.preparedPositions) {
          timer = setTimeout(poll, POLL_MS);
        }
      } catch (error: unknown) {
        // The line is optional: stay quiet and try again.
        console.error('Error reading similarity preparation:', error);
        if (!cancelled) timer = setTimeout(poll, RETRY_MS);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accountId, key, show, run]);

  const restart = (preparation: SimilarityPreparation) => {
    show(preparation);
    setRun((current) => current + 1);
  };

  // A read for another account is never shown.
  const current = read && read.key === key ? read : null;
  return { preparation: current?.preparation ?? null, timeLeft: current ? timeLeft(current.pace) : null, restart };
}
