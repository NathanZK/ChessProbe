'use client';

import React, { useState } from 'react';
import { CARD_BUTTON } from './BoardCard';
import { BOARD_BATCH, ShowMoreGrid } from './ShowMoreGrid';
import type { RecurringWeaknessResponse } from '@/services/api';

const GRID = 'grid grid-cols-1 items-start gap-5 md:grid-cols-2 xl:grid-cols-3';

type RenderCard = (cluster: RecurringWeaknessResponse) => React.ReactNode;

function ClusterGrid({ clusters, renderCard }: { clusters: RecurringWeaknessResponse[]; renderCard: RenderCard }) {
  const [limit, setLimit] = useState(BOARD_BATCH);
  return (
    <ShowMoreGrid className={GRID} total={clusters.length} shown={Math.min(limit, clusters.length)} onMore={() => setLimit(limit + BOARD_BATCH)}>
      {clusters.slice(0, limit).map(renderCard)}
    </ShowMoreGrid>
  );
}

/** Groups not confirmed as weaknesses, collapsed unless nothing else is on the page when they first show. */
function OtherPatterns({ clusters, initiallyOpen, renderCard }: {
  clusters: RecurringWeaknessResponse[];
  initiallyOpen: boolean;
  renderCard: RenderCard;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <section aria-labelledby="other-patterns-title" className="space-y-3">
      <h3 id="other-patterns-title" className="text-section font-bold text-on-surface">Other patterns</h3>
      <p className="text-caption text-on-surface-variant">Groups of similar positions without enough evidence to call them a weakness.</p>
      <button type="button" className={CARD_BUTTON} aria-expanded={open} onClick={() => setOpen(!open)}>
        {`${open ? 'Hide' : 'Show'} ${clusters.length} ${clusters.length === 1 ? 'pattern' : 'patterns'}`}
      </button>
      {open && <ClusterGrid clusters={clusters} renderCard={renderCard} />}
    </section>
  );
}

/** Confirmed weaknesses first, then the rest, each group in the server's order. */
export function ClusterList({ clusters, renderCard }: { clusters: RecurringWeaknessResponse[]; renderCard: RenderCard }) {
  const confirmed = clusters.filter((cluster) => cluster.classification === 'RECURRING_WEAKNESS');
  const others = clusters.filter((cluster) => cluster.classification !== 'RECURRING_WEAKNESS');
  return (
    <div data-testid="weakness-cluster-container" className="space-y-6">
      {confirmed.length > 0 ? (
        <div className="space-y-3">
          <ClusterGrid clusters={confirmed} renderCard={renderCard} />
        </div>
      ) : (
        <p className="text-body text-on-surface-variant">No confirmed weakness yet.</p>
      )}
      {others.length > 0 && <OtherPatterns clusters={others} initiallyOpen={confirmed.length === 0} renderCard={renderCard} />}
    </div>
  );
}
