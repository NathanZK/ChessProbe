'use client';

import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { BoardCard, CARD_BUTTON } from './BoardCard';
import { ClusterVariation } from './ClusterVariation';
import { StatusBanner } from './StatusBanner';
import type { ClusterMemberPosition, RecurringWeaknessResponse } from '@/services/api';
import { errorMessageOf } from '@/utils/errorMessage';
import { plural } from '@/utils/plural';
import { clusterTypeName } from '@/utils/puzzleQueue';
import { fetchAllClusterPositions } from '@/utils/weaknessPuzzle';

export interface ClusterVariationsModalProps {
  cluster: RecurringWeaknessResponse;
  accountId?: string;
  /** Set for a guest, who may not read a cluster's positions: the dialog asks them to sign in instead. */
  signInHref?: string;
  onClose: () => void;
  onPractice: (positionId: string) => void;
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

export function ClusterVariationsModal({ cluster, accountId, signInHref, onClose, onPractice, practiceError, onFindSimilar, onAnalysed, onSuperseded }: ClusterVariationsModalProps) {
  const [positions, setPositions] = useState<ClusterMemberPosition[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const supersededRef = useRef(onSuperseded);
  const closeRef = useRef(onClose);
  useEffect(() => {
    supersededRef.current = onSuperseded;
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (signInHref) return;
    // An answer for a dialog that has since closed must not touch the one open now.
    let isStale = false;
    const load = async () => {
      try {
        const loaded = await fetchAllClusterPositions(cluster.clusterId, { accountId });
        if (!isStale) setPositions(loaded);
      } catch (err: unknown) {
        if (isStale) return;
        const message = errorMessageOf(err) ?? 'Unknown error';
        if (message === 'CLUSTER_SUPERSEDED') supersededRef.current();
        else setError(message);
      }
    };
    // Deferred, so an effect React discards at once (dev double mount) sends no request.
    queueMicrotask(() => {
      if (!isStale) void load();
    });
    return () => {
      isStale = true;
    };
  }, [cluster.clusterId, accountId, signInHref, attempt]);

  useDialogFocus(dialogRef, closeRef);

  const confirmed = cluster.classification === 'RECURRING_WEAKNESS';
  const hidden = [
    cluster.playedWellPositionCount > 0 && `${cluster.playedWellPositionCount} played well`,
    cluster.unevaluatedPositionCount > 0 && `${cluster.unevaluatedPositionCount} not checked`,
  ].filter(Boolean);
  const reread = async () => {
    try {
      setPositions(await fetchAllClusterPositions(cluster.clusterId, { accountId }));
    } catch (err: unknown) {
      if (errorMessageOf(err) !== 'CLUSTER_SUPERSEDED') throw err;
      supersededRef.current();
      return;
    }
    onAnalysed?.();
  };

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
            {`${clusterTypeName(cluster.clusterType)} ${confirmed ? 'weakness' : 'pattern'}: ${plural(cluster.mistakePositionCount, 'mistake position')}`}
          </h2>
          <button type="button" aria-label="Close dialog" onClick={onClose} className="cursor-pointer rounded-lg p-1.5 text-outline hover:text-on-surface">
            <X className="h-5 w-5" />
          </button>
        </div>
        {hidden.length > 0 && <p className="text-caption text-on-surface-variant">{`Hidden: ${hidden.join(', ')}.`}</p>}
        {practiceError && <StatusBanner variant="error" message={practiceError} />}
        {signInHref ? (
          <div className="space-y-3 py-10 text-center">
            <p className="text-body text-on-surface-variant">Sign in to see variations.</p>
            <a href={signInHref} className={`inline-block ${CARD_BUTTON}`}>Sign in</a>
          </div>
        ) : error ? (
          <StatusBanner
            variant="error"
            message={`Failed to load variations: ${error}`}
            action={{
              label: 'Retry',
              onClick: () => {
                setError(null);
                setAttempt((n) => n + 1);
              },
            }}
          />
        ) : !positions ? (
          <StatusBanner variant="loading" message="Loading variations..." />
        ) : (
          <div className="grid grid-cols-3 items-start gap-4">
            <div className="col-start-2 row-start-1">
              <BoardCard
                fen={cluster.representativeFen}
                orientation={cluster.representativeFen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE'}
                band={cluster.criticality}
                badge={clusterTypeName(cluster.clusterType)}
                boardLabel="Representative position"
              />
            </div>
            {positions.map((position) => (
              <ClusterVariation
                key={position.positionId}
                position={position}
                accountId={confirmed ? accountId : undefined}
                onPractice={confirmed ? () => onPractice(position.positionId) : undefined}
                onAnalysed={reread}
                onFindSimilar={onFindSimilar && (() => onFindSimilar(position.fen))}
              />
            ))}
            {positions.length === 0 && <p className="col-span-3 text-center text-body text-on-surface-variant">No mistakes found in this group.</p>}
          </div>
        )}
      </div>
    </div>
  );
}
