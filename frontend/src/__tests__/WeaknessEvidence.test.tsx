import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChessBoardArea } from '../components/ChessBoardArea';
import { PuzzleFeedbackPanel } from '../components/PuzzleFeedbackPanel';
import { WeaknessesList } from '../components/WeaknessesList';
import { RELOAD_WHILE_CHECKING_MS, useReloadOnChecks } from '../hooks/useReloadOnChecks';
import * as api from '../services/api';

vi.mock('react-chessboard', () => ({ Chessboard: () => <div /> }));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: { playSound: vi.fn(), playMoveSound: vi.fn(), isSoundEnabled: () => false },
}));
vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  fetchRecurringWeaknesses: vi.fn(),
  fetchClusterFreshness: vi.fn(),
  fetchActiveDiscoveryJob: vi.fn(),
  fetchSimilarityPreparation: vi.fn(),
  triggerRecurringDiscovery: vi.fn(),
  setPreparationDepth: vi.fn(),
  getRecurringDiscoveryJobStatus: vi.fn(),
  cancelRecurringDiscoveryJob: vi.fn(),
  getClusterPositions: vi.fn(),
  analyzePosition: vi.fn(),
  fetchPuzzles: vi.fn(),
}));

const FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const cluster = (patch: Partial<api.RecurringWeaknessResponse> = {}): api.RecurringWeaknessResponse => ({
  clusterId: 'c1', clusterType: 'STRUCTURAL', representativeFen: FEN, memberPositionCount: 20, totalOccurrences: 30,
  distinctGamesCount: 8, classification: 'RECURRING_WEAKNESS', mistakePositionCount: 12, playedWellPositionCount: 4,
  unevaluatedPositionCount: 4, pendingPositionCount: 0, mistakeGamesCount: 5, mistakePositionPercentage: 75,
  mistakeCount: 14, rates: null, evaluatedOccurrences: 20, unevaluatedOccurrences: 10,
  evalLossDistribution: {}, evalLossPercentages: { NO_CONCERN: 25, BLUNDER: 75 }, meanMistakeLoss: 1.2,
  criticality: 'BLUNDER', timeControlDecisionStats: [], playablePositionCount: 1,
  results: { wins: 1, draws: 0, losses: 1, scoreRate: 50 }, formatBreakdown: {}, ...patch,
});
const incomplete = cluster({ clusterId: 'c2', classification: 'EVALUATION_INCOMPLETE', pendingPositionCount: 6, mistakePositionCount: 1, criticality: null });
const thin = cluster({ clusterId: 'c3', classification: 'INSUFFICIENT_EVIDENCE', mistakePositionCount: 4, mistakeGamesCount: 1, criticality: null });

const job = (patch: Partial<api.RecurringDiscoveryJobResponse> = {}): api.RecurringDiscoveryJobResponse => ({
  jobId: 'job-1', accountId: 'a1', status: 'PROCESSING', progressPercent: 10, stage: 'CLUSTERING', createdAt: '', updatedAt: '',
  failedClusterTypes: [], finishedClusterTypes: [], currentClusterType: 'STRUCTURAL', ...patch,
});
const preparation = (patch: Partial<api.SimilarityPreparation> = {}): api.SimilarityPreparation => ({
  state: 'READY', preparedPositions: 10, totalPositions: 10, checkedPositions: 10, depth: 10, ...patch,
});
const type = (built: boolean): api.ClusterTypeFreshness => ({ built, completedAt: null, preparationDepth: built ? 10 : null, current: built });
const freshness = (patch: Partial<api.ClusterFreshnessResponse> = {}): api.ClusterFreshnessResponse => ({
  types: {}, built: true, completedAt: null, newGames: 0, interrupted: false, ...patch,
});

const open = () => render(<WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" onSelectPractice={vi.fn()} />);
const card = async (id: string) => {
  await screen.findByTestId('weakness-cluster-container');
  return document.querySelector<HTMLElement>(`[data-cluster-id="${id}"]`)!;
};

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  window.history.replaceState(null, '');
  vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster()]);
  vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness());
  vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(null);
  vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue(preparation());
});
afterEach(() => vi.useRealTimers());

