'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SectionHeader } from './SectionHeader';
import { X } from 'lucide-react';
import { AccountNeeded } from './BoardCardGrid';
import { BUILD_PROGRESS_ID, BuildProgress } from './BuildProgress';
import { ClusterList } from './ClusterList';
import { ClusterStaleness } from './ClusterStaleness';
import { PreparationDepth } from './PreparationDepth';
import { PracticeResult, type DrillResult } from './PracticeResult';
import { PreparationStatus } from './PreparationStatus';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { ClusterVariationsModal } from './ClusterVariationsModal';
import { StatusBanner } from './StatusBanner';
import { STARTER_PUZZLES, WeaknessClusterCard } from './WeaknessClusterCard';
import { useClusterLibrary } from '@/hooks/useClusterLibrary';
import { useReloadOnChecks } from '@/hooks/useReloadOnChecks';
import { useRestartableSimilarityPreparation } from '@/hooks/useSimilarityPreparation';
import { analyzePosition, fetchPuzzles, getClusterPositions, type ClusterFreshnessResponse, type ClusterType, type RecurringWeaknessResponse } from '@/services/api';
import type { Puzzle } from '@/types/puzzle';
import { errorMessageOf } from '@/utils/errorMessage';
import { authPageHrefForTab } from '@/utils/postAuthRedirect';
import { isDemo } from '@/demo/demoMode';
import { clusterTypeName, weaknessName } from '@/utils/puzzleQueue';

/** What the library needs back after practice or Similar Positions took the user away from it. */
export interface LibraryPracticeContext {
  practisedClusterId?: string;
  /** Set when that practice was finished with "Done". */
  practiceResult?: DrillResult;
  /** What the weaknesses were called when it was opened. */
  practisedNames?: WeaknessNames;
  openClusterId?: string;
}

/** Each listed cluster's name while it is a confirmed weakness, else null. */
export type WeaknessNames = Record<string, string | null>;

export interface WeaknessLibraryViewProps {
  accountId?: string;
  username?: string;
  sessionStatus?: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  accountStatus?: 'loading' | 'connected' | 'unconnected' | 'error';
  onSelectPractice: (puzzle: Puzzle, fullList?: Puzzle[], context?: LibraryPracticeContext) => void;
  onFindSimilar?: (fen: string) => void;
  onNavigateImport?: () => void;
  onRetryAccountLoad?: () => void;
  refreshKey?: number;
  /** The weakness practised just before this visit, to say if a rebuild replaced it. */
  practisedClusterId?: string;
  /** How that practice went, when it was finished. */
  practiceResult?: DrillResult;
  practisedNames?: WeaknessNames;
  onPractisedChecked?: () => void;
  /** The weakness whose variations were open when the user left. */
  openClusterId?: string;
  onOpenClusterChange?: (clusterId: string | null) => void;
}

export const REBUILT = 'These clusters were rebuilt.';
const REBUILT_WHILE_PRACTISING = 'These clusters were rebuilt while you were practising.';
const LOADING = 'Loading Weakness Clusters...';
const BUILD_WAIT_ID = 'build-wait';
const NEXT_STEP = 'Next, press "Build clusters": it groups similar positions from your games and finds the mistakes that repeat.';
export const MORE_GAMES_HINT = 'Import a longer period to give ChessProbe more games to compare.';
export const NOTHING_TO_PRACTISE = 'No verified engine solutions available to practice for this cluster.';

/** How many of its costliest mistakes "Practice" analyses for a weakness that has no engine answer yet. */
const NONE_CONFIRMED = 'The analysis for practice did not confirm its costliest mistakes, so there is nothing to practise yet. See variations to analyse others.';
const NO_LONGER_WEAKNESS = 'deeper analysis did not confirm some of its mistakes. Too few are left to call it a weakness, so it moved to "Other patterns".';
const RENUMBERED = 'The mistakes that count have changed, so some weaknesses have a new number.';

/** The confirmed weaknesses numbered within their type, as the server does for Practice and Progress. */
function weaknessNames(clusters: RecurringWeaknessResponse[]): WeaknessNames {
  const counts = { STRUCTURAL: 0, DYNAMIC: 0 };
  return Object.fromEntries(clusters.map(({ clusterId, clusterType, classification }) => [
    clusterId,
    classification === 'RECURRING_WEAKNESS' ? weaknessName(clusterType, ++counts[clusterType]) : null,
  ]));
}

