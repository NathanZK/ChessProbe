'use client';

import React from 'react';
import { BAND_FILL, BoardCard, CARD_BUTTON, CARD_PRIMARY_BUTTON } from './BoardCard';
import { Meter, StatTile } from './Panel';
import { Clock3, Target, Trophy } from 'lucide-react';
import type { RecurringWeaknessResponse } from '@/services/api';
import { formatDecimal } from '@/utils/formatters';
import { decisionSeverityLabel, evaluationLossLabel } from '@/utils/severityNames';
import { clusterTypeName, weaknessName } from '@/utils/puzzleQueue';
import { plural } from '@/utils/plural';
import { describeWeakness } from '@/utils/weaknessTraits';

/** Best to worst, with the fill of the one band ramp (see BAND_BORDER). */
const SHARES = (['NO_CONCERN', 'INACCURACY', 'MISTAKE', 'BLUNDER'] as const).map((band) => [band, BAND_FILL[band] ?? ''] as const);

/** One bar of the four shares over the checked positions, named in the line under it. */
function Shares({ cluster }: { cluster: RecurringWeaknessResponse }) {
  const percentages = cluster.evalLossPercentages;
  return (
    <>
      {percentages && (
        <StatTile icon={Target}>
          <div data-testid="loss-share-bar" aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-surface-container">
            {SHARES.map(([band, fill]) => (
              <div key={band} className={fill} style={{ width: `${percentages[band] ?? 0}%` }} />
            ))}
          </div>
          <p className="flex flex-wrap gap-1.5 pt-1 text-on-surface">
            {SHARES.map(([band, fill], index) => (
              <React.Fragment key={band}>
                {index > 0 && <span className="sr-only">{' · '}</span>}
                <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-surface-container px-1.5 py-0.5">
                  <span aria-hidden="true" className={`inline-block h-2 w-2 rounded-full ${fill}`} />
                  {`${evaluationLossLabel(band)} ${Math.round(percentages[band] ?? 0)}%`}
                </span>
              </React.Fragment>
            ))}
          </p>
        </StatTile>
      )}
    </>
  );
}

/** With fewer puzzles than this, "Practice" first analyses those of this many costliest mistakes that lack an answer. */
export const STARTER_PUZZLES = 5;

export interface WeaknessClusterCardProps {
  cluster: RecurringWeaknessResponse;
  /** Its number among the confirmed weaknesses of its type, as Practice and Progress name it. */
  rank?: number;
  /** Built from an earlier preparation, so its positions are no longer being checked. */
  outdated: boolean;
  /** "Practice" can analyse the first mistakes itself; a guest's cannot. */
  canAnalyse: boolean;
  isStartingPractice: boolean;
  onSeeVariations: () => void;
  onPractice: () => void;
}

const checkedCount = (cluster: RecurringWeaknessResponse) => cluster.mistakePositionCount + cluster.playedWellPositionCount;

/** How much of the group the engine has looked at: all of it, some still waiting, or some it could not score. */
function Checked({ cluster, outdated }: Pick<WeaknessClusterCardProps, 'cluster' | 'outdated'>) {
  const { memberPositionCount: total, pendingPositionCount: pending, unevaluatedPositionCount: unscored } = cluster;
  if (pending > 0) {
    return (
      <p>
        {outdated
          ? `${plural(pending, 'position')} not checked. Rebuild clusters to check them.`
          : `Still checking: ${plural(pending, 'position')} left`}
      </p>
    );
  }
  if (unscored > 0) return <p>{`${checkedCount(cluster)} of ${total} positions checked; the engine could not score the moves in ${unscored}.`}</p>;
  return <p>{total === 1 ? 'Its position is checked.' : `All ${total} positions checked.`}</p>;
}