describe('cards', () => {
  it('headlines a confirmed weakness by its mistake positions', async () => {
    open();
    const confirmed = within(await card('c1'));
    expect(confirmed.getByText('12 mistake positions')).toBeInTheDocument();
    expect(confirmed.getByText('Mistakes in 75% of the 16 positions checked, from 5 games')).toBeInTheDocument();
    expect(confirmed.getByText('16 of 20 positions checked; the engine could not score the moves in 4.')).toBeInTheDocument();
    expect(confirmed.getByRole('button', { name: 'Practice' })).toBeEnabled();
  });

  it('does not claim to be checking a group built from an earlier preparation', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([incomplete]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ types: { [incomplete.clusterType]: { ...type(true), current: false } } }));
    open();
    const pending = within(await card('c2'));
    expect(pending.getByText('6 positions not checked. Rebuild clusters to check them.')).toBeInTheDocument();
    expect(pending.queryByText(/Still checking/)).not.toBeInTheDocument();
  });

  it('keeps unconfirmed groups collapsed, neutral and without practice', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster(), incomplete, thin]);
    open();
    const toggle = await screen.findByRole('button', { name: 'Show 2 patterns' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getAllByTestId('weakness-cluster-card')).toHaveLength(1);
    fireEvent.click(toggle);

    const pending = within(await card('c2'));
    expect(pending.getByText('20 similar positions')).toBeInTheDocument();
    expect(pending.getByText('Still checking: 6 positions left')).toBeInTheDocument();
    expect(pending.getByText('1 mistake position so far')).toBeInTheDocument();
    const weak = await card('c3');
    expect(within(weak).getByText('Not enough evidence: 4 mistake positions in 1 game. A weakness needs 10 in 2 or more games.')).toBeInTheDocument();
    expect(weak.textContent).not.toContain('%');
    expect(within(weak).queryByRole('button', { name: 'Practice' })).not.toBeInTheDocument();
    expect(within(weak).getByRole('button', { name: 'See variations' })).toBeInTheDocument();
  });

  it('opens the other patterns when nothing is confirmed', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([thin]);
    open();
    expect(await screen.findByText('No confirmed weakness yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide 1 pattern' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('preparation and freshness', () => {
  it.each(['RUNNING', 'NOT_STARTED'] as const)('lets the build be asked for while preparation is %s', async (state) => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ built: false }));
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue(preparation({ state, preparedPositions: 3, checkedPositions: 0 }));
    open();
    expect(await screen.findByText('Preparing your positions: 3 of 10. You can press "Build clusters" now; it starts when this is done.')).toHaveAttribute('role', 'status');
    expect(screen.getByRole('button', { name: 'Build clusters' })).toBeEnabled();
  });

  it('shows the preparation again as soon as the depth is changed', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ built: false }));
    vi.mocked(api.setPreparationDepth).mockResolvedValue(preparation({ state: 'RUNNING', preparedPositions: 0, depth: 14 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Preparation depth: 10' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Depth' }), { target: { value: '14' } });
    vi.mocked(api.fetchSimilarityPreparation).mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Prepare again at depth 14' }));
    expect(await screen.findByText('Preparing your positions: 0 of 10. You can press "Build clusters" now; it starts when this is done.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build clusters' })).toBeEnabled();
  });

  it('says the played moves are still being checked, and lets the build start', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ built: false }));
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue(preparation({ checkedPositions: 4 }));
    open();
    expect(await screen.findByText('Checking the moves you played: 4 of 10 positions.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Build clusters' })).toBeEnabled();
  });

  it('says a waiting job starts by itself, in place of the preparation line, and can be cancelled', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([]);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ built: false }));
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue(preparation({ state: 'RUNNING', preparedPositions: 3 }));
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job({ stage: 'PREPARING' }));
    open();
    expect(await screen.findByText(/You can press "Build clusters" now; it starts when this is done\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Build clusters' }));
    expect(await screen.findByText('Waiting for your positions: 3 of 10. The build starts by itself when they are ready.')).toBeInTheDocument();
    expect(screen.queryByText(/^Preparing your positions/)).not.toBeInTheDocument();
    expect(screen.queryByText('Structural: Waiting')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel Discovery' })).toBeEnabled();
  });

  it.each([
    [{ STRUCTURAL: type(true), DYNAMIC: type(true) }, true, 'Your previous clusters are unchanged.', 'Rebuild clusters'],
    [{ STRUCTURAL: type(false), DYNAMIC: type(false) }, false, 'Nothing was built.', 'Build clusters'],
  ])('warns of an interrupted build and offers it again (built: %#)', async (types, built, message, label) => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue(built ? [cluster()] : []);
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ types, built, interrupted: true, newGames: built ? 2 : null }));
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job({ status: 'COMPLETED' }));
    open();
    expect(await screen.findByText(`The last build was interrupted. ${message}`)).toBeInTheDocument();
    if (built) expect(screen.getByText('2 new games since these clusters were built.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(api.triggerRecurringDiscovery).toHaveBeenCalledWith({ accountId: 'a1', ...(built ? { rebuild: true } : {}) }));
  });
});

