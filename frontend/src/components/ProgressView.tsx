'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PositionProgressView, ProgressReportView } from './PositionProgressView';
import {
  clusterReport,
  headlineText,
  needsNewGames,
  NO_DATED_GAMES_TEXT,
  noDatedGamesText,
  notAnalysedText,
  tooEarlyReason,
  TREND_WORDS,
  weaknessTitle,
} from './progressReports';
import { SectionHeader } from './SectionHeader';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { PILL, PILL_TONE } from './Panel';
import { ChevronRight, Crosshair, Hourglass, MoveRight, Swords, Target, TrendingDown, TrendingUp, type LucideIcon } from 'lucide-react';
import { MoveBoard } from './ChessBoardView';
import { BOARD_BATCH, ShowMoreGrid } from './ShowMoreGrid';
import { StatusBanner } from './StatusBanner';
import { TodayPractice } from './TodayPractice';
import { singlePosition } from './PracticePuzzlesView';
import { NOTHING_TO_PRACTISE, REBUILT } from './WeaknessLibraryView';
import type { Puzzle } from '@/types/puzzle';
import { weaknessSentence } from '@/utils/puzzleQueue';
import { errorMessageOf } from '@/utils/errorMessage';
import {
  fetchClusterProgress,
  fetchClusterProgressRows,
  fetchPracticedPositions,
  fetchPuzzles,
  type ClusterProgressRow,
  type PracticedPosition,
  type PracticeProgressSummary,
  type SessionState,
} from '../services/api';
import { authPageHrefForTab } from '@/utils/postAuthRedirect';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS } from '@/utils/severityNames';

interface ProgressViewProps {
  session: {
    sessionStatus: SessionState['status'];
    accountStatus: 'loading' | 'connected' | 'unconnected' | 'error';
    /** The connected account; no progress is requested without it. */
    connectedAccount?: { id: string };
    retryAccountLoad: () => void;
  };
  onNavigateTab: (tab: 'import' | 'weaknesses' | 'puzzles') => void;
  /** Opens the shared practice view on [puzzle]; [scoped] when [queue] is one weakness's positions. */
  onPractise: (puzzle: Puzzle, queue: Puzzle[], scoped: boolean) => void;
}

type Selection = { cluster: ClusterProgressRow } | { position: PracticedPosition };

type Rows =
  | { status: 'loaded'; clusters: ClusterProgressRow[]; positions: PracticedPosition[] }
  | { status: 'error' };

const LOADING = <StatusBanner variant="loading" message="Loading your progress…" />;

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <StatusBanner variant="error" message="We couldn't load your progress." action={{ label: 'Retry', onClick: onRetry }} />
  );
}

function SignInPrompt() {
  const link = 'px-4 py-2 rounded-xl text-body font-medium transition';
  return (
    <div className="py-16 text-center space-y-4">
      <p className="text-body text-on-surface-variant">Sign in to see your progress.</p>
      <div className="flex justify-center gap-3">
        <a href={authPageHrefForTab('/login', 'progress')} className={`${link} bg-primary text-on-primary-container`}>
          Sign in
        </a>
        <a href={authPageHrefForTab('/register', 'progress')} className={`${link} border border-outline-variant text-on-surface`}>
          Register
        </a>
      </div>
    </div>
  );
}

function Row({ onOpen, onPractise, icon: Icon = Target, board, children }: {
  onOpen: () => void;
  onPractise: () => void;
  icon?: LucideIcon;
  board?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-center gap-3">
      {board}
      <button
        type="button"
        onClick={onOpen}
        className="flex flex-1 flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-outline-variant bg-surface-container-low p-4 text-left text-body transition hover:border-primary/40 hover:bg-surface-container cursor-pointer"
      >
        <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-outline-variant bg-surface-container-lowest">
          <Icon className="h-4 w-4 text-primary" />
        </span>
        {children}
        <ChevronRight aria-hidden="true" className="ml-auto h-4 w-4 shrink-0 text-outline" />
      </button>
      <button
        type="button"
        onClick={onPractise}
        className={CARD_PRIMARY_BUTTON}
      >
        Practise
      </button>
    </li>
  );
}

