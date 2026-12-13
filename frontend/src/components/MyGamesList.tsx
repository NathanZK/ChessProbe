'use client';

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Chess } from 'chess.js';
import { BookOpen, CalendarDays } from 'lucide-react';
import { BoardCard, CARD_BUTTON, CARD_LEAD, CARD_LINK, CARD_PRIMARY_BUTTON, CardStatus, type CardStatusTone } from './BoardCard';
import { BoardCardGrid } from './BoardCardGrid';
import { RetryAfter } from './GameAnalysisStatusBanner';
import { SectionHeader } from './SectionHeader';
import { SegmentedControl } from './SegmentedControl';
import { SimilarPrefsLine } from './SimilarPrefsLine';
import { usePagedList } from '@/hooks/usePagedList';
import { GAME_POLL_MS, startFailureMessage, startGame } from '@/hooks/useGameAnalysis';
import { fetchGames, GAMES_PAGE_SIZE, type GameSummary } from '@/services/api';
import { readAnalysisToken, similarPrefsStore } from '@/utils/browserStores';
import { type GameAnalysisStatus, gameCardStatus, isGameAnalysisRunning } from '@/utils/gameAnalysisFilters';
import { formatPlayedDate } from '@/utils/formatters';
import {
  buildExternalGameUrl,
  filterGamesByTimeControl,
  getImportPresetForCategory,
  resolveGameTimeControl,
  TIME_CONTROL_CHIPS,
  type GameTimeControlCategory,
} from '@/utils/timeControl';
import { buildExactPlyChessComUrl } from '@/utils/urlUtils';

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

function finalPosition(pgn?: string | null): string {
  if (!pgn?.trim()) return START_FEN;
  try {
    const chess = new Chess();
    chess.loadPgn(pgn);
    return chess.fen();
  } catch {
    return START_FEN;
  }
}

const titleCase = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** The result word's colour: a win in the brand green, a loss in the error colour, anything else as before. */
const RESULT_TONE: Record<string, string> = { win: 'text-primary', loss: 'text-error' };

/** The status dot of a card: nothing done, working now, stopped part-way, finished. The words come from gameCardStatus. */
const STATUS_TONE: Record<GameAnalysisStatus, CardStatusTone> = {
  NOT_ANALYZED: 'idle',
  WAITING: 'running',
  IN_PROGRESS: 'running',
  PARTLY_ANALYZED: 'partial',
  ANALYZED: 'done',
};

/** What a card offers, by where its analysis stands. */
function actionsOf(game: GameSummary): { label: string; start: boolean }[] {
  switch (game.analysisStatus) {
    case 'ANALYZED':
      return [{ label: 'View analysis', start: false }];
    case 'PARTLY_ANALYZED':
      return [{ label: 'Continue analysis', start: true }, { label: 'View analysis', start: false }];
    case 'WAITING':
    case 'IN_PROGRESS':
      return [{ label: 'View analysis', start: false }];
    default:
      return [{ label: 'Analyze', start: true }];
  }
}

/** Who played, the opening, and when and how long: three groups, the players leading. */
function GameFacts({ game }: { game: GameSummary }) {
  const facts = [game.playedAt && formatPlayedDate(game.playedAt), game.moveCount != null && `${game.moveCount} moves`].filter(Boolean).join(' · ');
  return (
    <>
      <p className={CARD_LEAD}>{game.whiteUsername} vs {game.blackUsername}</p>
      {game.openingName && (
        <p className="flex items-start gap-1.5 text-body text-on-surface-variant">
          <BookOpen aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          {game.openingName}
        </p>
      )}
      {facts && (
        <p data-mono className="flex items-center gap-1.5">
          <CalendarDays aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-primary" />
          {facts}
        </p>
      )}
    </>
  );
}

