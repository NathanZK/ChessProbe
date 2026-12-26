import React from 'react';
import { RefreshCw } from 'lucide-react';
import { isUnsettled } from '@/hooks/useSimilarityPreparation';
import type { ClusterType, RecurringDiscoveryJobResponse, SimilarityPreparation } from '@/services/api';
import { clusterTypeName } from '@/utils/puzzleQueue';

/** What the disabled build buttons point to while a build runs. */
export const BUILD_PROGRESS_ID = 'build-progress';

const TYPES: ClusterType[] = ['STRUCTURAL', 'DYNAMIC'];

function stateOf(job: RecurringDiscoveryJobResponse, type: ClusterType): string {
  if (job.failedClusterTypes.includes(type)) return 'Failed: previous clusters kept';
  if (job.finishedClusterTypes.includes(type)) return 'Ready';
  return job.currentClusterType === type ? 'Building' : 'Waiting';
}

/** The line of a job that waits for the account's positions before it builds. */
function waitingFor(preparation: SimilarityPreparation | null, timeLeft: string | null): string {
  const counts = isUnsettled(preparation) ? `: ${preparation?.preparedPositions} of ${preparation?.totalPositions}` : '';
  return `Waiting for your positions${counts}. The build starts by itself when they are ready.${timeLeft ? ` ${timeLeft}` : ''}`;
}

/** A running build, one line per cluster type; one line in all while it waits for preparation. */
export function BuildProgress({ job, preparation, timeLeft, isCancelling, onCancel }: {
  job: RecurringDiscoveryJobResponse;
  preparation: SimilarityPreparation | null;
  timeLeft: string | null;
  isCancelling: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="p-4 bg-surface-container-high border border-primary/40 rounded-xl space-y-2 shadow-md">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <RefreshCw aria-hidden="true" className="w-4 h-4 text-primary animate-spin" />
          <span className="text-caption font-bold text-on-surface">Discovering Recurring Weaknesses...</span>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={isCancelling}
          className="px-2.5 py-1 text-caption text-error hover:bg-error-container/20 border border-error-container rounded-lg transition cursor-pointer"
        >
          {isCancelling ? 'Cancelling...' : 'Cancel Discovery'}
        </button>
      </div>
      <div id={BUILD_PROGRESS_ID} role="status" className="text-caption text-on-surface-variant">
        {job.stage === 'PREPARING' ? (
          <p>{waitingFor(preparation, timeLeft)}</p>
        ) : (
          TYPES.map((type) => <p key={type}>{`${clusterTypeName(type)}: ${stateOf(job, type)}`}</p>)
        )}
      </div>
    </div>
  );
}