/** The trend word's pill colour and icon; an unknown trend stays neutral. */
const TREND_TONE: Record<string, keyof typeof PILL_TONE> = { IMPROVING: 'good', WORSE: 'bad' };
const TREND_ICON: Record<string, LucideIcon> = { IMPROVING: TrendingUp, WORSE: TrendingDown, STEADY: MoveRight };

/** Headline rate, trend and games, as both sections write them. */
function Measures({ headline, row }: { headline: string | null; row: PracticeProgressSummary }) {
  const games = row.gamesBefore + row.gamesAfter;
  const TrendIcon = TREND_ICON[row.trend] ?? Hourglass;
  return (
    <>
      {headline && <span className="rounded-md bg-surface-container-lowest px-2 py-0.5 font-semibold text-on-surface">{headline}</span>}
      <span className={`${PILL} ${PILL_TONE[TREND_TONE[row.trend] ?? 'neutral']}`}>
        <TrendIcon aria-hidden="true" className="h-3 w-3" />
        {TREND_WORDS[row.trend]}
      </span>
      <span className="inline-flex items-center gap-1 text-outline">
        <Swords aria-hidden="true" className="h-3 w-3" />
        {games} {games === 1 ? 'game' : 'games'}
      </span>
      {tooEarlyReason(row) && <span className="w-full text-caption text-on-surface-variant">{tooEarlyReason(row)}</span>}
    </>
  );
}

/** The practised positions, each recognised by its board; boards are drawn a batch at a time. */
function ExactPositions({ positions, onSelect, onPractise }: {
  positions: PracticedPosition[];
  onSelect: (selection: Selection) => void;
  onPractise: (selection: Selection) => void;
}) {
  const [limit, setLimit] = useState(BOARD_BATCH);
  return (
    <section aria-labelledby="exact-positions-heading" className="space-y-3">
      <h3 id="exact-positions-heading" className="flex items-center gap-2 text-section font-bold text-on-surface">
        <Crosshair aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
        Exact positions
      </h3>
      <ShowMoreGrid as="ul" className="space-y-3" total={positions.length} shown={Math.min(limit, positions.length)} onMore={() => setLimit(limit + BOARD_BATCH)}>
        {positions.slice(0, limit).map((row) => (
          <Row
            key={`${row.positionId}:${row.playerColor}`}
            onOpen={() => onSelect({ position: row })}
            onPractise={() => onPractise({ position: row })}
            icon={Crosshair}
            board={
              <div role="img" aria-label={`Position ${row.fen}`} onClick={() => onSelect({ position: row })} className="w-28 shrink-0 cursor-pointer">
                {/* A picture: its pieces are not tab stops. */}
                <div inert><MoveBoard fen={row.fen} orientation={row.playerColor} /></div>
              </div>
            }
          >
            <span className="w-full font-bold text-on-surface">As {row.playerColor === 'WHITE' ? 'White' : 'Black'}</span>
            {/* A practised position has no rate on either side only when none of its games is dated. */}
            <Measures headline={headlineText(row.headlineBand, row, 1) ?? NO_DATED_GAMES_TEXT} row={row} />
          </Row>
        ))}
      </ShowMoreGrid>
    </section>
  );
}