function GameCard({ game, username, onAnalyze, onView }: {
  game: GameSummary;
  username?: string;
  onAnalyze: (game: GameSummary) => void;
  onView: (game: GameSummary) => void;
}) {
  const fen = useMemo(() => finalPosition(game.pgn), [game.pgn]);
  const url = buildExactPlyChessComUrl(game.platformGameId, 0, game.timeControl) ?? buildExternalGameUrl(game.platformGameId);
  const actions = actionsOf(game);
  const speed = resolveGameTimeControl(game.timeControl);
  const running = isGameAnalysisRunning(game.analysisStatus);
  return (
    // A waiting or running game also opens from anywhere on its card.
    <div
      data-testid="game-card"
      className={running ? 'cursor-pointer' : undefined}
      onClick={(event) => {
        if (running && !(event.target as HTMLElement).closest('a, button')) onView(game);
      }}
    >
      <BoardCard
        fen={fen}
        orientation={username && game.blackUsername?.toLowerCase() === username.toLowerCase() ? 'BLACK' : 'WHITE'}
        badge={TIME_CONTROL_CHIPS.find((chip) => chip.category === speed)?.label ?? speed}
        headline={game.result ? titleCase(game.result) : undefined}
        headlineClass={RESULT_TONE[game.result?.toLowerCase() ?? ''] ?? undefined}
        actions={
          <>
            {actions.map((action, index) => (
              <button
                key={action.label}
                type="button"
                className={index === 0 ? CARD_PRIMARY_BUTTON : CARD_BUTTON}
                onClick={() => (action.start ? onAnalyze(game) : onView(game))}
              >
                {action.label}
              </button>
            ))}
            {url && (
              <a className={CARD_LINK} href={url} target="_blank" rel="noopener noreferrer">View game</a>
            )}
          </>
        }
      >
        <GameFacts game={game} />
        <CardStatus tone={STATUS_TONE[game.analysisStatus ?? 'NOT_ANALYZED']}>{gameCardStatus(game)}</CardStatus>
      </BoardCard>
    </div>
  );
}