/** Why a group is not (yet) called a weakness: no percentage, band or practice. */
function Unconfirmed({ cluster, outdated }: Pick<WeaknessClusterCardProps, 'cluster' | 'outdated'>) {
  const mistakes = plural(cluster.mistakePositionCount, 'mistake position');
  if (cluster.classification === 'EVALUATION_INCOMPLETE') {
    return (
      <>
        <Checked cluster={cluster} outdated={outdated} />
        <p>{`${mistakes} so far`}</p>
      </>
    );
  }
  return (
    <>
      <Checked cluster={cluster} outdated={outdated} />
      <p>{`Not enough evidence: ${mistakes} in ${plural(cluster.mistakeGamesCount, 'game')}. A weakness needs 10 in 2 or more games.`}</p>
    </>
  );
}

/** What a confirmed weakness says about itself. */
function Evidence({ cluster, outdated }: Pick<WeaknessClusterCardProps, 'cluster' | 'outdated'>) {
  const { results } = cluster;
  return (
    <>
      {cluster.traits && <p className="text-body text-on-surface">{describeWeakness(cluster.traits)}</p>}
      <p className="text-on-surface">
        {`Mistakes in ${Math.round(cluster.mistakePositionPercentage ?? 0)}% of the ${plural(checkedCount(cluster), 'position')} checked, from ${plural(cluster.mistakeGamesCount, 'game')}`}
      </p>
      <Checked cluster={cluster} outdated={outdated} />
      <Shares cluster={cluster} />
      {cluster.timeControlDecisionStats && cluster.timeControlDecisionStats.length > 0 && (
        <StatTile icon={Clock3}>
          {cluster.timeControlDecisionStats.map((stat) => (
            <p key={stat.timeControl}>
              {`${stat.timeControl.charAt(0)}${stat.timeControl.slice(1).toLowerCase()}: ${Math.round(stat.averageDecisionTimeMs / 1000)} s, ${decisionSeverityLabel(stat.decisionSeverity)}`}
            </p>
          ))}
        </StatTile>
      )}
      {results && results.scoreRate !== null ? (
        <StatTile
          icon={Trophy}
          meter={
            <Meter
              segments={[
                { value: results.wins, fill: 'bg-primary' },
                { value: results.draws, fill: 'bg-outline' },
                { value: results.losses, fill: 'bg-error' },
              ]}
            />
          }
        >
          <p className="text-on-surface">{`Wins ${results.wins} · Draws ${results.draws} · Losses ${results.losses}`}</p>
          <p>{`${formatDecimal(results.scoreRate, 1)}% score rate`}</p>
        </StatTile>
      ) : (
        <p>No score available from actual games</p>
      )}
    </>
  );
}

export function WeaknessClusterCard({ cluster, rank, outdated, canAnalyse, isStartingPractice, onSeeVariations, onPractice }: WeaknessClusterCardProps) {
  const confirmed = cluster.classification === 'RECURRING_WEAKNESS';
  let practice: React.ReactNode = null;
  if (confirmed) {
    const unanswered = cluster.playablePositionCount === 0;
    practice = unanswered && !canAnalyse ? (
      <span className="text-on-surface-variant">Nothing to practise yet. See variations to analyse a position.</span>
    ) : (
      <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={isStartingPractice} onClick={onPractice}>
        {canAnalyse && isStartingPractice && cluster.playablePositionCount < STARTER_PUZZLES ? 'Analysing your mistakes...' : 'Practice'}
      </button>
    );
  }
  return (
    <div data-testid="weakness-cluster-card" data-cluster-id={cluster.clusterId}>
      <BoardCard
        fen={cluster.representativeFen}
        orientation={cluster.representativeFen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE'}
        band={confirmed ? cluster.criticality : null}
        badge={rank ? weaknessName(cluster.clusterType, rank) : clusterTypeName(cluster.clusterType)}
        headline={
          confirmed
            ? plural(cluster.mistakePositionCount, 'mistake position')
            : plural(cluster.memberPositionCount, 'similar position')
        }
        boardLabel="Representative position"
        onBoardClick={onSeeVariations}
        actions={
          <>
            {practice}
            <button type="button" className={CARD_BUTTON} onClick={onSeeVariations}>See variations</button>
          </>
        }
      >
        {confirmed ? <Evidence cluster={cluster} outdated={outdated} /> : <Unconfirmed cluster={cluster} outdated={outdated} />}
      </BoardCard>
    </div>
  );
}