it('does not call games new when the clusters are from before the build recorded them all', async () => {
  const upgraded = { ...type(true), preparationDepth: null, current: false };
  vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster()]);
  vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ types: { STRUCTURAL: upgraded, DYNAMIC: upgraded }, built: true, newGames: 40 }));
  open();
  expect(await screen.findByText('These clusters do not include all your games.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Rebuild clusters' })).toBeEnabled();
});

describe('a running build', () => {
  it('states each type, shows finished clusters at once and says what a cancel had replaced', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const replaced = job({ finishedClusterTypes: ['STRUCTURAL'], currentClusterType: 'DYNAMIC' });
    vi.mocked(api.triggerRecurringDiscovery).mockResolvedValue(job());
    vi.mocked(api.getRecurringDiscoveryJobStatus).mockResolvedValue(replaced);
    vi.mocked(api.cancelRecurringDiscoveryJob).mockResolvedValue({ ...replaced, status: 'CANCELLED' });
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue(freshness({ newGames: 1 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Rebuild clusters' }));
    expect(await screen.findByText('Structural: Building')).toBeInTheDocument();
    expect(screen.getByText('Dynamic: Waiting')).toBeInTheDocument();
    expect(screen.queryByText(/^\d+%$/)).not.toBeInTheDocument();
    expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(1600));
    expect(screen.getByText('Structural: Ready')).toBeInTheDocument();
    expect(screen.getByText('Dynamic: Building')).toBeInTheDocument();
    expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2);
    // Another poll with nothing new reads nothing.
    await act(() => vi.advanceTimersByTimeAsync(1600));
    expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Discovery' }));
    expect(await screen.findByText('Cancelled. Structural clusters were already updated.')).toBeInTheDocument();
  });

  it('says a failed type kept its previous clusters', async () => {
    vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(job({ failedClusterTypes: ['STRUCTURAL'], currentClusterType: 'DYNAMIC' }));
    open();
    expect(await screen.findByText('Structural: Failed: previous clusters kept')).toBeInTheDocument();
  });
});

describe('reloading while moves are checked', () => {
  it('reads the list again at most every 30 s while something waits, and once checking finishes', () => {
    vi.useFakeTimers();
    const reload = vi.fn();
    const checking = (checkedPositions: number) => preparation({ checkedPositions });
    const { rerender } = renderHook(({ value }) => useReloadOnChecks(value, true, reload), { initialProps: { value: checking(1) } });
    rerender({ value: checking(2) });
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(RELOAD_WHILE_CHECKING_MS);
    rerender({ value: checking(3) });
    expect(reload).toHaveBeenCalledTimes(1);
    rerender({ value: checking(10) });
    expect(reload).toHaveBeenCalledTimes(2);
  });
});

const row = (patch: Partial<api.ClusterMemberPosition> = {}): api.ClusterMemberPosition => ({
  positionId: 'p1', fen: FEN, playerColor: 'WHITE', movePlayed: 'a3', mistakeSeverity: 'MISTAKE', decisionSeverity: 'UNKNOWN',
  gameId: 'g1', platformGameId: 'x', plyNumber: 1, moveNumber: 1, evaluatedOccurrenceCount: 1, mistakeOccurrenceCount: 1,
  representedPositionCount: 3, practisable: false, ...patch,
});
const page = (positions: api.ClusterMemberPosition[]): api.ClusterMemberPositionsResponse => ({
  page: 0, size: 100, totalElements: positions.length, totalPages: 1, hasNext: false, positions,
  mistakePositionCount: positions.length, playedWellPositionCount: 4, unevaluatedPositionCount: 0,
});
const variations = async () => {
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));
  return within(await screen.findByRole('dialog'));
};

