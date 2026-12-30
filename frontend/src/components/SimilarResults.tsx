'use client';

import React from 'react';
import { PREPARATION_PARTLY_FAILED } from '@/hooks/useSimilarityPreparation';
import { BoardCard, CARD_BUTTON, CARD_LEAD, CARD_LINK, CARD_PRIMARY_BUTTON } from './BoardCard';
import { CalendarDays, Hourglass, Info, SearchX, TriangleAlert, UserRound, type LucideIcon } from 'lucide-react';
import { BoardCardGrid } from './BoardCardGrid';
import { DEMO_MESSAGE, isDemo } from '@/demo/demoMode';
import { OccurrenceList } from './OccurrenceList';
import {
  fetchPositionOccurrences,
  type SimilarPositionResult,
  type SimilarPositionsResponse,
  type SimilarityPreparation,
} from '@/services/api';
import { formatPlayedDate } from '@/utils/formatters';

// In the demo a search fails only when it was not recorded (#890), and a retry cannot change that.
const FAILURE_MESSAGE = isDemo ? DEMO_MESSAGE : "We couldn't search your games. Try again.";
const retryable = (retry: () => void) => (isDemo ? undefined : retry);

export const placementToEnPassant = (fen: string) => fen.trim().split(/\s+/).slice(0, 4).join(' ');
const times = (count: number) => `${count} ${count === 1 ? 'time' : 'times'}`;

/** One match, worded the same wherever similar positions are shown (no raw score). */
export function SimilarResultCard({ result, samePosition, selector, onPractice }: {
  result: SimilarPositionResult;
  samePosition: boolean;
  selector: string;
  onPractice: (result: SimilarPositionResult) => void;
}) {
  const first = result.occurrences[0];
  const color = first?.playerColor === 'BLACK' ? 'BLACK' : 'WHITE';
  // The result lists only the times that qualified for this search; the count is of every time it was reached.
  const count = result.timesReached ?? result.occurrences.length;
  return (
    <BoardCard
      fen={result.fen}
      orientation={color}
      badge={`${samePosition ? `Same position, ${times(count)}` : 'Similar position'}${result.mistake ? ', with your mistake' : ''}`}
      actions={
        <>
          <button type="button" className={CARD_PRIMARY_BUTTON} onClick={() => onPractice(result)}>Practice</button>
          {first?.chessComUrl && (
            <a className={CARD_LINK} href={first.chessComUrl} target="_blank" rel="noopener noreferrer">View game</a>
          )}
        </>
      }
    >
      {first && (
        <p className="space-y-1">
          <span className="flex items-baseline gap-1.5 text-body">
            You played <span data-mono className={CARD_LEAD}>{first.playedMove}</span>
          </span>
          <span className="sr-only">{' · '}</span>
          <span data-mono className="flex items-center gap-1.5">
            <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
            {formatPlayedDate(first.playedAt)}
          </span>
          {first.opponentUsername && (
            <>
              <span className="sr-only">{' · '}</span>
              <span className="flex items-center gap-1.5 text-body">
                <UserRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
                {`vs ${first.opponentUsername}`}
              </span>
            </>
          )}
        </p>
      )}
      {count > 1 && <OccurrenceList count={count} load={() => fetchPositionOccurrences(result.positionId, selector, color)} />}
    </BoardCard>
  );
}

const NOTICE = 'flex flex-wrap items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-low p-4 text-body text-on-surface';

function Notice({ message, icon: Icon, children }: { message: string; icon: LucideIcon; children?: React.ReactNode }) {
  return (
    <div role="status" className={NOTICE}>
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
      <span>{message}</span>
      {children}
    </div>
  );
}

type PreparationCounts = Pick<SimilarityPreparation, 'state' | 'preparedPositions' | 'totalPositions'>;

function PreparationNotice({ preparation }: { preparation: PreparationCounts | null }) {
  if (preparation?.state === 'RUNNING') {
    return <Notice icon={Hourglass} message={`Dynamic search is still getting your games ready: ${preparation.preparedPositions} of ${preparation.totalPositions} positions.`} />;
  }
  return preparation?.state === 'PARTLY_FAILED' ? <Notice icon={TriangleAlert} message={PREPARATION_PARTLY_FAILED} /> : null;
}

