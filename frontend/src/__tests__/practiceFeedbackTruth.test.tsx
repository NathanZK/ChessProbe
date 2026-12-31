import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Chess } from 'chess.js';
import { PracticePuzzlesView, type PracticePuzzlesViewHandle } from '../components/PracticePuzzlesView';
import { PuzzleFeedbackPanel } from '../components/PuzzleFeedbackPanel';
import { moveNumberText } from '../components/GameAnalysisPliesList';
import * as api from '../services/api';
import { continuationService, moveEvaluationService } from '../services/continuationService';
import { buildMistakePracticePuzzle } from '../utils/gameAnalysisPuzzle';
import type { Puzzle } from '@/types/puzzle';

const DROPS: Array<[string, string]> = [['e1', 'g1'], ['e5', 'f7'], ['b1', 'c3'], ['c7', 'c5'], ['e1', 'e8']];

vi.mock('react-chessboard', () => ({
  Chessboard: ({ options }: { options: { onPieceDrop?: (args: { sourceSquare: string; targetSquare: string }) => boolean } }) => (
    <div>
      {DROPS.map(([from, to]) => (
        <button key={from + to} data-testid={`drop-${from}-${to}`} onClick={() => options.onPieceDrop?.({ sourceSquare: from, targetSquare: to })} />
      ))}
    </div>
  ),
}));
vi.mock('../services/soundService', () => ({
  playSound: vi.fn(),
  soundService: { playSound: vi.fn(), isSoundEnabled: vi.fn(() => true), toggleSound: vi.fn() },
}));
vi.mock('../services/api', async () => ({
  ...(await vi.importActual<typeof import('../services/api')>('../services/api')),
  fetchPuzzles: vi.fn(),
  fetchPuzzleContinuation: vi.fn(),
  evaluateMove: vi.fn(),
  fetchAttemptCountByFen: vi.fn(),
  submitTrainingAttempt: vi.fn(),
}));

/** The invented game of #1071: before 5. Nxf7. */
const BEFORE_NXF7 = 'r1b1kbnr/pppp1ppp/8/4N1q1/2BnP3/8/PPPP1PPP/RNBQK2R w KQkq - 0 5';
const ply: api.AnalyzedPly = {
  plyNumber: 9, movePlayed: 'Nxf7', playerColor: 'WHITE', preMoveFen: BEFORE_NXF7, bestMove: 'O-O',
  bestEvalCp: -65, evalCp: -722, evalLoss: 6.57, decisionTimeMs: null, decisionSeverity: null, weaknessSeverity: 'BLUNDER',
};
const analysis: api.GameAnalysisResponse = {
  gameId: 'g1', whiteUsername: 'a', blackUsername: 'b', analysisStatus: 'ANALYZED', plies: [ply],
};
const actionsRef = React.createRef<PracticePuzzlesViewHandle | null>();
const gate = Promise.resolve(true);
const drop = (move: string) => act(async () => { fireEvent.click(screen.getByTestId(`drop-${move}`)); });

async function practise(puzzle: Puzzle, onFindSimilar = vi.fn()) {
  render(
    <PracticePuzzlesView
      actionsRef={actionsRef} sessionStatus="authenticated" sessionUserId="user-1" activeAccountId="account-1"
      activeUsername="tester" sessionGatePromise={gate} sessionGateOpen onNavigateTab={vi.fn()} onFindSimilar={onFindSimilar}
    />,
  );
  await act(async () => { actionsRef.current?.selectPracticeFromLibrary(puzzle, [puzzle], 'game-analysis'); });
  return onFindSimilar;
}