/** The loaded pages of one account's games, newest first, re-read while any analysis in them waits or runs. */
function useGames(accountId: string | undefined, guestUsername: string | undefined) {
  const fetchPage = useCallback(
    async (page: number) => {
      const response = await fetchGames({
        ...(accountId ? { accountId } : { username: guestUsername, token: readAnalysisToken(guestUsername) }),
        page,
        size: GAMES_PAGE_SIZE,
      });
      return { rows: response.content, hasMore: response.content.length === GAMES_PAGE_SIZE };
    },
    [accountId, guestUsername]
  );
  const pages = usePagedList(accountId || guestUsername ? fetchPage : null, gameId);
  const running = pages.rows.some((game) => isGameAnalysisRunning(game.analysisStatus));
  const { refresh, rows } = pages;
  useEffect(() => {
    if (!running) return;
    // Rescheduled after each answer (`rows` changes), so one read is in flight at a time.
    const timer = setInterval(refresh, GAME_POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh, rows]);
  return pages;
}

const gameId = (game: GameSummary) => game.id;

export interface MyGamesListProps {
  accountId?: string;
  /** Set instead of `accountId` for a guest. */
  guestUsername?: string;
  /** The account's own name, for the side it played. */
  username?: string;
  /** The account's analysis is running, so a game analysis would wait behind it. */
  accountAnalysisRunning?: boolean;
  category: GameTimeControlCategory;
  onSelectCategory: (category: GameTimeControlCategory) => void;
  onOpen: (gameId: string, start: boolean) => void;
  /** "Analyze" was pressed: similar positions are found for this game at the level chosen now. */
  onAnalyzeRequested: (gameId: string) => void;
  onNavigateImport?: (timeControls?: string[]) => void;
}

export function MyGamesList(props: MyGamesListProps) {
  const { accountId, guestUsername, category, onSelectCategory, onNavigateImport } = props;
  const pages = useGames(accountId, guestUsername);
  const prefs = useSyncExternalStore(similarPrefsStore.subscribe, similarPrefsStore.getSnapshot, similarPrefsStore.getServerSnapshot);
  const [message, setMessage] = useState<string | null>(null);
  // The game the engine was too busy for, and how long the server asked to wait (F172).
  const [busyRetry, setBusyRetry] = useState<{ game: GameSummary; retryAfterMs: number } | null>(null);

  const busy = props.accountAnalysisRunning || pages.rows.some((game) => isGameAnalysisRunning(game.analysisStatus));
  // Rows a start answered "waiting" for, shown so until each is read again.
  const [queued, setQueued] = useState<GameSummary[]>([]);
  const anyQueued = pages.rows.some((game) => queued.includes(game));
  const { refresh } = pages;
  useEffect(() => {
    // The server's rows do not say "waiting" yet, so nothing else would read them again.
    if (!anyQueued) return;
    const timer = setInterval(refresh, GAME_POLL_MS);
    return () => clearInterval(timer);
  }, [anyQueued, refresh]);

  const analyze = async (game: GameSummary) => {
    setMessage(null);
    setBusyRetry(null);
    props.onAnalyzeRequested(game.id);
    // Behind a running analysis the game only waits, so the list stays and its card says so.
    if (!busy) return props.onOpen(game.id, true);
    try {
      const started = await startGame(game.id, guestUsername);
      if (started.retryAfterMs !== null) {
        setBusyRetry({ game, retryAfterMs: started.retryAfterMs });
      } else if (started.analysis.analysisStatus === 'WAITING') {
        setQueued((rows) => [...rows, game]);
      } else {
        pages.refresh();
      }
    } catch (error: unknown) {
      console.error('Error starting the game analysis:', error);
      setMessage(startFailureMessage(error));
    }
  };

  const shown = filterGamesByTimeControl(pages.rows, category);
  const label = TIME_CONTROL_CHIPS.find((chip) => chip.category === category)?.label ?? category;
  const filtered = category !== 'ALL';

  return (
    <div className="space-y-4">
      <SectionHeader
        title="My Games"
        description="Choose a game to study your mistakes."
        actions={
          onNavigateImport && pages.rows.length > 0 && (
            <button type="button" className={CARD_PRIMARY_BUTTON} onClick={() => onNavigateImport(getImportPresetForCategory(category))}>
              Import Games
            </button>
          )
        }
      />
      <div className="flex">
        <SegmentedControl
          label="Time-control filters"
          options={TIME_CONTROL_CHIPS.map((chip) => ({ value: chip.category, label: chip.label }))}
          value={category}
          onChange={onSelectCategory}
        />
      </div>
      <SimilarPrefsLine prefs={prefs} onChange={similarPrefsStore.set} />
      {message && <p role="alert" className="text-caption text-error">{message}</p>}
      {busyRetry && (
        <div className="flex flex-wrap items-center gap-3 text-caption">
          <p role="alert" className="text-error">The engine is busy. Try again in a few seconds.</p>
          <RetryAfter
            key={busyRetry.game.id}
            ms={busyRetry.retryAfterMs}
            // The list may have been read again since: retry with the row as it is now.
            onRetry={() => void analyze(pages.rows.find((row) => row.id === busyRetry.game.id) ?? busyRetry.game)}
          />
        </div>
      )}
      <BoardCardGrid
        loadingMessage="Loading games…"
        isLoading={pages.isLoading}
        failed={pages.failed}
        failureMessage="We couldn't load your games."
        onRetry={pages.reload}
        isEmpty={shown.length === 0}
        emptyMessage={filtered && pages.rows.length > 0 ? `No ${label} games found under active filter.` : 'No games yet.'}
        onClearFilters={filtered && pages.rows.length > 0 ? () => onSelectCategory('ALL') : undefined}
        emptyAction={
          onNavigateImport && {
            label: filtered && pages.rows.length > 0 ? `Import ${label} Games` : 'Import Games',
            onClick: () => onNavigateImport(getImportPresetForCategory(filtered && pages.rows.length > 0 ? category : 'ALL')),
          }
        }
        noun="games"
        autoLoad={false}
        hasMore={pages.hasMore}
        isLoadingMore={pages.isLoadingMore}
        loadMoreFailed={pages.loadMoreFailed}
        onLoadMore={pages.loadMore}
      >
        {shown.map((game) => (
          <GameCard
            key={game.id}
            game={queued.includes(game) ? { ...game, analysisStatus: 'WAITING' } : game}
            username={props.username}
            onAnalyze={() => void analyze(game)}
            onView={() => props.onOpen(game.id, false)}
          />
        ))}
      </BoardCardGrid>
    </div>
  );
}
