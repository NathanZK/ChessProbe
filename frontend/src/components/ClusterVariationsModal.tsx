'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { BoardCard, CARD_BUTTON } from './BoardCard';
import { ClusterVariation } from './ClusterVariation';
import { ShowMoreGrid } from './ShowMoreGrid';
import { StatusBanner } from './StatusBanner';
import type { RecurringWeaknessResponse } from '@/services/api';
import { errorMessageOf } from '@/utils/errorMessage';
import { plural } from '@/utils/plural';
import { clusterTypeName, weaknessName, weaknessSentence } from '@/utils/puzzleQueue';
import { fetchClusterPositionPages } from '@/utils/weaknessPuzzle';

export interface ClusterVariationsModalProps {
  cluster: RecurringWeaknessResponse;
  /** Its number among the confirmed weaknesses of its type. */
  rank?: number;
  accountId?: string;
  /** Set for a guest, who may not read a cluster's positions: the dialog asks them to sign in instead. */
  signInHref?: string;
  onClose: () => void;
  onPractice: (positionId: string) => void;
  /** That an analysis moved or renumbered weaknesses, which can be this one. */
  moved?: string | null;
  /** Why the last "Practice position" did not open practice. */
  practiceError?: string | null;
  onFindSimilar?: (fen: string) => void;
  /** A position was analysed, which can change what the library says. */
  onAnalysed?: () => void;
  /** A rebuild replaced this cluster. */
  onSuperseded: () => void;
}

/** Focus starts in the dialog, Tab stays in it, Escape closes it, and focus goes back where it was. */
function useDialogFocus(dialogRef: React.RefObject<HTMLDivElement | null>, closeRef: React.RefObject<() => void>) {
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      [...(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href]') ?? [])];
    focusable()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return closeRef.current();
      if (event.key !== 'Tab') return;
      const items = focusable();
      const edge = event.shiftKey ? items[0] : items[items.length - 1];
      if (document.activeElement === edge || !dialogRef.current?.contains(document.activeElement)) {
        (event.shiftKey ? items[items.length - 1] : items[0])?.focus();
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [dialogRef, closeRef]);
}

type Loaded = Awaited<ReturnType<typeof fetchClusterPositionPages>> & { pages: number };

/**
 * The positions read so far, a page at a time. Every read starts from the first page, because the order changes while
 * moves are still being checked, and only the newest read is shown, so an older answer cannot undo it.
 */
function useVariationPages(clusterId: string, accountId: string | undefined, enabled: boolean, onSuperseded: () => void) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingMore, setLoadingMore] = useState(false);
  const pagesRef = useRef(1);
  const readRef = useRef(0);
  const supersededRef = useRef(onSuperseded);
  useEffect(() => {
    supersededRef.current = onSuperseded;
  });

  /** Reads the pages asked for so far. Null when a rebuild has replaced the cluster. */
  const read = useCallback(async (): Promise<Loaded | null> => {
    const mine = ++readRef.current;
    const pages = pagesRef.current;
    try {
      const next = { ...await fetchClusterPositionPages(clusterId, { accountId }, 0, pages), pages };
      if (mine === readRef.current) setLoaded(next);
      return next;
    } catch (err: unknown) {
      if (mine !== readRef.current) return null;
      if (errorMessageOf(err) !== 'CLUSTER_SUPERSEDED') throw err;
      supersededRef.current();
      return null;
    }
  }, [clusterId, accountId]);

  const load = useCallback(async () => {
    setError(null);
    try {
      await read();
    } catch (err: unknown) {
      setError(errorMessageOf(err) ?? 'Unknown error');
    }
  }, [read]);

  useEffect(() => {
    if (!enabled) return;
    let isDiscarded = false;
    // Deferred, so an effect React discards at once (dev double mount) sends no request.
    queueMicrotask(() => {
      if (!isDiscarded) void load();
    });
    return () => {
      isDiscarded = true;
      // An answer for a dialog that has since closed must not touch the one open now.
      readRef.current += 1;
    };
  }, [enabled, load]);

  const more = async () => {
    if (!loaded || isLoadingMore) return;
    pagesRef.current = loaded.pages + 1;
    setLoadingMore(true);
    await load();
    setLoadingMore(false);
  };

  return { loaded, error, isLoadingMore, more, reread: read, retry: () => void load() };
}

