import React from 'react';
import { RefreshCw } from 'lucide-react';
import type { ClusterType, RecurringDiscoveryJobResponse } from '@/services/api';
import { clusterTypeName } from '@/utils/puzzleQueue';

/** What the disabled build buttons point to while a build runs. */
export const BUILD_PROGRESS_ID = 'build-progress';

const TYPES: ClusterType[] = ['STRUCTURAL', 'DYNAMIC'];

function stateOf(job: RecurringDiscoveryJobResponse, type: ClusterType): string {
  if (job.failedClusterTypes.includes(type)) return 'Failed: previous clusters kept';
  if (job.finishedClusterTypes.includes(type)) return 'Ready';
  return job.currentClusterType === type ? 'Building' : 'Waiting';
}

/** A running build, one line per cluster type. */
export function BuildProgress({ job, isCancelling, onCancel }: {
  job: RecurringDiscoveryJobResponse;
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
        {TYPES.map((type) => (
          <p key={type}>{`${clusterTypeName(type)}: ${stateOf(job, type)}`}</p>
        ))}
      </div>
    </div>
  );
}