describe('practice feedback tells the truth (#1071)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    continuationService.clear();
    moveEvaluationService.clear();
    vi.mocked(api.fetchPuzzles).mockResolvedValue([]);
    vi.mocked(api.fetchPuzzleContinuation).mockResolvedValue(null);
    vi.mocked(api.fetchAttemptCountByFen).mockResolvedValue({ solvedCount: 0, failedCount: 0 });
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: BEFORE_NXF7, move: 'Nc3', bestMove: 'O-O', bestEvalCp: -65, evalCp: -500, evalLoss: 4.35,
      maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
  });

  it('names a missed mate instead of a loss in pawns', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: BEFORE_NXF7, move: 'Nc3', bestMove: 'O-O', bestEvalCp: 9990, evalCp: 450, evalLoss: 8, maxEvalLoss: 0.8, threshold: 0.8, acceptable: false,
    });
    await practise(buildMistakePracticePuzzle(ply, analysis));
    await drop('b1-c3');
    expect(await screen.findByText(/It misses a forced mate\./)).toBeInTheDocument();
    expect(screen.queryByText(/It loses 8\.00 pawns/)).not.toBeInTheDocument();
  });

  it('names a mate the move from the game let go', async () => {
    const puzzle = buildMistakePracticePuzzle({ ...ply, bestEvalCp: null }, analysis);
    await practise({ ...puzzle, movesPlayed: [{ move: 'Nxf7', timesPlayed: 1, averageLoss: 8 }] });
    await drop('e5-f7');
    expect(await screen.findByText(/it misses a forced mate\. You have played it before/)).toBeInTheDocument();
    expect(screen.queryByText(/pawns worse/)).not.toBeInTheDocument();
  });

  it('names a mate in one even where the move from the game was charged little', async () => {
    const puzzle = buildMistakePracticePuzzle({ ...ply, bestEvalCp: null }, analysis);
    await practise({ ...puzzle, targetMove: 'Qh5#', movesPlayed: [{ move: 'Nxf7', timesPlayed: 1, averageLoss: 0.3 }] });
    await drop('e5-f7');
    // The move may mate as well, only later: a small loss never says that no mate was left.
    expect(await screen.findByText(/there was checkmate in one move\. You have played it before/)).toBeInTheDocument();
    expect(screen.queryByText(/misses a forced mate/)).not.toBeInTheDocument();
  });

  it('shows the mate the move leaves, and the result once the board is mate', async () => {
    vi.mocked(api.evaluateMove).mockResolvedValue({
      fen: BEFORE_NXF7, move: 'Nxf7', bestMove: 'O-O', bestEvalCp: 9980, evalCp: 9970, evalLoss: 0.1, maxEvalLoss: 0.8, threshold: 0.8, acceptable: true,
    });
    await practise(buildMistakePracticePuzzle({ ...ply, movePlayed: 'a3' }, analysis));
    await drop('e5-f7');
    expect(await screen.findByText('M2')).toBeInTheDocument();
  });

  it('shows the result on the bar once a move has mated', async () => {
    const fen = '6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1';
    await practise({ ...buildMistakePracticePuzzle(ply, analysis), fen, targetMove: 'Re8#', movesPlayed: [] });
    await drop('e1-e8');
    expect(await screen.findByText('1-0')).toBeInTheDocument();
  });

  it('explores from the rejected move, and puts board and bar back when exploration ends', async () => {
    await practise(buildMistakePracticePuzzle(ply, analysis));
    const fen = () => document.querySelector('[data-board-fen]')?.getAttribute('data-board-fen');
    await drop('b1-c3');
    await screen.findByText('Not the Recommended Move');
    expect(fen()).toBe(BEFORE_NXF7);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Explore this decision/ })); });
    const afterNc3 = new Chess(BEFORE_NXF7);
    afterNc3.move('Nc3');
    expect(fen()).toBe(afterNc3.fen());
    expect(api.fetchPuzzleContinuation).toHaveBeenCalledWith(afterNc3.fen(), 'ENGINE');
    expect(screen.getByTestId('eval-bar')).toHaveTextContent('-5.00');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Exit Exploration/ })); });
    expect(fen()).toBe(BEFORE_NXF7);
    expect(screen.getByTestId('eval-bar')).toHaveTextContent('-0.65');
  });

  it('keeps the bar on the position before the move through a wrong move, Try again and the best move', async () => {
    await practise(buildMistakePracticePuzzle(ply, analysis));
    const bar = () => screen.getByText('-0.65');
    expect(bar()).toBeInTheDocument();
    await drop('b1-c3');
    await screen.findByText('Not the Recommended Move');
    expect(bar()).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('retry-puzzle-button'));
    expect(bar()).toBeInTheDocument();
    await drop('e1-g1');
    await screen.findByText('You found it');
    expect(bar()).toBeInTheDocument();
    expect(screen.getByText('It counts as a miss because you missed it first.')).toBeInTheDocument();
  });

  it('takes the score for the side to move when Black is to move, and none for a mate', () => {
    const black = { ...ply, playerColor: 'BLACK' as const, preMoveFen: new Chess().fen().replace(' w ', ' b '), bestEvalCp: 40, evalCp: -300 };
    expect(buildMistakePracticePuzzle(black, analysis).evalCp).toBe(40);
    expect(buildMistakePracticePuzzle({ ...ply, bestEvalCp: null }, analysis).evalCp).toBeUndefined();
  });

  it('lowers the bar for a weaker accepted move by Black, and keeps its sign when exploring', async () => {
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const black = { ...ply, playerColor: 'BLACK' as const, preMoveFen: fen, bestMove: 'e5', bestEvalCp: 40 };
    await practise({ ...buildMistakePracticePuzzle(black, analysis), acceptableMoves: [{ move: 'e5', evalLoss: 0 }, { move: 'c5', evalLoss: 0.5 }] });
    expect(screen.getByTestId('eval-bar')).toHaveTextContent('-0.40');
    await drop('c7-c5');
    expect(screen.getByTestId('eval-bar')).toHaveTextContent('+0.10');
    fireEvent.click(screen.getByRole('button', { name: /Continue Exploration/ }));
    expect(screen.getByTestId('eval-bar')).toHaveTextContent('+0.10');
  });

  it('searches the puzzle position after a wrong move and after solving', async () => {
    const puzzle = buildMistakePracticePuzzle(ply, analysis);
    const search = await practise({ ...puzzle, movesPlayed: [{ move: 'Nxf7', timesPlayed: 1, averageLoss: 6.57 }] });
    await drop('e5-f7');
    await screen.findByText('You played this in your game');
    fireEvent.click(screen.getByRole('button', { name: 'Find similar positions' }));
    expect(search).toHaveBeenLastCalledWith(BEFORE_NXF7, 'g1');
  });

  it('searches the puzzle position, not the solved one, after a solve', async () => {
    const search = await practise(buildMistakePracticePuzzle(ply, analysis));
    await drop('e1-g1');
    await screen.findByText('Puzzle Solved! 🎉');
    fireEvent.click(screen.getByRole('button', { name: 'Find similar positions' }));
    expect(search).toHaveBeenLastCalledWith(BEFORE_NXF7, 'g1');
  });

  it('heads each puzzle with words that are true of it', () => {
    const { rerender } = render(<PuzzleFeedbackPanel puzzle={buildMistakePracticePuzzle(ply, analysis)} feedback={{ status: 'IDLE' }} />);
    expect(screen.getByText('Game mistake')).toBeInTheDocument();
    expect(screen.getByText('Find White\'s best move or an acceptable alternative.')).toBeInTheDocument();
    const fine = buildMistakePracticePuzzle({ ...ply, evalLoss: 0.1 }, analysis);
    rerender(<PuzzleFeedbackPanel puzzle={fine} feedback={{ status: 'IDLE' }} />);
    expect(screen.getByText('Game position')).toBeInTheDocument();
    rerender(<PuzzleFeedbackPanel puzzle={{ ...fine, eyebrow: undefined }} feedback={{ status: 'IDLE' }} />);
    expect(screen.getByText('Practice position')).toBeInTheDocument();
    expect(moveNumberText(ply)).toBe('Move 5.');
    expect(moveNumberText({ plyNumber: 22, playerColor: 'BLACK' })).toBe('Move 11...');
  });

  it('says nothing about counting to a guest', () => {
    render(
      <PuzzleFeedbackPanel
        puzzle={buildMistakePracticePuzzle(ply, analysis)} countsAttempts={false}
        feedback={{ status: 'CORRECT', lastMove: 'O-O', missReason: 'time' }}
      />,
    );
    expect(screen.getByText('Time was up.')).toBeInTheDocument();
    expect(screen.queryByText(/counts as a miss|Puzzle Solved/)).toBeNull();
  });
});
