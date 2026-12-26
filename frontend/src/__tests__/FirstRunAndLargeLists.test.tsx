import React from 'react';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { WeaknessesList } from '../components/WeaknessesList';
import { ImportGamesView } from '../components/ImportGamesView';
import { ProgressView } from '../components/ProgressView';
import { activeJobStore } from '../utils/browserStores';
import * as api from '../services/api';

// Dozens of real boards take longer than a test may on a slow machine.
vi.mock('react-chessboard', () => ({ Chessboard: () => <div /> }));
vi.mock('../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/api')>();
  return {
    ...actual,
    fetchRecurringWeaknesses: vi.fn(),
    fetchClusterFreshness: vi.fn(),
    fetchActiveDiscoveryJob: vi.fn(),
    fetchSimilarityPreparation: vi.fn(),
    getClusterPositions: vi.fn(),
    analyzePosition: vi.fn(),
    fetchClusterProgressRows: vi.fn(),
    fetchPracticedPositions: vi.fn(),
    startImportJob: vi.fn(),
    pollJobStatus: vi.fn(),
  };
});

const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
const cluster = (clusterId: string): api.RecurringWeaknessResponse => ({
  clusterId, clusterType: 'STRUCTURAL', representativeFen: FEN, memberPositionCount: 30, totalOccurrences: 30,
  distinctGamesCount: 14, classification: 'RECURRING_WEAKNESS', mistakePositionCount: 30, playedWellPositionCount: 0,
  unevaluatedPositionCount: 0, pendingPositionCount: 0, mistakeGamesCount: 2, mistakePositionPercentage: 100,
  mistakeCount: 30, rates: { inaccuracy: 10, mistake: 20, blunder: 25 }, meanMistakeLoss: 1.1,
  criticality: 'MISTAKE', playablePositionCount: 1, results: { wins: 2, draws: 1, losses: 1, scoreRate: 62.5 },
  evaluatedOccurrences: 30, unevaluatedOccurrences: 0, evalLossDistribution: {}, evalLossPercentages: {},
  timeControlDecisionStats: [], formatBreakdown: {},
});

const member = (index: number) => ({
  positionId: `p${index}`, fen: FEN, playerColor: 'WHITE', movePlayed: 'a3', evaluatedOccurrenceCount: 1,
  mistakeOccurrenceCount: 1, representedPositionCount: 1, practisable: true,
}) as api.ClusterMemberPosition;

const library = (clusters: api.RecurringWeaknessResponse[]) => {
  vi.mocked(api.fetchRecurringWeaknesses).mockResolvedValue(clusters);
  render(<WeaknessesList mode="library" accountId="a1" sessionStatus="authenticated" accountStatus="connected" onSelectPractice={vi.fn()} />);
};

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, ''); // an open dialog is a history entry
  vi.mocked(api.fetchClusterFreshness).mockResolvedValue({ built: true, completedAt: null, newGames: 0, types: {}, interrupted: false });
  vi.mocked(api.fetchActiveDiscoveryJob).mockResolvedValue(null);
  vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'READY', preparedPositions: 0, totalPositions: 0, checkedPositions: 0, depth: 10 });
});