describe('practising a weakness that has no engine answer yet', () => {
  const press = async (onSelectPractice = vi.fn()) => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster({ playablePositionCount: 0 })]);
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row(), row({ positionId: 'p2' })]));
    render(<WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" onSelectPractice={onSelectPractice} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Practice' }));
    return onSelectPractice;
  };
  const puzzle = { puzzleId: 'p1', fen: FEN } as Awaited<ReturnType<typeof api.fetchPuzzles>>[number];

  it('analyses its costliest mistakes, then opens the confirmed ones', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([puzzle]);
    let finish = () => {};
    vi.mocked(api.analyzePosition).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValue(undefined);
    const opened = await press();
    expect(await screen.findByRole('button', { name: 'Analysing your mistakes...' })).toBeDisabled();
    await act(async () => finish());
    await waitFor(() => expect(opened).toHaveBeenCalledWith(puzzle, [puzzle], expect.anything()));
    expect(vi.mocked(api.analyzePosition).mock.calls).toEqual([['p1', 'a1'], ['p2', 'a1']]);
    expect(api.getClusterPositions).toHaveBeenCalledWith('c1', { accountId: 'a1', size: 5 });
  });

  it('opens what it has when a later analysis fails', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([puzzle]);
    vi.mocked(api.analyzePosition).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('busy'));
    const opened = await press();
    await waitFor(() => expect(opened).toHaveBeenCalled());
  });

  it('fills up a weakness that has too few puzzles, leaving its answered ones alone', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster({ playablePositionCount: 1 })]);
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row({ practisable: true }), row({ positionId: 'p2' })]));
    vi.mocked(api.fetchPuzzles).mockResolvedValueOnce([puzzle]);
    vi.mocked(api.analyzePosition).mockRejectedValue(new Error('busy'));
    const opened = vi.fn();
    render(<WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" onSelectPractice={opened} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Practice' }));
    await waitFor(() => expect(opened).toHaveBeenCalled());
    expect(vi.mocked(api.analyzePosition).mock.calls).toEqual([['p2', 'a1']]);
  });

  it('lets another weakness replace it, and stops analysing for the first', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster({ playablePositionCount: 0 }), cluster({ clusterId: 'c9', playablePositionCount: 5 })]);
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row(), row({ positionId: 'p2' })]));
    vi.mocked(api.fetchPuzzles).mockResolvedValue([puzzle]);
    let finish = () => {};
    vi.mocked(api.analyzePosition).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const opened = vi.fn();
    render(<WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" onSelectPractice={opened} />);
    const [first, second] = await screen.findAllByRole('button', { name: 'Practice' });
    await act(async () => fireEvent.click(first));
    await act(async () => fireEvent.click(second));
    expect(opened).toHaveBeenCalledWith(puzzle, [puzzle], expect.objectContaining({ practisedClusterId: 'c9' }));
    await act(async () => finish());
    expect(api.analyzePosition).toHaveBeenCalledTimes(1);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('says why when the engine is busy, and when no mistake is confirmed', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.analyzePosition).mockRejectedValueOnce(new Error('The engine is busy. Try again in a few seconds.')).mockResolvedValue(undefined);
    const opened = await press();
    expect(await screen.findByText('The engine is busy. Try again in a few seconds.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Practice' }));
    expect(await screen.findByText(/The analysis for practice did not confirm its costliest mistakes/)).toBeInTheDocument();
    expect(opened).not.toHaveBeenCalled();
  });

  it('says that the weakness is no longer one when the analysis leaves too few mistakes', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.analyzePosition).mockImplementation(async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster({ classification: 'INSUFFICIENT_EVIDENCE', mistakePositionCount: 9 })]);
    });
    await press();
    expect(await screen.findByText(/Too few are left to call it a weakness/)).toBeInTheDocument();
    expect(screen.queryByText(/did not confirm its costliest mistakes/)).not.toBeInTheDocument();
  });

  it('says that the weakness moved once the Library can be read again, in place of the older reason', async () => {
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.analyzePosition).mockImplementation(async () => {
      vi.mocked(api.fetchRecurringWeaknesses).mockRejectedValueOnce(new Error('HTTP 500'))
        .mockResolvedValue([cluster({ classification: 'INSUFFICIENT_EVIDENCE', mistakePositionCount: 9 })]);
    });
    vi.mocked(api.analyzePosition).mockResolvedValueOnce(undefined);
    await press();
    expect(await screen.findByText(/did not confirm its costliest mistakes/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/^Structural weakness 1: .*Too few are left to call it a weakness/)).toBeInTheDocument();
    expect(screen.queryByText(/did not confirm its costliest mistakes/)).not.toBeInTheDocument();
  });

  it('says on the way back from practice that the weakness has a new number', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([cluster({ clusterId: 'c9' }), cluster()]);
    render(
      <WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" onSelectPractice={vi.fn()} practisedClusterId="c1"
        practisedNames={{ c1: 'Structural weakness 1', c9: 'Structural weakness 2' }} />
    );
    expect(await screen.findByText('The mistakes that count have changed, so some weaknesses have a new number.')).toBeInTheDocument();
  });
});