function ProgressRows({
  clusters,
  positions,
  onSelect,
  onPractise,
  onNavigateWeaknesses,
  onNavigateImport,
}: {
  clusters: ClusterProgressRow[];
  positions: PracticedPosition[];
  onSelect: (selection: Selection) => void;
  onPractise: (selection: Selection) => void;
  onNavigateWeaknesses: () => void;
  onNavigateImport: () => void;
}) {
  const rows: PracticeProgressSummary[] = [...clusters, ...positions];
  const allTooEarly = rows.length > 0 && rows.every((row) => row.trend === 'INSUFFICIENT_DATA');
  return (
    <>
      {allTooEarly && (
        <p className="flex flex-wrap items-center gap-3 text-body text-on-surface">
          <span>{`Nothing can be judged yet.${rows.some(needsNewGames) ? ' Keep playing, then import your new games.' : ''}`}</span>
          <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onNavigateImport}>Go to Import</button>
        </p>
      )}
      {rows.length === 0 ? (
        <StatusBanner
          variant="empty"
          message="No solved puzzles yet. Solve one from a weakness in the Weakness Library to see your progress here."
          action={{ label: 'Go to Weakness Library', onClick: onNavigateWeaknesses }}
        />
      ) : clusters.length > 0 && (
        <ul className="space-y-3">
          {clusters.map((row) => (
            <Row key={row.clusterId} onOpen={() => onSelect({ cluster: row })} onPractise={() => onPractise({ cluster: row })}>
              <span className="w-48 font-bold text-on-surface">
                {weaknessTitle(row)}
                {row.description && <span className="block text-caption font-normal text-on-surface-variant">{weaknessSentence(row.description)}</span>}
              </span>
              {row.headlineBand && <Measures headline={headlineText(row.headlineBand, row, 0)} row={row} />}
              {row.unevaluatedOccurrences > 0 && <span className="text-amber-accent">{notAnalysedText(row)}</span>}
              {noDatedGamesText(row) && <span className="text-outline">{noDatedGamesText(row)}</span>}
            </Row>
          ))}
        </ul>
      )}
      {positions.length > 0 && <ExactPositions positions={positions} onSelect={onSelect} onPractise={onPractise} />}
    </>
  );
}

function ProgressDetail({
  selection,
  accountId,
  onClose,
}: {
  selection: Selection;
  accountId: string;
  /** [reloadList] when a weakness graph failed: a rebuild may have replaced that weakness, which Retry cannot cure. */
  onClose: (reloadList: boolean) => void;
}) {
  const graphFailed = useRef(false);
  const cluster = 'cluster' in selection ? selection.cluster : null;
  const loadCluster = useCallback(async () => {
    if (!cluster) throw new Error('No weakness selected');
    try {
      const report = clusterReport(await fetchClusterProgress(cluster.clusterId, accountId), cluster);
      graphFailed.current = false;
      return report;
    } catch (error) {
      graphFailed.current = true;
      throw error;
    }
  }, [cluster, accountId]);
  const shared = {
    sessionStatus: 'authenticated' as const,
    backLabel: 'Back to Progress',
    onBack: () => onClose(graphFailed.current),
  };

  if ('position' in selection) {
    const { positionId, playerColor, headlineBand } = selection.position;
    return (
      <PositionProgressView
        {...shared}
        positionId={positionId}
        playerColor={playerColor}
        minEvalLoss={EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[headlineBand]}
        accountId={accountId}
      />
    );
  }
  return (
    <ProgressReportView
      {...shared}
      load={loadCluster}
      hasAccount
      title={[weaknessTitle(selection.cluster), weaknessSentence(selection.cluster.description)].filter(Boolean).join(' · ')}
      subtitle="Your history across the positions in this weakness."
      subject="this progress graph"
    />
  );
}