/** The two ways the engine can fall short, told apart by whether any matches came back (F127). */
function EngineNotice({ ordered, onRetry, onSearchByStructure }: { ordered: string | null; onRetry: () => void; onSearchByStructure: () => void }) {
  return (
    <Notice icon={TriangleAlert} message={ordered ? `${ordered} The deeper comparison isn't available right now.` : "We couldn't analyse this position right now."}>
      <button type="button" className={CARD_BUTTON} onClick={onRetry}>Try again</button>
      {!ordered && <button type="button" className={CARD_BUTTON} onClick={onSearchByStructure}>Search by structure instead</button>}
    </Notice>
  );
}

/**
 * Whether the answer on screen is partial (read while the games were still being prepared, and not yet searched again),
 * and the progress to say so with: the one read live, else what the answer itself carries.
 */
function preparationOf(response: SimilarPositionsResponse | null, read: SimilarityPreparation | null) {
  const state = response?.preparationState;
  const partial = state === 'RUNNING';
  const carried: PreparationCounts | null =
    state === 'RUNNING' || state === 'PARTLY_FAILED'
      ? { state, preparedPositions: response?.preparedPositions ?? 0, totalPositions: response?.totalPositions ?? 0 }
      : null;
  const progress: PreparationCounts | null = partial && read?.state !== 'RUNNING' ? carried : (read ?? carried);
  return { progress, preparing: partial || read?.state === 'RUNNING' };
}

const number = (value: number) => value.toLocaleString('en-US');

/** What a Dynamic search looked through. */
function searchedText({ corpusSize, mistakePositionsInCorpus: mistakes }: SimilarPositionsResponse) {
  if (!corpusSize || mistakes == null) return null;
  const positions = `${number(corpusSize)} of your positions ${corpusSize === 1 ? 'has' : 'have'} a similar line`;
  return `${positions}; ${number(mistakes)} ${mistakes === 1 ? 'holds' : 'hold'} a mistake.`;
}

/** What "a similar line" means, so that the count can be judged (F227). */
const SIMILAR_LINE =
  'A line is similar when it is at least half as close as an identical line would be, going by which pieces move, what they take and what they attack. Rare features count more than common ones.';

/** What a Dynamic search's order rests on: the analysis every position has, or a deeper one of the closest (F224). */
function orderedText({ dynamicSimilarityApplied, results }: SimilarPositionsResponse) {
  if (!dynamicSimilarityApplied || results.length === 0) return null;
  const depths = results.map((result) => result.achievedDepth);
  const [least, most] = [Math.min(...depths), Math.max(...depths)];
  const base = `Every position here has been analysed to depth ${least}, and they are ordered by how alike those lines are.`;
  return least === most ? base : `${base} The closest were compared again at depth ${most}.`;
}

/** Said while some played moves are unjudged, so that a position without a mark is not taken for a clean one. */
function uncheckedText({ preparedPositions, checkedPositions }: SimilarPositionsResponse) {
  if (checkedPositions == null || preparedPositions == null || checkedPositions >= preparedPositions) return null;
  return `The moves you played are still being checked (${number(checkedPositions)} of ${number(preparedPositions)} positions), so some mistakes are not marked yet.`;
}

/** Why an answer is empty, when neither the engine nor the preparation explains it. */
function emptyReason({ preparationState, corpusSize }: SimilarPositionsResponse) {
  if (preparationState === 'NOT_STARTED') return 'Your games are not ready for Dynamic search yet.';
  if (corpusSize === 0) return `None of your positions has a similar line. ${SIMILAR_LINE}`;
  // Positions were counted but none listed: only leaving out the source game does that.
  if (corpusSize) return 'The only similar positions are in the game you are searching from.';
  return 'No similar positions found for this position.';
}

/** The lines above the results: what orders them, what was looked through, and which come first. */
function ResultNotes({ response, ordered }: { response: SimilarPositionsResponse; ordered: string | null }) {
  const { results } = response;
  const lines = [
    ordered,
    searchedText(response),
    searchedText(response) && SIMILAR_LINE,
    results.some((result) => result.mistake) && 'Similar positions where you made a mistake come first.',
    results.length > 0 && uncheckedText(response),
  ];
  return lines.map((line) => line && <p key={line} className="text-caption text-on-surface-variant">{line}</p>);
}