/** What changed between two reads of the same clusters; null when nothing did, or when a rebuild replaced them. */
function movedText(before: WeaknessNames, after: WeaknessNames): string | null {
  const known = Object.entries(before);
  if (known.some(([id]) => !(id in after))) return null;
  const demoted = known.filter(([id, name]) => name && !after[id]).map(([, name]) => `${name}: ${NO_LONGER_WEAKNESS}`);
  const renumbered = known.some(([id, name]) => name && after[id] && after[id] !== name);
  return [...demoted, ...(renumbered ? [RENUMBERED] : [])].join(' ') || null;
}

/** What pressing the offered build button does during preparation; null when none is offered. */
function buildNow(freshness: ClusterFreshnessResponse | undefined): string | null {
  if (!freshness) return null;
  const { built, newGames, interrupted, types } = freshness;
  const stale = (newGames ?? 0) > 0 || interrupted || Object.values(types).some((type) => type.built && !type.current);
  if (built && !stale) return null;
  return `You can press "${built ? 'Rebuild clusters' : 'Build clusters'}" now; it starts when this is done.`;
}

/** Gives a weakness its first puzzles, while they are still wanted. Returns why it stopped early, if it did. */
async function analyseStarter(clusterId: string, accountId: string, isStale: () => boolean): Promise<string | null> {
  try {
    const { positions } = await getClusterPositions(clusterId, { accountId, size: STARTER_PUZZLES });
    for (const { positionId, practisable } of positions) {
      if (isStale()) return null;
      if (!practisable) await analyzePosition(positionId, accountId);
    }
    return null;
  } catch (err: unknown) {
    return errorMessageOf(err) ?? 'Failed to analyse the position.';
  }
}

const INTERRUPTED = 'The last build was interrupted. Your previous clusters are unchanged.';
const INTERRUPTED_EMPTY = 'The last build was interrupted. Nothing was built.';

/** What a cancelled build had already replaced. */
const cancelledMessage = (types: ClusterType[]) =>
  `Cancelled. ${types.map(clusterTypeName).join(' and ')} clusters were already updated.`;