describe('variations', () => {
  it('does not call a mistake withdrawn when costlier ones only pushed it past the pages read', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce(page([row()])).mockResolvedValue({ ...page([row({ positionId: 'p2' })]), totalElements: 30, hasNext: true });
    const dialog = await variations();
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    await waitFor(() => expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2));
    expect(dialog.queryByText(/no longer counts/)).not.toBeInTheDocument();
  });

  it('counts mistakes, what is hidden and the near-copies, and analyses before practice', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce(page([row()])).mockResolvedValue(page([row({ practisable: true })]));
    let finish = () => {};
    vi.mocked(api.analyzePosition).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const dialog = await variations();
    expect(dialog.getByText('Structural weakness 1: 12 mistake positions')).toBeInTheDocument();
    expect(dialog.getByText('Hidden: 4 played well, 4 the engine could not score.')).toBeInTheDocument();
    expect(await dialog.findByText('1 mistake in 1 checked game')).toBeInTheDocument();
    expect(dialog.getByText('Also stands for 2 near-identical positions from the same games.')).toBeInTheDocument();

    const button = dialog.getByRole('button', { name: 'Analyse to practise' });
    button.focus();
    fireEvent.click(button);
    expect(button).toHaveTextContent('Analysing...');
    await act(async () => finish());
    expect(await dialog.findByRole('button', { name: 'Practice position' })).toHaveFocus();
    expect(api.analyzePosition).toHaveBeenCalledWith('p1', 'a1');
  });

  it('says when the deeper analysis finds no mistake', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row()]));
    const dialog = await variations();
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    expect(await dialog.findByText('The analysis for practice did not confirm a mistake here, so there is nothing to practise.')).toBeInTheDocument();
  });

  it('says that a withdrawn mistake no longer counts, and reads the counts again', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce(page([row(), row({ positionId: 'p2' })])).mockResolvedValue({ ...page([row({ positionId: 'p2' })]), withdrawnPositionIds: ['p1'] });
    const dialog = await variations();
    fireEvent.click((await dialog.findAllByRole('button', { name: 'Analyse to practise' }))[0]);
    const notice = await dialog.findByText('Deeper analysis did not confirm that mistake, so it no longer counts.');
    expect(notice).toHaveFocus();
    expect(dialog.getAllByRole('button', { name: 'Analyse to practise' })).toHaveLength(1);
    await waitFor(() => expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2));
  });

  it('says so when a near-copy takes the withdrawn mistake\'s place on a page with more to come', async () => {
    const more = { totalElements: 30, hasNext: true };
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce({ ...page([row()]), ...more })
      .mockResolvedValue({ ...page([row({ positionId: 'p2' })]), ...more, withdrawnPositionIds: ['p1'] });
    const dialog = await variations();
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    expect(await dialog.findByText('Deeper analysis did not confirm that mistake, so it no longer counts.')).toBeInTheDocument();
  });

  it('says in the dialog that the analysis moved the weakness, and that others are renumbered', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row()]));
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValueOnce([cluster(), cluster({ clusterId: 'c9' })])
      .mockResolvedValue([cluster({ clusterId: 'c9' }), cluster({ classification: 'INSUFFICIENT_EVIDENCE' })]);
    open();
    fireEvent.click((await screen.findAllByRole('button', { name: 'See variations' }))[0]);
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    const notice = await dialog.findByText(/^Structural weakness 1: deeper analysis did not confirm some of its mistakes/);
    expect(notice).toHaveTextContent('so it moved to "Other patterns". The mistakes that count have changed, so some weaknesses have a new number.');
  });

  it('keeps the dialog open on a failed analysis', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row()]));
    vi.mocked(api.analyzePosition).mockRejectedValue(new Error('The engine is busy. Try again in a few seconds.'));
    const dialog = await variations();
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('The engine is busy.');
    expect(dialog.getByRole('button', { name: 'Analyse to practise' })).toBeInTheDocument();
  });

  it('reloads the library when a rebuild replaced the group during the analysis', async () => {
    vi.mocked(api.getClusterPositions).mockResolvedValueOnce(page([row()])).mockRejectedValueOnce(new Error('CLUSTER_SUPERSEDED'));
    const dialog = await variations();
    fireEvent.click(await dialog.findByRole('button', { name: 'Analyse to practise' }));
    await waitFor(() => expect(api.fetchRecurringWeaknesses).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('CLUSTER_SUPERSEDED')).not.toBeInTheDocument();
  });

  it('offers no practice in a pattern, and says when a group has no mistake', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([{ ...thin, mistakePositionCount: 0 }]);
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([]));
    const dialog = await variations();
    expect(dialog.getByText('Structural pattern: 0 mistake positions')).toBeInTheDocument();
    expect(await dialog.findByText('No mistakes found in this group.')).toBeInTheDocument();
  });

  it('shows no practice button on a pattern row', async () => {
    vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue([thin]);
    vi.mocked(api.getClusterPositions).mockResolvedValue(page([row({ practisable: true })]));
    const dialog = await variations();
    await dialog.findByText('1 mistake in 1 checked game');
    expect(dialog.queryByRole('button', { name: /practi[cs]e/i })).not.toBeInTheDocument();
  });
});