/**
 * What a search says about itself, worded the same wherever it is shown: why Dynamic could not do its part, what it
 * looked through, and why it found nothing.
 */
export function SearchExplanation({ response, preparation, onRetry, onSearchByStructure }: {
  response: SimilarPositionsResponse | null;
  /** The preparation read live, where the page reads it. */
  preparation: SimilarityPreparation | null;
  onRetry: () => void;
  onSearchByStructure: () => void;
}) {
  const hasResults = Boolean(response?.results.length);
  const reason = response?.fallbackReason;
  // A line that gives nothing to search with, or a skipped rerank, is an answer and not a failure (F127).
  const degraded = Boolean(reason) && reason !== 'NO_DYNAMIC_TOKENS' && reason !== 'RERANK_SKIPPED';
  const { progress, preparing } = preparationOf(response, preparation);
  const ordered = response && orderedText(response);

  /** Not said while the engine or the preparation explains the empty answer. */
  const nothing = () => {
    if (!response || hasResults || degraded || preparing) return null;
    if (reason !== 'NO_DYNAMIC_TOKENS') return <Notice icon={SearchX} message={emptyReason(response)} />;
    return (
      <Notice icon={SearchX} message="The engine's line for this position gives nothing to compare, so there is nothing to search with.">
        <button type="button" className={CARD_BUTTON} onClick={onSearchByStructure}>Search by structure</button>
      </Notice>
    );
  };

  return (
    <>
      <PreparationNotice preparation={progress} />
      {degraded && <EngineNotice ordered={ordered} onRetry={onRetry} onSearchByStructure={onSearchByStructure} />}
      {reason === 'RERANK_SKIPPED' && hasResults && (
        <Notice icon={Info} message={`${ordered} They were not compared again at a greater depth.`} />
      )}
      {response && <ResultNotes response={response} ordered={reason ? null : ordered} />}
      {nothing()}
    </>
  );
}

export interface SimilarResultsProps {
  response: SimilarPositionsResponse | null;
  loading: boolean;
  failed: boolean;
  /** Preparation of the games, read only for a Dynamic search. */
  preparation: SimilarityPreparation | null;
  selector: string;
  onRetry: () => void;
  onSearchByStructure: () => void;
  onPractice: (result: SimilarPositionResult) => void;
}

/** Everything a search can end in: results, nothing found, a failed search, or why Dynamic could not do its part. */
export function SimilarResults({ response, loading, failed, preparation, selector, onRetry, onSearchByStructure, onPractice }: SimilarResultsProps) {
  const results = response?.results ?? [];
  const searched = response ? placementToEnPassant(response.queryFen) : '';
  const isSame = (result: SimilarPositionResult) => placementToEnPassant(result.canonicalFen) === searched;
  const ordered = [...results].sort((a, b) => Number(isSame(b)) - Number(isSame(a)));

  return (
    <div className="space-y-4">
      {loading && (
        <p role="status" className="flex items-center gap-2 text-caption text-on-surface-variant">
          <span data-testid="search-spinner" aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          Searching…
        </p>
      )}
      <SearchExplanation response={response} preparation={preparation} onRetry={onRetry} onSearchByStructure={onSearchByStructure} />
      {(failed || results.length > 0) && (
        <div aria-busy={loading} className={loading ? 'opacity-50 transition-opacity' : 'transition-opacity'}>
          <BoardCardGrid
            loadingMessage="Searching…"
            isLoading={false}
            failed={failed}
            failureMessage={FAILURE_MESSAGE}
            onRetry={retryable(onRetry)}
            isEmpty={false}
            emptyMessage=""
            hasMore={false}
            isLoadingMore={false}
            loadMoreFailed={false}
            onLoadMore={onRetry}
          >
            {ordered.map((result) => (
              <SimilarResultCard key={`${response?.queryFen} ${result.positionId}`} result={result} samePosition={isSame(result)} selector={selector} onPractice={onPractice} />
            ))}
          </BoardCardGrid>
        </div>
      )}
    </div>
  );
}
