import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import * as api from '../services/api';
import type { Puzzle } from '../types/puzzle';

vi.mock('../services/api', async () => ({
  ...await vi.importActual<typeof import('../services/api')>('../services/api'),
  fetchPuzzles: vi.fn(), fetchGames: vi.fn(), fetchClusterFreshness: vi.fn(),
  fetchPuzzleAttemptCount: vi.fn(), recordPuzzleEvent: vi.fn(), submitTrainingAttempt: vi.fn(), fetchPuzzleContinuation: vi.fn(),
  evaluateMove: vi.fn(),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(), soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true) },
}));
vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop: (move: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <button onClick={() => options.onPieceDrop({ sourceSquare: 'a2', targetSquare: 'a3' })}>Play a wrong move</button>
  ),
}));

const puzzle = (puzzleId: string, indexInWeakness: number): Puzzle => ({
  puzzleId, positionId: puzzleId, playerColor: 'WHITE', fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  targetMove: 'e4', openingTitle: puzzleId, acceptableMoves: [], movesPlayed: [], priority: 1, timesReached: 2, mistakeCount: 1,
  mistakeRate: 50,
  weakness: { clusterId: 'c1', clusterType: 'STRUCTURAL', rank: 1, criticality: 'MISTAKE', puzzleCount: 2, indexInWeakness, mistakePositionPercentage: 62, checkedPositionCount: 31 },
});
const QUEUE = [puzzle('first', 1), puzzle('second', 2)];
const board = () => screen.getByTestId('practice-board-area');
const games = (totalElements: number) => ({ content: [], totalElements, totalPages: 1, number: 0, size: 1 });
const built = (completedAt: string) => ({ built: true, completedAt, newGames: 0, types: {}, interrupted: false });

// One promise, as the app holds: a new one is a new session, which reads the queue again.
const sessionGate = Promise.resolve(true);
const view = (hidden = false) => (
  <PracticePuzzlesView
    hidden={hidden}
    sessionStatus="authenticated"
    sessionUserId="user-1"
    activeAccountId="acc-1"
    activeUsername="player"
    sessionGatePromise={sessionGate}
    sessionGateOpen
    onNavigateTab={vi.fn()}
  />
);
const next = async () => act(async () => { fireEvent.click(screen.getByTitle('Next Puzzle')); });