/** The signed-in account's practised weaknesses and exact positions, in the server's order. */
function AccountProgress({ accountId, onNavigateWeaknesses, onNavigateImport, onGoToPractice, onPractise }: {
  accountId: string;
  onGoToPractice: () => void;
  onNavigateWeaknesses: () => void;
  onNavigateImport: () => void;
  onPractise: ProgressViewProps['onPractise'];
}) {
  const [rows, setRows] = useState<Rows | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const practising = useRef(false);
  // Leaving Progress unmounts it: an answer that arrives later must not open practice over the page you went to.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    // Deferred so that an effect torn down at once (React strict mode) sends no request.
    queueMicrotask(() => {
      if (!current) return;
      Promise.all([fetchClusterProgressRows(accountId), fetchPracticedPositions(accountId)])
        .then(([clusters, positions]) => {
          if (current) setRows({ status: 'loaded', clusters, positions });
        })
        .catch(() => {
          // Rows already on screen stay when reading them again fails.
          if (current) setRows((shown) => (shown?.status === 'loaded' ? shown : { status: 'error' }));
        });
    });
    return () => {
      current = false;
    };
  }, [accountId, retryToken]);

  const readAgain = () => setRetryToken((token) => token + 1);

  /** A weakness opens its own queue, as from the Library; an exact position opens on its own. */
  const practise = async (chosen: Selection) => {
    setPracticeError(null);
    if ('position' in chosen) {
      const { positionId, fen, playerColor } = chosen.position;
      const puzzle = singlePosition(`progress-${positionId}`, fen, { positionId, playerColor, openingTitle: 'Practised position', practised: true });
      onPractise(puzzle, [puzzle], false);
      return;
    }
    if (practising.current) return;
    practising.current = true;
    try {
      const queue = await fetchPuzzles(accountId, { clusterId: chosen.cluster.clusterId });
      if (!mounted.current) return;
      if (queue[0]) onPractise(queue[0], queue, true);
      else setPracticeError(NOTHING_TO_PRACTISE);
    } catch (error) {
      if (!mounted.current) return;
      const superseded = errorMessageOf(error) === 'CLUSTER_SUPERSEDED';
      // A rebuild replaced the weakness since the rows were read: say so and read them again.
      setPracticeError(superseded ? REBUILT : "We couldn't open practice for this weakness. Please try again.");
      if (superseded) readAgain();
    } finally {
      practising.current = false;
    }
  };

  if (!rows) return LOADING;
  if (rows.status === 'error') {
    return (
      <LoadFailed
        onRetry={() => {
          setRows(null);
          readAgain();
        }}
      />
    );
  }
  return (
    <>
      <TodayPractice accountId={accountId} hasProgress={rows.clusters.length + rows.positions.length > 0} onGoToPractice={onGoToPractice} />
      {practiceError && <StatusBanner variant="error" message={practiceError} />}
      <ProgressRows
        clusters={rows.clusters}
        positions={rows.positions}
        onSelect={setSelection}
        onPractise={(chosen) => void practise(chosen)}
        onNavigateWeaknesses={onNavigateWeaknesses}
        onNavigateImport={onNavigateImport}
      />
      {selection && (
        <ProgressDetail
          selection={selection}
          accountId={accountId}
          onClose={(reloadList) => {
            setSelection(null);
            if (reloadList) readAgain();
          }}
        />
      )}
    </>
  );
}

function ProgressContent({ session, onNavigateTab, onPractise }: ProgressViewProps) {
  const { sessionStatus, accountStatus } = session;
  if (sessionStatus === 'unauthenticated') return <SignInPrompt />;
  if (sessionStatus === 'error') return <LoadFailed onRetry={() => window.location.reload()} />;
  if (sessionStatus === 'loading' || accountStatus === 'loading') return LOADING;
  if (accountStatus === 'error') return <LoadFailed onRetry={session.retryAccountLoad} />;
  const accountId = session.connectedAccount?.id;
  if (!accountId) {
    return (
      <StatusBanner
        variant="empty"
        message="Connect your Chess.com account on the Import page to see your progress."
        action={{ label: 'Go to Import', onClick: () => onNavigateTab('import') }}
      />
    );
  }
  // Keyed so another account never shows the previous one's rows or open graph.
  return (
    <AccountProgress
      key={accountId}
      accountId={accountId}
      onNavigateWeaknesses={() => onNavigateTab('weaknesses')}
      onNavigateImport={() => onNavigateTab('import')}
      onGoToPractice={() => onNavigateTab('puzzles')}
      onPractise={onPractise}
    />
  );
}

export function ProgressView(props: ProgressViewProps) {
  return (
    <section className="space-y-6" aria-labelledby="progress-title">
      <SectionHeader id="progress-title" title="Progress" />
      <ProgressContent {...props} />
    </section>
  );
}