describe('large lists of boards', () => {
  it('reads and draws variations a batch at a time, moving focus to the first new one', async () => {
    vi.mocked(api.getClusterPositions).mockImplementation(async (_, params) => {
      const page = params?.page ?? 0;
      const positions = Array.from({ length: page === 0 ? 24 : 6 }, (__, i) => member(page * 24 + i));
      return { page, size: 24, totalElements: 30, totalPages: 2, hasNext: page === 0, positions, mistakePositionCount: 30, playedWellPositionCount: 0, unevaluatedPositionCount: 0 };
    });
    library([cluster('c1')]);
    fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));
    const dialog = within(screen.getByRole('dialog'));

    expect(await dialog.findByText('Showing 24 of 30')).toBeInTheDocument();
    expect(dialog.getAllByRole('button', { name: 'Practice position' })).toHaveLength(24);
    expect(api.getClusterPositions).toHaveBeenCalledTimes(1);

    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Show more' })));
    expect(dialog.getAllByRole('button', { name: 'Practice position' })).toHaveLength(30);
    expect(document.activeElement).toHaveAttribute('data-variation-id', 'p24');
    expect(dialog.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('keeps an answer and the pages that arrive while the other is still loading', async () => {
    let analysed = false;
    vi.mocked(api.getClusterPositions).mockImplementation(async (_, params) => {
      const page = params?.page ?? 0;
      const positions = Array.from({ length: page === 0 ? 24 : 6 }, (__, i) => ({ ...member(page * 24 + i), practisable: analysed && page === 0 && i === 0 }));
      return { page, size: 24, totalElements: 30, totalPages: 2, hasNext: page === 0, positions, mistakePositionCount: 30, playedWellPositionCount: 0, unevaluatedPositionCount: 0 };
    });
    let finish = () => {};
    vi.mocked(api.analyzePosition).mockReturnValue(new Promise((resolve) => { finish = () => { analysed = true; resolve(); }; }));
    library([cluster('c1')]);
    fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click((await dialog.findAllByRole('button', { name: 'Analyse to practise' }))[0]);

    // "Show more" is pressed, and finishes, during the analysis.
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Show more' })));
    await act(async () => finish());
    expect(await dialog.findAllByRole('button', { name: 'Practice position' })).toHaveLength(1);
    expect(dialog.getAllByRole('button', { name: 'Analyse to practise' })).toHaveLength(29);
    expect(dialog.queryByText(/did not confirm a mistake here/)).not.toBeInTheDocument();
  });

  it('shows the newest read when an older "Show more" answers after it', async () => {
    let analysed = false;
    let releaseSlow = () => {};
    const slow = new Promise<void>((resolve) => { releaseSlow = resolve; });
    let secondPageReads = 0;
    vi.mocked(api.getClusterPositions).mockImplementation(async (_, params) => {
      const page = params?.page ?? 0;
      const practisable = analysed && page === 0;
      if (page === 1 && ++secondPageReads === 1) await slow;
      const positions = Array.from({ length: page === 0 ? 24 : 6 }, (__, i) => ({ ...member(page * 24 + i), practisable: practisable && i === 0 }));
      return { page, size: 24, totalElements: 30, totalPages: 2, hasNext: page === 0, positions, mistakePositionCount: 30, playedWellPositionCount: 0, unevaluatedPositionCount: 0 };
    });
    vi.mocked(api.analyzePosition).mockImplementation(async () => { analysed = true; });
    library([cluster('c1')]);
    fireEvent.click(await screen.findByRole('button', { name: 'See variations' }));
    const dialog = within(screen.getByRole('dialog'));
    const [first] = await dialog.findAllByRole('button', { name: 'Analyse to practise' });
    await act(async () => fireEvent.click(dialog.getByRole('button', { name: 'Show more' })));
    await act(async () => fireEvent.click(first));
    await act(async () => releaseSlow());
    expect(await dialog.findAllByRole('button', { name: 'Practice position' })).toHaveLength(1);
    expect(dialog.queryByText(/did not confirm a mistake here/)).not.toBeInTheDocument();
  });

  it('draws the Library cards a batch at a time', async () => {
    library(Array.from({ length: 26 }, (_, i) => cluster(`c${i}`)));
    expect(await screen.findAllByTestId('weakness-cluster-card')).toHaveLength(24);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getAllByTestId('weakness-cluster-card')).toHaveLength(26);
  });
});

describe('first build', () => {
  it('says what comes next, and that the build can be asked for during preparation', async () => {
    vi.mocked(api.fetchClusterFreshness).mockResolvedValue({ built: false, completedAt: null, newGames: 0, types: {}, interrupted: false });
    vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue({ state: 'RUNNING', preparedPositions: 3, totalPositions: 10, checkedPositions: 3, depth: 10 });
    library([]);
    expect(await screen.findByText(/^Next, press "Build clusters"/)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Build clusters' });
    expect(button).toBeEnabled();
    expect(screen.getByText('Preparing your positions: 3 of 10. You can press "Build clusters" now; it starts when this is done.')).toBeInTheDocument();
  });
});

describe('an import that found nothing', () => {
  it('names the speeds searched and searches the left-out ones too', async () => {
    activeJobStore.set({ jobId: 'j1', status: 'COMPLETED', gamesImported: 0, gamesSkipped: 0, gamesFound: 0, username: 'sample', timeControls: ['BLITZ', 'RAPID', 'CLASSICAL'] });
    vi.mocked(api.startImportJob).mockResolvedValue({ jobId: 'j2', status: 'QUEUED' });
    render(<ImportGamesView />);
    expect(screen.getByText(/No Rapid, Blitz or Classical games found for sample\. Bullet was not included\./)).toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Include Bullet and import again' })));
    expect(api.startImportJob).toHaveBeenCalledWith('sample', 'CHESS_COM', ['RAPID', 'BLITZ', 'CLASSICAL', 'BULLET'], 'BOTH', undefined, undefined);
    activeJobStore.set(null);
  });
});

describe('Progress', () => {
  it('draws practised positions as boards and says what would settle the trend', async () => {
    vi.mocked(api.fetchClusterProgressRows).mockResolvedValue([]);
    vi.mocked(api.fetchPracticedPositions).mockResolvedValue([{
      positionId: 'p1', playerColor: 'BLACK', fen: FEN, headlineBand: 'BLUNDER', rateBefore: 17, rateNow: null,
      trend: 'INSUFFICIENT_DATA', gamesBefore: 6, gamesAfter: 0,
    }]);
    const onNavigateTab = vi.fn();
    render(<ProgressView session={{ sessionStatus: 'authenticated', accountStatus: 'connected', connectedAccount: { id: 'a1' }, retryAccountLoad: vi.fn() }} onNavigateTab={onNavigateTab} onPractise={vi.fn()} />);

    expect(await screen.findByRole('img', { name: `Position ${FEN}` })).toBeInTheDocument();
    expect(screen.queryByText(FEN)).not.toBeInTheDocument();
    expect(screen.getByText('No games measured since you practised (5 needed).')).toBeInTheDocument();
    expect(screen.queryByText(/No solved puzzles yet/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Import' }));
    expect(onNavigateTab).toHaveBeenCalledWith('import');
  });
});