describe('the practice queue', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(api.fetchPuzzles).mockResolvedValue(QUEUE);
    vi.mocked(api.fetchGames).mockResolvedValue(games(3));
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-11-30T12:00:00Z'));
    vi.mocked(api.fetchPuzzleAttemptCount).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.recordPuzzleEvent).mockResolvedValue(undefined);
    vi.mocked(api.submitTrainingAttempt).mockImplementation(async (payload) => ({ ...payload, recordedAt: '2026-12-04T00:00:00Z' }));
    // The evaluation service rejects the wrong move the mock board plays (a3).
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: -90, evalLoss: 1.2, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    }));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('shows the load error with Retry when the games read fails', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.fetchGames).mockRejectedValueOnce(new Error('HTTP 500'));
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('No weaknesses to practise yet.')).toBeInTheDocument();
  });

  it("tells a guest the backend has no account for to import games, not that loading failed", async () => {
    vi.mocked(api.fetchPuzzles).mockRejectedValue(new Error('ACCOUNT_NOT_FOUND'));
    render(
      <PracticePuzzlesView
        sessionStatus="unauthenticated"
        activeUsername="never-imported"
        sessionGatePromise={Promise.resolve(false)}
        sessionGateOpen={false}
        onNavigateTab={vi.fn()}
      />
    );
    expect(await screen.findByText('Import your games to start practising.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('looks again when the tab is shown with nothing to practise', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([]);
    const shown = render(view());
    await screen.findByText('No weaknesses to practise yet.');
    shown.rerender(view(true));
    shown.rerender(view(false));
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
  });

  it('says that the caption describes the weakness, not the puzzle on the board', async () => {
    const [first] = QUEUE;
    const description = { phase: 'MIDDLEGAME', playerColor: 'WHITE', typicalMove: 20 } as const;
    vi.mocked(api.fetchPuzzles).mockResolvedValue([{ ...first, weakness: { ...first.weakness!, description } }]);
    render(view());
    expect(await screen.findByText('This weakness: Middlegame as White, around move 20')).toBeInTheDocument();
  });

  it('restarts from the top after the move that finds the clusters rebuilt, and drops the note on the next', async () => {
    render(view());
    await screen.findByText('Puzzle 1 of 2 · Structural weakness 1 · Mistake on average');
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-12-01T18:00:00Z'));
    await next();
    expect(await screen.findByText('Your weaknesses were rebuilt and renumbered.')).toBeInTheDocument();
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
    await next();
    expect(screen.queryByText('Your weaknesses were rebuilt and renumbered.')).not.toBeInTheDocument();
  });

  it('shows the rebuilt weaknesses on coming back to the tab, without a move first', async () => {
    const { rerender } = render(view());
    await screen.findByText('Puzzle 1 of 2 · Structural weakness 1 · Mistake on average');
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'second');
    rerender(view(true));
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-12-01T18:00:00Z'));
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle('after-rebuild', 1)]);
    rerender(view());
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'after-rebuild'));
    expect(screen.getByText('Your weaknesses were rebuilt and renumbered.')).toBeInTheDocument();
  });

  it('keeps the open puzzle on coming back to the tab when nothing was rebuilt', async () => {
    const { rerender } = render(view());
    await screen.findByText('Puzzle 1 of 2 · Structural weakness 1 · Mistake on average');
    await next();
    rerender(view(true));
    rerender(view());
    await act(async () => {});
    expect(board()).toHaveAttribute('data-puzzle-id', 'second');
    expect(api.fetchPuzzles).toHaveBeenCalledTimes(1);
  });

  it('notices a rebuild that replaced only one type before it was cancelled', async () => {
    const dynamic = { built: true, completedAt: '2026-11-30T12:00:00Z', preparationDepth: 10, current: true };
    const oneRebuilt = (completedAt: string) => ({
      ...built('2026-11-30T12:00:00Z'), types: { STRUCTURAL: { ...dynamic, completedAt }, DYNAMIC: dynamic },
    });
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(oneRebuilt('2026-11-30T12:00:00Z'));
    render(view());
    await screen.findByText('Puzzle 1 of 2 · Structural weakness 1 · Mistake on average');
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(oneRebuilt('2026-12-01T18:00:00Z'));
    await next();
    expect(await screen.findByText('Your weaknesses were rebuilt and renumbered.')).toBeInTheDocument();
  });

  it('resumes the saved place on the first queue only', async () => {
    localStorage.setItem('chessecho_puzzle_id', 'second c1');
    render(view());
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'second'));
    // The rebuild restarts the queue, from the top this time.
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(built('2026-12-01T18:00:00Z'));
    await next();
    await screen.findByText('Your weaknesses were rebuilt and renumbered.');
    await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
    expect(api.fetchPuzzles).toHaveBeenLastCalledWith('acc-1');
  });

  it("brings a puzzle back after its countdown reaches Time's up", async () => {
    render(view());
    await screen.findByTestId('practice-board-area');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    await act(async () => { vi.advanceTimersByTime(10); });
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    fireEvent.click(screen.getByRole('button', { name: 'Countdown' }));
    await act(async () => { vi.advanceTimersByTime(30_100); });
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'second');
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'first');
  });

  it('ends a queue opened on one weakness with Done, which a miss turns back into Next Puzzle', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const onReturnToTab = vi.fn();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="player"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen
        onNavigateTab={vi.fn()}
        onReturnToTab={onReturnToTab}
      />
    );
    await screen.findByTestId('practice-board-area');
    const only = puzzle('only', 1);
    act(() => actionsRef.current!.selectPracticeFromLibrary(only, [only], 'weaknesses', true));

    expect(screen.queryByRole('button', { name: /Weakness$/ })).not.toBeInTheDocument();
    expect(screen.getByTitle('Done')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
    await next();
    expect(board()).toHaveAttribute('data-puzzle-id', 'only');
    await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
    // The miss counts, and the solved or skipped second showing does not hide it.
    expect(onReturnToTab).toHaveBeenCalledWith('weaknesses', { clusterId: 'c1', solved: 0, missed: 1, total: 1 });
  });

  it('sums up a set opened from Progress, and starts it again fresh', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const onReturnToTab = vi.fn();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="player"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen
        onNavigateTab={vi.fn()}
        onReturnToTab={onReturnToTab}
      />
    );
    await screen.findByTestId('practice-board-area');
    const only = puzzle('only', 1);
    act(() => actionsRef.current!.selectPracticeFromLibrary(only, [only], 'progress', true));

    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
    await next();
    await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
    // Only the first answer counts: the retry is the same miss.
    expect(screen.getByRole('heading', { name: 'Structural weakness 1' })).toBeInTheDocument();
    expect(screen.getByText('You practised 1 of 1 puzzle.')).toBeInTheDocument();
    expect(screen.getByText('Solved first time: 0. Missed: 1.')).toBeInTheDocument();
    expect(screen.getByText('Missed puzzles come back sooner than ones you solve first time.')).toBeInTheDocument();
    expect(screen.queryByTestId('practice-board-area')).not.toBeInTheDocument();
    expect(onReturnToTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Practise again' }));
    expect(board()).toHaveAttribute('data-puzzle-id', 'only');
    // Nothing answered in the new pass: Done leaves at once.
    await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
    expect(onReturnToTab).toHaveBeenCalledWith('progress');
  });

  it('advertises Enter once the puzzle is solved', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    vi.mocked(api.evaluateMove).mockImplementation(async (fen, move) => ({
      fen, move, bestMove: move, bestEvalCp: 30, evalCp: 30, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true,
    }));
    render(view());
    await screen.findByTestId('practice-board-area');
    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'CORRECT'));
    expect(screen.getByText(/Prev Move/)).toHaveTextContent('↵ Next Puzzle');
  });

  it('sums up the whole queue on its finish screen, and advertises Enter only once it works', async () => {
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    render(view());
    await screen.findByTestId('practice-board-area');
    const footer = () => screen.getByText(/Prev Move/);
    expect(footer()).not.toHaveTextContent('Next Puzzle');
    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
    for (let guard = 0; guard < 5 && screen.queryByTitle('Next Puzzle'); guard++) await next();
    expect(await screen.findByText('You practised 1 of 2 puzzles.')).toBeInTheDocument();
    expect(screen.getByText('Solved first time: 0. Missed: 1.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start again' })); });
    await screen.findByTestId('practice-board-area');
    for (let guard = 0; guard < 5 && screen.queryByTitle('Next Puzzle'); guard++) await next();
    await screen.findByText("You've practised every weakness.");
    expect(screen.queryByText(/You practised/)).not.toBeInTheDocument();
  });

  it('keeps the Library puzzle as the saved place', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    render(
      <PracticePuzzlesView
        actionsRef={actionsRef}
        sessionStatus="authenticated"
        sessionUserId="user-1"
        activeAccountId="acc-1"
        activeUsername="player"
        sessionGatePromise={Promise.resolve(true)}
        sessionGateOpen
        onNavigateTab={vi.fn()}
      />
    );
    await screen.findByTestId('practice-board-area');
    const lib = puzzle('lib', 1);
    act(() => actionsRef.current!.selectPracticeFromLibrary(lib, [lib], 'weaknesses', true));
    await act(async () => {});
    expect(localStorage.getItem('chessecho_puzzle_id')).toBe('lib c1');
  });

  it('opens a drill again with Forward, at the puzzle and the result it was left at', async () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const show = (hidden = false) => (
      <PracticePuzzlesView
        hidden={hidden} actionsRef={actionsRef} sessionStatus="authenticated" sessionUserId="user-1"
        activeAccountId="acc-1" activeUsername="player" sessionGatePromise={sessionGate} sessionGateOpen onNavigateTab={vi.fn()}
      />
    );
    const { rerender } = render(show());
    await screen.findByTestId('practice-board-area');
    const travel = (state: unknown, hidden: boolean) => act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate', { state }));
      rerender(show(hidden));
    });
    const drill = [puzzle('third', 1), puzzle('fourth', 2)];
    await act(async () => actionsRef.current!.selectPracticeFromLibrary(drill[0], drill, 'weaknesses', true));
    const drillEntry = window.history.state;
    await next();
    fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
    await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));

    await travel(null, true);
    await travel(drillEntry, false);
    expect(board()).toHaveAttribute('data-puzzle-id', 'fourth');
    expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT');
    expect(screen.getByRole('button', { name: 'Back to Weakness Library' })).toBeInTheDocument();

    // Every drill left stays, not only the newest.
    const others = [puzzle('fifth', 3), puzzle('sixth', 4)];
    const entries = [];
    for (const other of others) {
      await act(async () => actionsRef.current!.selectPracticeFromLibrary(other, [other], 'weaknesses', true));
      entries.push(window.history.state);
    }
    await travel(null, true);
    await travel(drillEntry, false);
    expect(board()).toHaveAttribute('data-puzzle-id', 'fourth');
    await travel(entries[0], false);
    expect(board()).toHaveAttribute('data-puzzle-id', 'fifth');
  });

  describe('after a Library drill', () => {
    const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
    const app = (hidden = false) => (
      <PracticePuzzlesView
        hidden={hidden} actionsRef={actionsRef} sessionStatus="authenticated" sessionUserId="user-1"
        activeAccountId="acc-1" activeUsername="player" sessionGatePromise={sessionGate} sessionGateOpen onNavigateTab={vi.fn()}
      />
    );
    const other = (id: string, index: number) => {
      const item = puzzle(id, index);
      return { ...item, weakness: { ...item.weakness!, clusterId: 'c2', rank: 2 } };
    };
    const drill = [other('third', 1), other('fourth', 2)];
    /** Practises the drill's first puzzle, then leaves the tab and comes back through the header. */
    const drillThenReturn = async (during: () => Promise<void>) => {
      vi.mocked(api.fetchPuzzles).mockResolvedValue([...QUEUE, other('third', 1), other('fourth', 2)]);
      const { rerender } = render(app());
      await waitFor(() => expect(board()).toHaveAttribute('data-puzzle-id', 'first'));
      await act(async () => actionsRef.current!.selectPracticeFromLibrary(drill[0], drill, 'weaknesses', true));
      await during();
      await act(async () => rerender(app(true)));
      await act(async () => actionsRef.current!.showQueue());
      await act(async () => rerender(app()));
    };

    it('goes on from the drill that was left in the middle', async () => {
      await drillThenReturn(next);
      expect(board()).toHaveAttribute('data-puzzle-id', 'fourth');
      expect(screen.getByText(/^Puzzle 2 of 2 · Structural weakness 2/)).toBeInTheDocument();
    });

    it('still brings back a puzzle missed in the drill that was left', async () => {
      await drillThenReturn(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
        await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
        await next();
      });
      expect(board()).toHaveAttribute('data-puzzle-id', 'fourth');
      await next();
      expect(board()).toHaveAttribute('data-puzzle-id', 'third');
    });

    it('does not ask again for a puzzle missed in the drill and then solved there', async () => {
      vi.mocked(api.evaluateMove).mockImplementationOnce(async (fen, move) => ({
        fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: -90, evalLoss: 1.2, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
      })).mockImplementation(async (fen, move) => ({
        fen, move, bestMove: 'e4', bestEvalCp: 30, evalCp: 30, evalLoss: 0, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true,
      }));
      await drillThenReturn(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
        await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'INCORRECT'));
        await next();
        await next();
        expect(screen.getByText(/Again: you missed it/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Play a wrong move' }));
        await waitFor(() => expect(board()).toHaveAttribute('data-feedback-status', 'CORRECT'));
        await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
      });
      // The queue: first, second, third, fourth, and nothing waiting after it.
      for (const id of ['second', 'third', 'fourth']) {
        await next();
        expect(board()).toHaveAttribute('data-puzzle-id', id);
      }
      await next();
      expect(screen.getByText("You've practised every weakness.")).toBeInTheDocument();
    });

    it('keeps its own place once the drill is done', async () => {
      await drillThenReturn(async () => {
        await next();
        await act(async () => { fireEvent.click(screen.getByTitle('Done')); });
      });
      expect(board()).toHaveAttribute('data-puzzle-id', 'first');
    });
  });
});