/** The open variations dialog is a history entry (same address), so browser Back closes it. */
function useDialogEntry(restored?: string) {
  const [openId, setOpenId] = useState<string | null>(() => window.history.state?.variations ?? restored ?? null);

  const initialIdRef = useRef(openId);
  useEffect(() => {
    // A dialog reopened by "Back to Weakness Library" gets its own entry again, so browser Back closes it.
    const initial = initialIdRef.current;
    if (initial && window.history.state?.variations !== initial) window.history.pushState({ variations: initial, pushed: true }, '');
    const onPopState = () => setOpenId(window.history.state?.variations ?? null);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const open = (id: string) => {
    window.history.pushState({ variations: id, pushed: true }, '');
    setOpenId(id);
  };
  const close = () => {
    if (window.history.state?.pushed) window.history.back();
    else if (window.history.state?.variations) window.history.replaceState(null, '');
    setOpenId(null);
  };
  return { openId, open, close };
}

function Library({
  accountId,
  username,
  isGuest,
  onSelectPractice,
  onFindSimilar,
  refreshKey,
  practisedClusterId,
  practiceResult,
  practisedNames,
  onPractisedChecked,
  openClusterId,
  onOpenClusterChange,
  onNavigateImport,
}: WeaknessLibraryViewProps & { isGuest: boolean }) {
  const dialog = useDialogEntry(openClusterId);
  const [note, setNote] = useState<string | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [practisingId, setPractisingId] = useState<string | null>(null);
  const practisedRef = useRef(practisedClusterId);
  // Kept from the way in: the page forgets both once the list is read.
  const [finished] = useState(practiceResult && practisedClusterId ? { clusterId: practisedClusterId, result: practiceResult } : null);

  const [moved, setMoved] = useState<string | null>(null);
  /** The names before an analysis or a practice that can change them, until the next list that is read. */
  const namesBeforeRef = useRef<WeaknessNames | null>(practisedNames ?? null);
  const namesRef = useRef<WeaknessNames>({});

  const handleLoaded = (clusters: RecurringWeaknessResponse[]) => {
    const names = weaknessNames(clusters);
    const change = namesBeforeRef.current && movedText(namesBeforeRef.current, names);
    namesBeforeRef.current = null;
    namesRef.current = names;
    if (change) {
      setMoved(change);
      setPracticeError(null);
    }
    const has = (id: string) => clusters.some((cluster) => cluster.clusterId === id);
    const practised = practisedRef.current;
    practisedRef.current = undefined;
    if (practised) onPractisedChecked?.();
    if (practised && !has(practised)) setNote(REBUILT_WHILE_PRACTISING);
    if (dialog.openId && !has(dialog.openId)) {
      dialog.close();
      setNote((current) => current ?? REBUILT);
    }
  };

  const state = useClusterLibrary({ accountId, username, refreshKey, onLoaded: handleLoaded });
  const { library, job } = state;

  const { preparation, timeLeft, restart } = useRestartableSimilarityPreparation(accountId ? { accountId } : { username });
  const buildDisabled = state.isBuilding || state.isStarting;
  const { load } = state;
  // Why a build button is disabled, as the id of the text that says so.
  let buildReason: string | undefined;
  if (state.isBuilding) buildReason = BUILD_PROGRESS_ID;
  else if (state.isStarting) buildReason = BUILD_WAIT_ID;
  const waiting = library?.clusters.some((cluster) => cluster.pendingPositionCount > 0) ?? false;
  useReloadOnChecks(preparation, waiting, load);

  const { openId } = dialog;
  useEffect(() => {
    onOpenClusterChange?.(openId);
  }, [openId, onOpenClusterChange]);

  /** Its number among the confirmed weaknesses of its type, counted as the server does for Practice and Progress. */
  const rankOf = ({ clusterId, clusterType, classification }: RecurringWeaknessResponse) =>
    classification === 'RECURRING_WEAKNESS' && library
      ? library.clusters.filter((c) => c.clusterType === clusterType && c.classification === classification)
        .findIndex((c) => c.clusterId === clusterId) + 1
      : undefined;

  const openCluster = library?.clusters.find((cluster) => cluster.clusterId === openId);
  const confirmed = library?.clusters.filter((cluster) => cluster.classification === 'RECURRING_WEAKNESS') ?? [];
  const finishedAt = confirmed.findIndex((cluster) => cluster.clusterId === finished?.clusterId);
  const nextCluster = finishedAt === -1 ? undefined : confirmed[finishedAt + 1];
  const nameOf = (cluster: RecurringWeaknessResponse) => weaknessName(cluster.clusterType, rankOf(cluster) ?? 0);

  const handleSuperseded = useCallback(() => {
    setNote(REBUILT);
    void state.load();
  }, [state]);

  // An answer for a Library or a dialog the user has since left must not take them to practice.
  const mountedRef = useRef(false);
  const openIdRef = useRef(openId);
  const pressRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    openIdRef.current = openId;
  }, [openId]);

  /** Opens Practice Puzzles on this weakness alone, at `positionId` or at its first puzzle. */
  const practise = async (clusterId: string, positionId?: string) => {
    // A newer press replaces one still being prepared.
    const press = ++pressRef.current;
    const from = openIdRef.current;
    const isStale = () => !mountedRef.current || openIdRef.current !== from || pressRef.current !== press;
    setPracticeError(null);
    setMoved(null);
    setPractisingId(clusterId);
    try {
      const playable = library?.clusters.find((c) => c.clusterId === clusterId)?.playablePositionCount ?? 0;
      const analyses = !positionId && accountId && !isDemo && playable < STARTER_PUZZLES;
      if (analyses) namesBeforeRef.current ??= namesRef.current;
      const names = namesBeforeRef.current ?? namesRef.current;
      const stopped = analyses ? await analyseStarter(clusterId, accountId, isStale) : null;
      if (isStale()) return;
      const queue = await fetchPuzzles((accountId ?? username) as string, { clusterId });
      if (isStale()) return;
      const puzzle = queue[positionId ? queue.findIndex((item) => item.puzzleId === positionId) : 0];
      if (!puzzle) {
        // The mistakes just analysed and not confirmed no longer count, which can end the weakness.
        if (analyses) await state.load();
        if (isStale()) return;
        // Its move is said by the read that shows it, which can also be a later one than this.
        if (namesRef.current[clusterId] !== null) setPracticeError(stopped ?? (analyses ? NONE_CONFIRMED : NOTHING_TO_PRACTISE));
      } else onSelectPractice(puzzle, queue, { practisedClusterId: clusterId, practisedNames: names, openClusterId: from ?? undefined });
    } catch (err: unknown) {
      if (isStale()) return;
      const message = errorMessageOf(err) ?? 'Failed to launch practice for this cluster.';
      if (message !== 'CLUSTER_SUPERSEDED') setPracticeError(message);
      else {
        if (from) dialog.close();
        handleSuperseded();
      }
    } finally {
      if (pressRef.current === press) setPractisingId(null);
    }
  };

  const built = library?.freshness.built ?? false;
  const newGames = library?.freshness.newGames ?? 0;
  const isEmpty = library?.clusters.length === 0;
  const interrupted = !state.isBuilding && (library?.freshness.interrupted ?? false);
  const anyBuilt = Object.values(library?.freshness.types ?? {}).some((type) => type.built);
  // One build button at a time: the interrupted banner's stands in for the others.
  const bannerBuilds = interrupted && !buildDisabled;
  const cancelledTypes = job?.status === 'CANCELLED' ? job.finishedClusterTypes : [];
  const buildButton = !bannerBuilds && (
    <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={buildDisabled} aria-describedby={buildReason} onClick={() => void state.start(false)}>
      Build clusters
    </button>
  );

  return (
    <>
      {state.isBuilding && job && (
        <BuildProgress job={job} preparation={preparation} timeLeft={timeLeft} isCancelling={state.isCancelling} onCancel={() => void state.cancel()} />
      )}
      {cancelledTypes.length > 0 && <StatusBanner variant="warning" message={cancelledMessage(cancelledTypes)} onDismiss={state.dismissJob} />}
      {interrupted && (
        <StatusBanner
          variant="warning"
          message={anyBuilt ? INTERRUPTED : INTERRUPTED_EMPTY}
          action={bannerBuilds ? { label: built ? 'Rebuild clusters' : 'Build clusters', onClick: () => void state.start(built) } : undefined}
        />
      )}

      {job?.status === 'FAILED' && (
        <StatusBanner
          variant="error"
          title="Discovery Failed"
          message={job.errorMessage || 'Discovery job failed.'}
          action={{ label: 'Retry Discovery', onClick: () => void state.start(built) }}
          onDismiss={state.dismissJob}
        />
      )}
      {job?.status === 'COMPLETED' && job.warningMessage && (
        <StatusBanner variant="warning" title="Partial Discovery Results" message={job.warningMessage} onDismiss={state.dismissJob} />
      )}
      {state.jobError && <StatusBanner variant="error" message={state.jobError} onDismiss={state.dismissJobError} />}
      {state.loadError && (
        <StatusBanner
          variant="error"
          message={`Failed to load recurring weaknesses: ${state.loadError}`}
          action={{ label: 'Retry', onClick: state.retryLoad }}
        />
      )}
      {note && <StatusBanner variant="warning" message={note} onDismiss={() => setNote(null)} />}
      {moved && !openCluster && <StatusBanner variant="warning" message={moved} onDismiss={() => setMoved(null)} />}
      {finished && finishedAt !== -1 && (
        <PracticeResult
          name={nameOf(confirmed[finishedAt])}
          result={finished.result}
          saved={Boolean(accountId) && !isDemo}
          next={nextCluster && nameOf(nextCluster)}
          isStarting={practisingId !== null}
          onNext={() => nextCluster && void practise(nextCluster.clusterId)}
        />
      )}
      {practiceError && !openCluster && (
        <div role="alert" className="p-4 rounded-xl border border-error/30 bg-error/10 text-error text-caption flex items-center justify-between shadow-sm">
          <span>{practiceError}</span>
          <button type="button" onClick={() => setPracticeError(null)} className="text-error hover:text-error/80 cursor-pointer p-1" aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-start gap-3">
        {/* A waiting job says these figures itself. */}
        {job?.stage !== 'PREPARING' || !state.isBuilding ? (
          <PreparationStatus preparation={preparation} timeLeft={timeLeft} next={!state.isBuilding && buildNow(library?.freshness)} />
        ) : null}
        {state.isStarting && <p id={BUILD_WAIT_ID} role="status" className="text-caption text-on-surface-variant">Starting the build…</p>}
        {accountId && preparation && (
          <PreparationDepth accountId={accountId} depth={preparation.depth} disabled={state.isBuilding || state.isStarting} onChanged={restart} />
        )}
      </div>

      {state.isLoading ? (
        <StatusBanner variant="loading" message={LOADING} />
      ) : library && (
        <>
          <ClusterStaleness
            types={library.freshness.types}
            preparation={preparation}
            built={built}
            newGames={newGames}
            hideButton={bannerBuilds}
            disabled={buildDisabled}
            describedBy={buildReason}
            onRebuild={() => void state.start(true)}
          />
          {isEmpty ? (
            <div className="py-16 text-center space-y-4 bg-surface-container-low p-8 rounded-xl border border-outline-variant shadow-sm">
              <p className="text-body text-on-surface-variant">
                {built ? 'No recurring patterns found in your games yet.' : "Clusters haven't been built yet."}
              </p>
              {!built && <p className="text-body text-on-surface-variant">{NEXT_STEP}</p>}
              {built && (
                <>
                  <p className="text-body text-on-surface-variant">{MORE_GAMES_HINT}</p>
                  <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onNavigateImport}>
                    Go to Import
                  </button>
                </>
              )}
              {!built && buildButton}
            </div>
          ) : (
            <>
              {!built && buildButton && <div>{buildButton}</div>}
              <ClusterList
                clusters={library.clusters}
                renderCard={(cluster) => (
                  <WeaknessClusterCard
                    key={cluster.clusterId}
                    cluster={cluster}
                    rank={rankOf(cluster)}
                    outdated={library.freshness.types[cluster.clusterType]?.current === false}
                    canAnalyse={Boolean(accountId) && !isDemo}
                    isStartingPractice={practisingId === cluster.clusterId}
                    onSeeVariations={() => {
                      setPracticeError(null);
                      dialog.open(cluster.clusterId);
                    }}
                    onPractice={() => void practise(cluster.clusterId)}
                  />
                )}
              />
            </>
          )}
        </>
      )}

      {openCluster && (
        <ClusterVariationsModal
          key={openCluster.clusterId}
          cluster={openCluster}
          rank={rankOf(openCluster)}
          accountId={accountId}
          signInHref={isGuest ? authPageHrefForTab('/login', 'weaknesses') : undefined}
          onClose={dialog.close}
          onPractice={(positionId) => void practise(openCluster.clusterId, positionId)}
          moved={moved}
          practiceError={practiceError}
          onFindSimilar={onFindSimilar}
          onAnalysed={() => {
            namesBeforeRef.current ??= namesRef.current;
            void state.load();
          }}
          onSuperseded={() => {
            dialog.close();
            handleSuperseded();
          }}
        />
      )}
    </>
  );
}

/** Which library to show, or why there is none: nothing is read or built without an account or a guest's username. */
function LibraryForAccount(props: WeaknessLibraryViewProps) {
  const { accountId, username, sessionStatus, accountStatus, onNavigateImport, onRetryAccountLoad } = props;
  if (sessionStatus === 'loading') return <StatusBanner variant="loading" message={LOADING} />;
  if (accountStatus === 'error') {
    return (
      <StatusBanner
        variant="error"
        message="We couldn't load your account."
        action={onRetryAccountLoad && { label: 'Retry', onClick: onRetryAccountLoad }}
      />
    );
  }
  const isGuest = !accountId && sessionStatus === 'unauthenticated';
  if (isGuest) {
    return username ? (
      <Library key={username} {...props} accountId={undefined} isGuest />
    ) : (
      <AccountNeeded signedOut tab="weaknesses" onGoToImport={onNavigateImport} />
    );
  }
  if (sessionStatus === 'error') return null;
  if (accountId) return <Library key={accountId} {...props} username={undefined} isGuest={false} />;
  if (accountStatus === 'loading' || accountStatus === 'connected') return <StatusBanner variant="loading" message={LOADING} />;
  return <AccountNeeded signedOut={false} tab="weaknesses" onGoToImport={onNavigateImport} />;
}

export function WeaknessLibraryView(props: WeaknessLibraryViewProps) {
  return (
    <div className="space-y-4">
      <SectionHeader title="Recurring Weakness Library" description="Recurring mistake patterns across your games, the most costly first. Structural weaknesses share how the pieces and pawns stand, dynamic ones how play continues. A rebuild can change their numbers." />
      <LibraryForAccount {...props} />
    </div>
  );
}
