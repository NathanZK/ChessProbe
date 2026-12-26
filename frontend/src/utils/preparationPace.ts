import type { SimilarityPreparation } from '@/services/api';

/** What this page has seen of one preparation: from its first read of this depth and total to its latest. */
export interface PaceWindow {
  depth: number;
  total: number;
  startCount: number;
  startMs: number;
  count: number;
  ms: number;
}

const MIN_MS = 30_000;
const MIN_POSITIONS = 5;

/** The window with one more read, restarted when the depth or total changes or the count goes back. */
export function observePace(window: PaceWindow | null, read: SimilarityPreparation, now: number): PaceWindow {
  const { depth, totalPositions: total, preparedPositions: count } = read;
  return window && window.depth === depth && window.total === total && count >= window.count
    ? { ...window, count, ms: now }
    : { depth, total, startCount: count, startMs: now, count, ms: now };
}

/** The time left at the observed pace, in words; null until enough has been seen. */
export function timeLeft(window: PaceWindow | null): string | null {
  if (!window) return null;
  const prepared = window.count - window.startCount;
  const elapsed = window.ms - window.startMs;
  const remaining = window.total - window.count;
  if (elapsed < MIN_MS || prepared < MIN_POSITIONS || remaining <= 0) return null;
  const minutes = (remaining * elapsed) / prepared / 60_000;
  if (minutes < 1) return 'Less than a minute left at the current pace.';
  const whole = Math.round(minutes);
  if (whole > 90) return `About ${Math.round(minutes / 60)} hours left at the current pace.`;
  return `About ${whole} ${whole === 1 ? 'minute' : 'minutes'} left at the current pace.`;
}