describe('practice', () => {
  it('reveals the piece, then the square, then on request the move, recording each', () => {
    const onHint = vi.fn();
    render(<ChessBoardArea initialFen={FEN} playerColor="WHITE" targetMove="e4" acceptableMoves={[]} movesPlayed={[]} onHint={onHint} onMoveAttempt={vi.fn()} />);
    const hint = screen.getByRole('button', { name: /Hint/ });
    fireEvent.click(hint);
    expect(screen.queryByRole('button', { name: 'Show move' })).not.toBeInTheDocument();
    fireEvent.click(hint);
    fireEvent.click(screen.getByRole('button', { name: 'Show move' }));
    expect(screen.getByText('Move: e4')).toHaveAttribute('role', 'status');
    expect(onHint).toHaveBeenCalledTimes(3);
  });

  it('does not name the answer after a repeated historical mistake', () => {
    render(
      <PuzzleFeedbackPanel
        puzzle={{ puzzleId: 'p', fen: FEN, playerColor: 'WHITE', targetMove: 'e4', openingTitle: 'x' } as never}
        feedback={{ status: 'HISTORICAL_MISTAKE', lastMove: 'a3', historicalInfo: { timesPlayed: 2, averageLoss: 1 } }}
      />
    );
    expect(screen.getByText(/Look for a better one\./)).toBeInTheDocument();
    expect(screen.queryByText('e4')).not.toBeInTheDocument();
  });
});

describe('analyzePosition', () => {
  it('posts with the CSRF header and explains a busy engine', async () => {
    const real = await vi.importActual<typeof api>('../services/api');
    document.cookie = 'XSRF-TOKEN=token';
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, status: 204 }).mockResolvedValue({ ok: false, status: 429 });
    vi.stubGlobal('fetch', fetchMock);
    await real.analyzePosition('p1', 'a1');
    expect(fetchMock.mock.calls[0][0]).toContain('/positions/p1/analysis?accountId=a1');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', headers: { 'X-XSRF-TOKEN': 'token' } });
    await expect(real.analyzePosition('p1', 'a1')).rejects.toThrow('The engine is busy.');
    vi.unstubAllGlobals();
  });
});