/** What the last analysis or press changed. */
function DialogNotices({ withdrawn, withdrawnRef, moved, practiceError }: {
  withdrawn: boolean;
  withdrawnRef: React.RefObject<HTMLParagraphElement | null>;
  moved?: string | null;
  practiceError?: string | null;
}) {
  return (
    <>
      {withdrawn && (
        <p ref={withdrawnRef} tabIndex={-1} role="status" className="text-caption text-on-surface">
          Deeper analysis did not confirm that mistake, so it no longer counts.
        </p>
      )}
      {moved && <p role="status" className="text-caption text-on-surface">{moved}</p>}
      {practiceError && <StatusBanner variant="error" message={practiceError} />}
    </>
  );
}

export function ClusterVariationsModal({ cluster, rank, accountId, signInHref, onClose, onPractice, moved, practiceError, onFindSimilar, onAnalysed, onSuperseded }: ClusterVariationsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  const { loaded, error, isLoadingMore, more, reread: rereadPages, retry } = useVariationPages(cluster.clusterId, accountId, !signInHref, onSuperseded);

  useDialogFocus(dialogRef, closeRef);

  const confirmed = cluster.classification === 'RECURRING_WEAKNESS';
  const hidden = [
    cluster.playedWellPositionCount > 0 && `${cluster.playedWellPositionCount} played well`,
    cluster.unevaluatedPositionCount > 0 && `${cluster.unevaluatedPositionCount} ${cluster.pendingPositionCount > 0 ? 'not checked' : 'the engine could not score'}`,
  ].filter(Boolean);
  const [withdrawn, setWithdrawn] = useState<string | null>(null);
  const withdrawnRef = useRef<HTMLParagraphElement>(null);
  // The button that was pressed goes with its variation, so focus moves to what replaced it.
  useEffect(() => {
    if (withdrawn) withdrawnRef.current?.focus();
  }, [withdrawn]);
  const reread = async (positionId: string) => {
    const next = await rereadPages();
    if (!next) return;
    setWithdrawn(next.withdrawn.includes(positionId) ? positionId : null);
    onAnalysed?.();
  };

  const failure = <StatusBanner variant="error" message={`Failed to load variations: ${error}`} action={{ label: 'Retry', onClick: retry }} />;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/75 p-5 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="variations-title" className="my-auto w-full max-w-4xl space-y-4 rounded-xl border border-outline-variant bg-surface-container-lowest p-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <h2 id="variations-title" className="text-section font-bold text-on-surface">
            {`${rank ? weaknessName(cluster.clusterType, rank) : `${clusterTypeName(cluster.clusterType)} ${confirmed ? 'weakness' : 'pattern'}`}: ${plural(cluster.mistakePositionCount, 'mistake position')}`}
            {weaknessSentence(cluster.description) && (
              <span className="block text-caption font-normal text-on-surface-variant">{weaknessSentence(cluster.description)}</span>
            )}
          </h2>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="cursor-pointer rounded-lg p-1.5 text-outline hover:text-on-surface">
            <X className="h-5 w-5" />
          </button>
        </div>
        {hidden.length > 0 && <p className="text-caption text-on-surface-variant">{`Hidden: ${hidden.join(', ')}.`}</p>}
        <DialogNotices withdrawn={withdrawn !== null} withdrawnRef={withdrawnRef} moved={moved} practiceError={practiceError} />
        {signInHref ? (
          <div className="space-y-3 py-10 text-center">
            <p className="text-body text-on-surface-variant">Sign in to see variations.</p>
            <a href={signInHref} className={`inline-block ${CARD_BUTTON}`}>Sign in</a>
          </div>
        ) : !loaded ? (
          error ? failure : <StatusBanner variant="loading" message="Loading variations..." />
        ) : (
          <>
            <ShowMoreGrid
              className="grid grid-cols-3 items-start gap-4"
              total={loaded.total}
              shown={loaded.positions.length}
              busy={isLoadingMore}
              onMore={() => void more()}
            >
              <div className="col-start-2 row-start-1">
                <BoardCard
                  fen={cluster.representativeFen}
                  orientation={cluster.representativeFen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE'}
                  band={cluster.criticality}
                  badge={clusterTypeName(cluster.clusterType)}
                  boardLabel="Representative position"
                />
              </div>
              {loaded.positions.map((position) => (
                <ClusterVariation
                  key={position.positionId}
                  position={position}
                  accountId={confirmed ? accountId : undefined}
                  onPractice={confirmed ? () => onPractice(position.positionId) : undefined}
                  onAnalysed={() => reread(position.positionId)}
                  onFindSimilar={onFindSimilar && (() => onFindSimilar(position.fen))}
                />
              ))}
              {loaded.total === 0 && <p className="col-span-3 text-center text-body text-on-surface-variant">No mistakes found in this group.</p>}
            </ShowMoreGrid>
            {error && failure}
          </>
        )}
      </div>
    </div>
  );
}
