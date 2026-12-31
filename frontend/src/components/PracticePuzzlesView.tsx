'use client';

import React, { useState, useSyncExternalStore } from 'react';
import { Chess } from 'chess.js';
import { Download, Target, Trophy, type LucideIcon } from 'lucide-react';
import type { TabType } from '@/components/Header';
import { TAB_NAMES } from '@/utils/tabNames';
import type { PositionExplorationStart } from '@/components/ExplorePositionModal';
import { PracticeWorkspace } from './PracticeWorkspace';
import type { DrillResult } from './PracticeResult';
import { AccountNeeded } from './BoardCardGrid';
import { NOTICE_PANEL, NOTICE_PRIMARY_BUTTON } from './StatusBanner';
import { EvalBar } from '@/components/EvalBar';
import { ChessBoardArea, type ChessBoardHistorySnapshot } from '@/components/ChessBoardArea';
import { NotationExchangeUI } from '@/components/NotationExchangeUI';
import { ArrowLeft } from 'lucide-react';
import { useBlindfoldSession } from '@/hooks/useBlindfoldSession';
import { usePuzzleAttemptCount, type AnswerAttempt, type PuzzleAttemptContext } from '@/hooks/usePuzzleAttemptCount';
import { useDocumentHidden, usePracticeTimer, type TimerMode } from '@/hooks/usePracticeTimer';
import { forcedMoves, moversOwn, repliersOwn, useForcingLine } from '@/hooks/useForcingLine';
import { PuzzleFeedbackPanel } from '@/components/PuzzleFeedbackPanel';
import { Puzzle, type LongDecisionContext, type SimilarPositionContext, isWeaknessBacked } from '@/types/puzzle';
import {
  fetchClusterFreshness,
  fetchGames,
  fetchPuzzles,
  fetchPuzzleContinuation,
  evaluateMove,
  toWhitePerspective,
  type SessionState,
  type LongDecisionOccurrence,
  type ExplorationPlayMode,
} from '@/services/api';
import { soundService } from '@/services/soundService';
import { useMistakeExplanation, type Mistake } from '@/hooks/useMistakeExplanation';
import { useLineExploration, type PuzzleFeedbackState } from '@/hooks/useLineExploration';
import { endedEval, gameEndingAt } from '@/utils/gameEnding';
import { isSeriousMistake, MATE_CP, mateIn, missesForcedMate } from '@/utils/moveJudgement';
import { carryOver, nextWeakness, previousWeakness, queueLabel, requeue, resumeIndex, runAt, settle, slotOf, weaknessName, weaknessSentence } from '@/utils/puzzleQueue';
import { summaryLines, withResult, type PassResults } from '@/utils/passSummary';
import { PUZZLE_TAG_NAMES } from '@/utils/severityNames';
import type { MistakeExplanation } from '@/services/api';
import { describeIdea } from '@/utils/mistakeIdea';
import { MistakeReply } from '@/components/MistakeReply';
import { evalAfterMove } from '@/utils/chessMove';
import { errorMessageOf } from '@/utils/errorMessage';
import { DEMO_MESSAGE, isDemo, reportDemoUnsupported } from '@/demo/demoMode';

export const FEEDBACK_DISMISSAL_MIN_DURATION_MS = 1500;
/** Where the queue was left, to come back to it after a reload. */
const PUZZLE_ID_KEY = 'chessecho_puzzle_id';
const ACCOUNT_NEEDED = 'Select a connected Chess.com account before recording this attempt.';

export type PracticePuzzlesViewHandle = {
  explorePosition: (position: PositionExplorationStart, originatingTab?: TabType) => boolean;
  exploreLongDecision: (occurrenceOrFen: LongDecisionOccurrence | string) => boolean;
  exploreSimilarPositions: (position: PositionExplorationStart, metadata?: SimilarPositionContext) => boolean;
  /** `scoped` marks `fullList` as one weakness's queue: no wrap, Done at the end, and a miss comes back. */
  selectPracticeFromLibrary: (puzzle: Puzzle, fullList?: Puzzle[], originatingTab?: TabType, scoped?: boolean) => void;
  /** Ends a practice another page started, so the Practice Puzzles tab shows its queue. */
  /** Goes on with the queue, on the way to `tab`. */
  showQueue: (tab?: TabType) => void;
  clearAccountUiState: () => void;
  invalidatePuzzleRequests: () => void;
};

export type PracticePuzzlesViewProps = {
  hidden?: boolean;
  actionsRef?: React.RefObject<PracticePuzzlesViewHandle | null>;
  sessionStatus: SessionState['status'];
  sessionUserId?: string;
  activeAccountId?: string;
  activeUsername?: string;
  sessionGatePromise: Promise<boolean>;
  sessionGateOpen: boolean;
  onNavigateTab: (tab: TabType) => void;
  /** Leaves practice for the page that opened it, with the result when one weakness's queue was finished. */
  onReturnToTab?: (tab: TabType, result?: DrillResult) => void;
  /** Opens Similar Positions for the position on the board, leaving out the game it came from. */
  onFindSimilar?: (fen: string, excludeGameId?: string) => void;
  /** A linked "Explore a position" to restore once, given only after the account has settled (F151). */
  restoredExploration?: { fen: string; from: TabType } | null;
};

/** One opened position. Its key is new every time the position is opened, which is what starts it over. */
type Opened = {
  key: string;
  puzzle: Puzzle;
  index: number;
  sanHistory?: string[];
  historyStartFen?: string;
};

/** Practice another page started. `opener` is the page it goes back to; `practiceKey` names its history entry. */
type OneOff = Opened & {
  practiceKey: string;
  opener: TabType | null;
  list: Puzzle[];
  scoped?: boolean;
  /** The list as opened, without the misses it has put back, and this pass through it. */
  original: Puzzle[];
  results: PassResults;
  /** The set has ended: its summary stands in place of the board. */
  done?: boolean;
  /** Opened from another position's exploration, which it goes back to; `null` is the queue's. */
  exploredFrom?: OneOff | null;
  /** Restored from the link: history may hold nothing to go back to, so the way back opens the page. */
  restored?: boolean;
};

/** The longest mate offered as a puzzle, in moves: the longest one ChessProbe explains. */
const MAX_PUNISH_MATE = 5;

const turnOf = (fen: string) => (fen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE');

/** The least pawns it stores as lost when a move lets a mate go. */
const MISSED_MATE_LOSS = 8;

const fenAfter = (fen: string, san: string): string | null => {
  try {
    const game = new Chess(fen);
    game.move(san);
    return game.fen();
  } catch {
    return null;
  }
};

const isLegalFen = (fen: string) => {
  try {
    new Chess(fen);
    return true;
  } catch {
    return false;
  }
};

/** A position that has no statistics of its own: everything beyond the board is added by the caller. */
export const singlePosition = (puzzleId: string, fen: string, extra: Partial<Puzzle>): Puzzle => ({
  puzzleId,
  fen,
  playerColor: turnOf(fen),
  targetMove: '',
  openingTitle: '',
  acceptableMoves: [],
  movesPlayed: [],
  priority: 0,
  timesReached: 0,
  mistakeCount: 0,
  mistakeRate: 0,
  ...extra,
});

const subscribeNever = () => () => {};

const WEAKNESS_BUTTON =
  'px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container hover:bg-surface-container-high text-caption text-on-surface cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed';

/** What the page says when there is no puzzle to show, and the ways on from it. */
function QueueMessage({ title, lines = [], icon: Icon, actions }: { title: string; lines?: string[]; icon: LucideIcon; actions: Array<[string, () => void]> }) {
  return (
    <div className={NOTICE_PANEL}>
      <div aria-hidden="true" className="mx-auto grid h-16 w-16 place-items-center rounded-xl border border-outline-variant bg-surface-container-lowest shadow-inner">
        <Icon className="h-7 w-7 text-on-surface-variant" />
      </div>
      <div>
        <h3 className="text-section font-bold text-on-surface">{title}</h3>
        {lines.map((line) => <p key={line} className="text-caption text-on-surface-variant mt-1">{line}</p>)}
      </div>
      <div className="flex justify-center gap-3">
        {actions.map(([label, onClick]) => (
          <button key={label} type="button" onClick={onClick} className={NOTICE_PRIMARY_BUTTON}>{label}</button>
        ))}
      </div>
    </div>
  );
}

type PracticeSessionProps = {
  opened: Opened;
  /** The user can see this position now: the clock runs and its keys work. */
  onScreen: boolean;
  /** Held back while the puzzle list reloads over it. */
  covered: boolean;
  /** Answers are refused until the account the position belongs to is loaded. */
  ready: boolean;
  backLabel: string | null;
  onBack: () => void;
  queueLabel: string | null;
  onPreviousPuzzle?: () => void;
  onNextPuzzle?: () => void;
  /** Prev / Next Weakness, in the Practice Puzzles queue only; an absent move is disabled. */
  weaknessNav?: { onPrevious?: () => void; onNext?: () => void };
  /** What Next Puzzle is called when it ends the queue. */
  nextLabel?: string;
  /** Shown under the practice panel. */
  sidebarExtra?: React.ReactNode;
  timerMode: TimerMode;
  timerAllowedMs: number;
  onTimerModeChange: (mode: TimerMode) => void;
  onTimerAllowedMsChange: (ms: number) => void;
  isBoardFlipped: boolean;
  onFlipBoard: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  /** Whether the signed-in user's answer to this position can be stored. */
  recordable: boolean;
  /** A miss here is put back into the queue being practised. */
  comesBack: boolean;
  attempts: ReturnType<typeof usePuzzleAttemptCount>;
  onAnswer: (attempt: AnswerAttempt, move?: { san: string; correct: boolean }) => void;
  onFindSimilar?: (fen: string) => void;
  /** Opens the position `move` led to, for the other side to mate from. */
  onPunish: (fen: string, move: string, mateIn: number) => void;
};

function PracticeSession({
  opened,
  onScreen,
  covered,
  ready,
  backLabel,
  onBack,
  queueLabel,
  onPreviousPuzzle,
  onNextPuzzle,
  weaknessNav,
  nextLabel,
  sidebarExtra,
  timerMode,
  timerAllowedMs,
  onTimerModeChange,
  onTimerAllowedMsChange,
  isBoardFlipped,
  onFlipBoard,
  soundEnabled,
  onToggleSound,
  recordable,
  comesBack,
  attempts,
  onAnswer,
  onFindSimilar,
  onPunish,
}: PracticeSessionProps) {
  const [puzzle, setPuzzle] = useState<Puzzle>(opened.puzzle);
  // Every evaluation held here is White's; the server scores for the side to move.
  // Null means nobody has scored the position: it is never replaced by a number (F220).
  const startEval = opened.puzzle.evalCp === undefined ? null : toWhitePerspective(opened.puzzle.evalCp, opened.puzzle.playerColor);
  const [currentEvalCp, setCurrentEvalCp] = useState<number>(startEval ?? 0);
  const [isEvalUnknown, setIsEvalUnknown] = useState<boolean>(startEval === null);
  /** What was shown for each position played to, by FEN: one press of Previous can pass over a position. */
  const [shownAt, setShownAt] = useState<Record<string, { evalCp: number | null; feedback: PuzzleFeedbackState }>>({});
  /** What the engine said of a first move, so playing that move again shows the same. */
  const judgedEvalsRef = React.useRef<Record<string, number>>({});
  const [feedback, setFeedback] = useState<PuzzleFeedbackState>({ status: 'IDLE' });
  const [currentBoardFen, setCurrentBoardFen] = useState<string>(opened.puzzle.fen);
  const [boardHistory, setBoardHistory] = useState<ChessBoardHistorySnapshot | null>(null);
  const [boardResetTrigger, setBoardResetTrigger] = useState<number>(0);
  const [boardKey, setBoardKey] = useState<number>(0);
  /** The position the user must answer from; it moves down a forcing line as they play it. */
  const [lineFen, setLineFen] = useState<string>(opened.puzzle.fen);
  /** A position the board is to move to: a forced reply, or a move entered blindfold. */
  const [followFen, setFollowFen] = useState<string | undefined>(undefined);
  const [isEvaluatingMove, setIsEvaluatingMove] = useState<boolean>(false);
  const [solved, setSolved] = useState<{
    feedback: PuzzleFeedbackState;
    solveMs: number | null;
    elapsedMs: number;
    expired: boolean;
  } | null>(null);
  /** The solved position is being played again: nothing about it is recorded. */
  const [replaying, setReplaying] = useState<boolean>(false);
  /** The last miss, kept through a retry: an idea that gives the answer away is said once the puzzle is solved. */
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const [takeBacks, setTakeBacks] = useState<number>(0);
  const [accountNeeded, setAccountNeeded] = useState<boolean>(false);
  // These stick until the position is opened again, whatever the timer is changed to afterwards.
  const hintedRef = React.useRef(false);
  const timeUpRef = React.useRef(false);
  /** A not-solved attempt has been recorded for this opening, and spaced repetition has been told of it. */
  const missedRef = React.useRef(false);
  const failedEventRef = React.useRef(false);
  const lineMoveRef = React.useRef<string | null>(null);
  const requestIdRef = React.useRef<number>(0);

  const showEval = (evalCp: number | null) => {
    setCurrentEvalCp(evalCp ?? 0);
    setIsEvalUnknown(evalCp === null);
  };

  const knownEval = (fen: string): number | null => shownAt[fen]?.evalCp ?? (fen === puzzle.fen ? startEval : null);

  const handleUpdateEval = React.useCallback((evalCp: number, isUnknown: boolean) => {
    setCurrentEvalCp(evalCp);
    setIsEvalUnknown(isUnknown);
  }, []);

  const requestBlindfoldMove = React.useCallback(async (fen: string) => {
    const response = await fetchPuzzleContinuation(fen, 'ENGINE');
    return response?.candidates[0]?.move ?? null;
  }, []);
  const blindfold = useBlindfoldSession(requestBlindfoldMove);
  const isBlindfoldActive = blindfold.state !== null;
  const [trackedBlindfoldFen, setTrackedBlindfoldFen] = useState<string | undefined>(undefined);
  if (trackedBlindfoldFen !== blindfold.state?.currentFen) {
    setTrackedBlindfoldFen(blindfold.state?.currentFen);
    if (blindfold.state) {
      setFollowFen(blindfold.state.currentFen);
      // Blindfold moves are not scored for the bar; the position it started from keeps its number.
      if (trackedBlindfoldFen) showEval(knownEval(blindfold.state.currentFen));
    }
  }

  const restartLine = (fen: string) => {
    requestIdRef.current += 1;
    setIsEvaluatingMove(false);
    setLineFen(fen);
    setFollowFen(undefined);
  };

  /** Puts the board back on the starting position, whether or not it is on screen right now. */
  const resetBoard = () => {
    setBoardResetTrigger((trigger) => trigger + 1);
    setBoardHistory(null);
  };

  const handleExitExploration = () => {
    blindfold.exit();
    setReplaying(false);
    setCurrentBoardFen(puzzle.fen);
    // Remount the board at the entry position. Without this it keeps the solved move in its history and the next
    // attempt is treated as a line continuation, so it is never evaluated (issue #779).
    setBoardHistory(null);
    setBoardKey((key) => key + 1);
    restartLine(puzzle.fen);
    setFeedback(solved?.feedback ?? { status: 'IDLE' });
    // The bar goes back with the board; it was following the explored line.
    showEval(startEval);
  };

  const lineExploration = useLineExploration({
    activePuzzle: puzzle,
    currentBoardFen,
    currentEvalCp,
    isEvalUnknown,
    knownEvals: shownAt,
    onUpdateEval: handleUpdateEval,
    onFeedbackChange: setFeedback,
    onExitExploration: handleExitExploration,
  });
  const isExploring = lineExploration.isExplorationActive;

  // This position's clock takes the chosen timer only while the position is on screen, so a choice made on another
  // position does not start a clock nobody is looking at.
  const [clock, setClock] = useState<{ mode: TimerMode; allowedMs: number } | null>(null);
  if (onScreen && (!clock || clock.mode !== timerMode || clock.allowedMs !== timerAllowedMs)) {
    setClock({ mode: timerMode, allowedMs: timerAllowedMs });
  }
  const allowedMs = clock?.allowedMs ?? timerAllowedMs;
  const chosenMode = clock ? clock.mode : timerMode;
  const timed = puzzle.typedIn ? null : chosenMode;
  const documentHidden = useDocumentHidden();
  const isEngineBusy =
    isEvaluatingMove ||
    lineExploration.continuation.loading ||
    lineExploration.isMoveEvaluationPending ||
    (blindfold.state !== null
      && (blindfold.state.currentTurn === 'CHESSPROBE' || blindfold.state.isLoading || Boolean(blindfold.state.isEvaluating)));

  const answer = (result: Omit<AnswerAttempt, 'mode' | 'allowedMs'>, move?: { san: string; correct: boolean }) => {
    setAccountNeeded(Boolean(timed) && !recordable);
    if (!result.solved) missedRef.current = true;
    onAnswer(
      {
        ...result,
        mode: timed ?? 'OFF',
        ...(timed === 'COUNTDOWN' ? { allowedMs } : {}),
        ...(hintedRef.current ? { hintUsed: true } : {}),
      },
      move,
    );
  };

  const timer = usePracticeTimer({
    mode: clock && !solved ? timed : null,
    allowedMs,
    running: onScreen && !documentHidden && !isEngineBusy && !isExploring,
    onExpire: (elapsedMs) => {
      if (timeUpRef.current) return;
      timeUpRef.current = true;
      answer({ solved: false, outcome: 'EXPIRED', elapsedMs });
    },
  });

  /** How the answer being given now is stored. A miss stays a miss, and a solve after one adds no second Failed. */
  const gradeAnswer = (
    correct: boolean,
    move: string,
  ): { solveMs: number | null; elapsedMs?: number; missReason?: PuzzleFeedbackState['missReason'] } => {
    // Only a replay answers a solved position again, and it is not recorded.
    if (solved) return { solveMs: null };
    const reading = timed ? timer.read() : null;
    // The allowance ran out before the clock's next tick: that miss is recorded first, as the tick would have.
    if (reading?.expired && !timeUpRef.current) {
      timeUpRef.current = true;
      answer({ solved: false, outcome: 'EXPIRED', elapsedMs: reading.elapsedMs });
    }
    const timeUp = timeUpRef.current || Boolean(reading?.expired);
    const counts = correct && !hintedRef.current && !timeUp && !missedRef.current;
    // Scheduling hears of every wrong move, of a solve, and of any other miss only once.
    const schedule = !correct || counts || !failedEventRef.current;
    const alreadyFailed = timeUp || (correct && missedRef.current);
    if (!counts) failedEventRef.current = true;
    // Read before `answer` marks this attempt itself as a miss.
    let missReason: PuzzleFeedbackState['missReason'];
    if (correct && !counts) {
      if (timeUp) missReason = 'time';
      else missReason = missedRef.current ? 'miss' : 'hint';
    }
    answer(
      {
        solved: counts,
        outcome: alreadyFailed ? 'CANCELLED' : 'SUBMITTED',
        ...(reading ? { elapsedMs: reading.elapsedMs } : {}),
      },
      schedule ? { san: lineMoveRef.current ?? move, correct: counts } : undefined,
    );
    return { solveMs: counts && reading ? reading.elapsedMs : null, elapsedMs: reading?.elapsedMs, missReason };
  };

  const remember = (fen: string | null, evalCp: number | null, nextFeedback: PuzzleFeedbackState) => {
    if (fen) setShownAt((prev) => ({ ...prev, [fen]: { evalCp, feedback: nextFeedback } }));
  };

  const solve = (fen: string | null, move: string, nextEval: number | null, evalLoss: number | undefined) => {
    const { solveMs, elapsedMs, missReason } = gradeAnswer(true, move);
    const nextFeedback: PuzzleFeedbackState = { status: 'CORRECT', lastMove: move, evalLoss, attemptElapsedMs: solveMs ?? undefined, missReason };
    setIsEvaluatingMove(false);
    setSolved((first) => first ?? { feedback: nextFeedback, solveMs, elapsedMs: elapsedMs ?? 0, expired: timeUpRef.current });
    setFeedback(nextFeedback);
    showEval(nextEval);
    remember(fen, nextEval, nextFeedback);
  };

  /**
   * An acceptable move: while the line still forces the user to move, only the reply is played for them. A position to
   * mate from goes on until the mate is on the board.
   */
  const advance = (from: string, move: string, nextEval: number | null, evalLoss?: number) => {
    lineMoveRef.current ??= move;
    const requestId = ++requestIdRef.current;
    const afterMove = fenAfter(from, move);
    setIsEvaluatingMove(true);
    setFeedback({ status: 'EVALUATING', lastMove: move });
    showEval(nextEval);
    const isOver = !!afterMove && gameEndingAt(afterMove) !== null;
    void (async () => {
      const response = afterMove && !isOver ? await fetchPuzzleContinuation(afterMove, 'ENGINE') : null;
      if (requestId !== requestIdRef.current) return;
      const reply = response?.candidates?.[0];
      const afterReply = reply && afterMove ? fenAfter(afterMove, reply.move) : null;
      if (puzzle.findMate && !isOver && !afterReply) {
        setIsEvaluatingMove(false);
        setFeedback({ status: 'EVALUATION_ERROR', lastMove: move, errorMessage: 'ChessProbe could not find the reply.', onRetry: () => advance(from, move, nextEval, evalLoss) });
        return;
      }
      if (!reply || !afterReply || (!puzzle.findMate && repliersOwn(forcedMoves(reply).length) === 0)) {
        solve(afterMove, lineMoveRef.current ?? move, nextEval, evalLoss);
        return;
      }
      setIsEvaluatingMove(false);
      setFollowFen(afterReply);
      setLineFen(afterReply);
      const keepGoing: PuzzleFeedbackState = { status: 'IDLE', lastMove: move, reply: reply.move };
      setFeedback(keepGoing);
      remember(afterReply, nextEval, keepGoing);
    })();
  };

  const miss = (from: string, nextFeedback: PuzzleFeedbackState) => {
    gradeAnswer(false, nextFeedback.lastMove ?? '');
    // The public demo has no engine to ask.
    if (!isDemo && nextFeedback.lastMove) {
      const answers = from === puzzle.fen ? [puzzle.targetMove, ...puzzle.acceptableMoves.map(({ move }) => move)] : [];
      setMistake({ fen: from, move: nextFeedback.lastMove, answers });
    }
    setFeedback(nextFeedback);
  };

  /** A move the position's stored data cannot judge: the evaluation service decides. */
  const judgeWithEngine = (from: string, move: string) => {
    const requestId = ++requestIdRef.current;
    const isFirst = from === puzzle.fen;
    const retry = () => judgeWithEngine(from, move);
    const fail = (errorMessage: string) => {
      setIsEvaluatingMove(false);
      showEval(null);
      // The demo's answer for a move it has no verdict for does not change on a retry.
      setFeedback({ status: 'EVALUATION_ERROR', lastMove: move, errorMessage, onRetry: errorMessage === DEMO_MESSAGE ? undefined : retry });
    };
    setIsEvaluatingMove(true);
    setFeedback({ status: 'EVALUATING', lastMove: move });
    void evaluateMove(from, move).then(
      (result) => {
        if (requestId !== requestIdRef.current) return;
        if (!result) {
          fail('Evaluation service returned an empty response.');
          return;
        }
        setIsEvaluatingMove(false);
        if (result.evalCp === null) {
          // Nothing to compare (a forced mate is on the board): the answer is not scored.
          const unscored: PuzzleFeedbackState = { status: 'UNSCORED', lastMove: move };
          if (isFirst) {
            resetBoard();
            showEval(startEval);
          } else {
            showEval(null);
            remember(fenAfter(from, move), null, unscored);
          }
          setFeedback(unscored);
          return;
        }
        const accepted = puzzle.findMate ? result.evalCp >= MATE_CP : result.acceptable;
        if (!accepted) {
          if (isFirst) {
            resetBoard();
            showEval(startEval);
          } else {
            // Later in a line the wrong move stays on the board, so the bar follows it.
            showEval(evalAfterMove(result.evalCp, from));
          }
          soundService.playSound('incorrect');
          const missed: PuzzleFeedbackState = {
            status: 'INCORRECT',
            lastMove: move,
            evalLoss: result.evalLoss,
            evalCp: evalAfterMove(result.evalCp, from),
            missedMate: missesForcedMate(result),
            historicalInfo: { timesPlayed: 1, averageLoss: result.evalLoss },
          };
          miss(from, missed);
          // The board keeps a later move, so Previous and Next need its verdict too.
          if (!isFirst) remember(fenAfter(from, move), evalAfterMove(result.evalCp, from), missed);
          return;
        }
        const isBest = move === result.bestMove;
        const nextEval = evalAfterMove(result.evalCp, from);
        if (isFirst) {
          judgedEvalsRef.current[move] = nextEval;
          setPuzzle((prev) => ({
            ...prev,
            targetMove: prev.targetMove || result.bestMove,
            acceptableMoves: [
              ...prev.acceptableMoves.filter((m) => m.move !== move),
              ...(isBest ? [] : [{ move, evalLoss: result.evalLoss }]),
            ],
          }));
        }
        soundService.playSound(isBest ? 'completion' : 'correct');
        advance(from, move, nextEval, result.evalLoss);
      },
      (error: unknown) => {
        if (requestId !== requestIdRef.current) return;
        fail(error instanceof Error ? error.message : 'Evaluation service network error');
      },
    );
  };

  /**
   * The evaluation after a move the position's own data knows about. Null where its loss is no difference of two scores:
   * with a mate, or while still winning by ten pawns, the loss is set by a rule (EvaluationLossPolicy); averaged over
   * several games, a mate let go is stored as eight or more.
   */
  const storedEval = (move: string, lossPawns: number | undefined): number | null => {
    const judged = judgedEvalsRef.current[move];
    if (judged !== undefined) return judged;
    if (move === puzzle.targetMove) return startEval;
    if (lossPawns === undefined || startEval === null || lossPawns >= MISSED_MATE_LOSS || Math.abs(startEval) >= 1000) return null;
    const lossCp = Math.round(lossPawns * 100);
    return puzzle.playerColor === 'BLACK' ? startEval + lossCp : startEval - lossCp;
  };

  const handleMoveAttempt = (
    moveSan: string,
    isCorrect: boolean,
    isHistoricalMistake: boolean,
    historicalInfo?: { timesPlayed: number; averageLoss: number },
    isInitialDecision: boolean = true
  ) => {
    // A move after a miss, or away from the position being asked, is free play: it is not an answer.
    if (!isInitialDecision && (feedback.status !== 'IDLE' || currentBoardFen !== lineFen)) {
      // Nobody scores it, so the bar stops showing the position before it.
      showEval(null);
      remember(fenAfter(currentBoardFen, moveSan), null, feedback);
      return;
    }
    const from = isInitialDecision ? puzzle.fen : lineFen;
    if (isInitialDecision) lineMoveRef.current = null;
    // Only moves the position's stored data knows are judged here; every other move goes to the evaluation service.
    if (from !== puzzle.fen || !puzzle.targetMove || (!isCorrect && !isHistoricalMistake)) {
      judgeWithEngine(from, moveSan);
      return;
    }
    const acceptable = puzzle.acceptableMoves.find((m) => m.move === moveSan);
    const lossPawns = acceptable?.evalLoss ?? (isHistoricalMistake ? historicalInfo?.averageLoss : undefined);
    const next = storedEval(moveSan, lossPawns);
    if (isCorrect) {
      advance(from, moveSan, next);
      return;
    }
    // A stored loss this large, on a position without a pawn score, is a mate the move let go.
    // A smaller one may still mate, only later, so beside a mate in one that mate is all that is certain.
    const missedMate = puzzle.targetMove.endsWith('#')
      ? 'in-one'
      : puzzle.evalCp === undefined && (lossPawns ?? 0) >= MISSED_MATE_LOSS;
    const nextFeedback: PuzzleFeedbackState = { status: 'HISTORICAL_MISTAKE', lastMove: moveSan, historicalInfo, missedMate };
    miss(from, nextFeedback);
    showEval(next);
    remember(fenAfter(from, moveSan), next, nextFeedback);
  };

  const showPosition = (fen: string) => {
    showEval(knownEval(fen));
    setFeedback(shownAt[fen]?.feedback ?? { status: 'IDLE' });
  };

  /**
   * The line goes on from `fen`, with what was said of it when it was last on the board.
   * Only a forced reply puts a new position on the line: one reached by free moves is not asked about.
   */
  const continueFrom = (fen: string) => {
    restartLine(shownAt[fen]?.feedback.reply ? fen : puzzle.fen);
    if (!isExploring) showPosition(fen);
  };

  /** Previous and Next Move: the board has already stepped to `fen`. */
  const handleBoardStep = (fen: string, step: -1 | 1) => {
    if (step < 0) lineExploration.handleUndo();
    else lineExploration.handleRedo();
    // Blindfold moves are no answer: only the position it plays from follows the board.
    if (blindfold.state) {
      blindfold.start(fen, puzzle.playerColor);
      // The verdict stays on screen, but a miss later in the line can only be explored where it was made.
      if (feedback.status === 'INCORRECT' && mistake && mistake.fen !== puzzle.fen) {
        setFeedback({ ...feedback, leftBehind: fen !== fenAfter(mistake.fen, mistake.move) });
      }
      return;
    }
    continueFrom(fen);
  };

  const handleBoardReset = () => {
    // Reset while exploring a solved position goes back to it.
    if (solved && !replaying) {
      lineExploration.handleExitExploration();
      return;
    }
    restartLine(puzzle.fen);
    lineMoveRef.current = null;
    lineExploration.resetExploration();
    showPosition(puzzle.fen);
  };

  // One retry path for every position: back to the decision position with nothing judged. The clock keeps running.
  const handleRetryPuzzle = () => {
    blindfold.exit();
    restartLine(puzzle.fen);
    lineMoveRef.current = null;
    resetBoard();
    setShownAt({});
    showEval(startEval);
    setFeedback({ status: 'IDLE' });
  };

  const handlePlayAgain = () => {
    handleRetryPuzzle();
    // A new board, so no hint stays revealed.
    setBoardKey((key) => key + 1);
    setReplaying(true);
  };

  const isMoveHeld = isExploring && isSeriousMistake(lineExploration.explorationFeedback?.type);

  const isBoardUnsettled =
    isEvaluatingMove ||
    lineExploration.continuation.loading ||
    !!lineExploration.requestedContinuationFen ||
    !!lineExploration.pendingContinuationCandidate ||
    !!lineExploration.alternativeContinuationToApply ||
    lineExploration.isMoveEvaluationPending;

  // The position after a miss the board has rolled back. Exploration and blindfold start there, to show why it fails.
  const missedFen = (feedback.status === 'INCORRECT' || feedback.status === 'HISTORICAL_MISTAKE')
    && currentBoardFen === puzzle.fen && (!mistake || mistake.fen === puzzle.fen) && feedback.lastMove ? fenAfter(puzzle.fen, feedback.lastMove) : null;

  const handleToggleBlindfold = () => {
    if (blindfold.state) {
      blindfold.exit();
      if (feedback.leftBehind) continueFrom(currentBoardFen);
    } else if (!isBoardUnsettled && !isMoveHeld) {
      blindfold.start(missedFen ?? currentBoardFen, puzzle.playerColor);
      // The board goes to the position after the miss, so the bar does not keep the number of the one before it.
      if (missedFen) showEval(knownEval(missedFen));
    }
  };

  const handleEnterExploration = (initialMode?: ExplorationPlayMode, decisionMove?: string) => {
    if (!missedFen || !decisionMove) {
      lineExploration.handleEnterExploration(initialMode, decisionMove);
      return;
    }
    const after = feedback.evalCp === undefined
      ? storedEval(decisionMove, feedback.historicalInfo?.averageLoss)
      : feedback.evalCp;
    setFollowFen(missedFen);
    lineExploration.handleEnterExploration(initialMode, decisionMove, missedFen, after ?? 0, after === null);
  };

  const explanation = useMistakeExplanation(mistake);
  const isMiss = (feedback.status === 'INCORRECT' || feedback.status === 'HISTORICAL_MISTAKE')
    && !isExploring && !isBlindfoldActive && feedback.lastMove === mistake?.move;
  const [shownReply, setShownReply] = useState<{ explanation: MistakeExplanation; moves: number } | null>(null);
  // Try again, Blindfold and the like end the showing; a later miss starts on the puzzle again.
  if (shownReply && !isMiss) setShownReply(null);
  const replyMoves = shownReply && shownReply.explanation === explanation ? shownReply.moves : null;
  const replyFen = mistake && isMiss && explanation && replyMoves !== null
    ? [mistake.move, ...explanation.reply.slice(0, replyMoves)].reduce<string | null>((fen, san) => fen && fenAfter(fen, san), mistake.fen)
    : null;
  const gameEnding = gameEndingAt(currentBoardFen);
  const ended = endedEval(currentBoardFen);
  const isUserTurn = turnOf(currentBoardFen) === puzzle.playerColor;
  const mode = lineExploration.explorationPlayMode;
  // vs ChessProbe asks the engine for the opponent's positions itself, through the reply.
  // The moves left are those from the position being asked, so free play away from it has none.
  const isOnLine = currentBoardFen === lineFen
    || (feedback.status !== 'IDLE' && !!feedback.lastMove && currentBoardFen === fenAfter(lineFen, feedback.lastMove));
  const countedFen = isExploring
    ? (mode === 'CHESSPROBE' && !isUserTurn ? null : currentBoardFen)
    : ((solved && !replaying) || feedback.status === 'CORRECT' || !isOnLine ? null : lineFen);
  const line = useForcingLine(covered ? null : countedFen);

  const exploredMove = lineExploration.explorationFeedback;
  // Two searches have to see the mate: the one that judged the move, and one of the position it left.
  const claimedMate = isMoveHeld && exploredMove?.mateAgainst ? currentBoardFen : null;
  const punishLine = useForcingLine(claimedMate);
  const punishMateIn = mateIn(punishLine?.[0]?.evalCp);
  const canPunish = !isDemo && punishMateIn !== null && punishMateIn <= MAX_PUNISH_MATE;

  const isCountingMoves = countedFen !== null && line === undefined && !isDemo;
  let movesLeft: string | null = null;
  if (line?.length) {
    const expected = !isExploring && lineFen === puzzle.fen ? puzzle.targetMove : '';
    const length = forcedMoves(line.find((candidate) => candidate.move === expected) ?? line[0]).length;
    let count = mode === 'BOTH_SIDES' && isExploring ? length : moversOwn(length);
    if (!isExploring) count = Math.max(1, count);
    // The engine's own distance to mate: a quiet move in the line would end the forcing count too early.
    if (puzzle.findMate && !isExploring && mateIn(line[0].evalCp)) count = mateIn(line[0].evalCp) ?? count;
    movesLeft = count === 0 ? '0 of 0 moves left' : `${count} ${count === 1 ? 'move' : 'moves'} left`;
  }

  let hintMove: string | undefined;
  if (!isBlindfoldActive && !isEvaluatingMove) {
    if (isExploring) {
      if (!isMoveHeld && (mode === 'BOTH_SIDES' || isUserTurn)) hintMove = line?.[0]?.move;
    } else if ((!solved || replaying) && currentBoardFen === lineFen) {
      hintMove = (lineFen === puzzle.fen ? puzzle.targetMove : '') || line?.[0]?.move;
    }
  }

  const handleHint = () => {
    if (!isExploring && !solved) hintedRef.current = true;
  };

  const flipRef = React.useRef(onFlipBoard);
  React.useLayoutEffect(() => {
    flipRef.current = onFlipBoard;
  });
  React.useEffect(() => {
    if (!onScreen || isBlindfoldActive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return;
      if (e.key === 'x' || e.key === 'X') flipRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onScreen, isBlindfoldActive]);

  if (covered || !onScreen) return null;

  const counts = attempts.state.status === 'loaded' ? attempts.state : null;
  const unstored = attempts.pending.some((pending) => !pending.attemptStored);
  const timerError = accountNeeded
    ? ACCOUNT_NEEDED
    : (timed && unstored ? 'Failed to record timing for this attempt.' : null);
  const boardOrientation: 'white' | 'black' =
    (puzzle.playerColor === 'WHITE') !== isBoardFlipped ? 'white' : 'black';
  const isSingleStep = isExploring && !isBlindfoldActive && mode !== 'CHESSPROBE';

  return (
    <PracticeWorkspace
      header={
        <>
          {/* The height of the Back button, so the board sits in one place whether there is one or not. */}
          <div className="flex flex-wrap items-center gap-2 min-h-8">
            {backLabel && (
              <button
                type="button"
                onClick={onBack}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-outline-variant bg-surface-container hover:bg-surface-container-high text-caption text-on-surface transition cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 text-primary" />
                <span>{`Back to ${backLabel}`}</span>
              </button>
            )}
            <div className="text-caption text-on-surface-variant flex items-center gap-1.5">
              <span>Training Workspace</span>
              {(isWeaknessBacked(puzzle) || puzzle.weakness) && (
                <>
                  <span>/</span>
                  <span className="text-primary font-semibold">Weakness Drill</span>
                </>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-caption text-outline">
            {(movesLeft || isCountingMoves) && (
              // The app's status badge (SectionHeader, Header), at heading size: a filled block read as a button (F226).
              <p
                data-testid="moves-left"
                aria-live="polite"
                className={`flex h-8 min-w-36 items-center justify-center whitespace-nowrap rounded-full border px-4 text-section font-bold ${movesLeft && !movesLeft.startsWith('0') ? 'border-primary/30 bg-primary/10 text-primary' : 'border-outline-variant bg-surface-container text-on-surface-variant'}`}
              >
                {movesLeft ?? 'Counting…'}
              </p>
            )}
            {weaknessNav && (
              <>
                <button type="button" className={WEAKNESS_BUTTON} disabled={!weaknessNav.onPrevious} onClick={weaknessNav.onPrevious}>Prev Weakness</button>
                <button type="button" className={WEAKNESS_BUTTON} disabled={!weaknessNav.onNext} onClick={weaknessNav.onNext}>Next Weakness</button>
              </>
            )}
            {queueLabel && (
              // Two caption lines are as tall as the Back button, so tags do not move the board.
              <div className="flex flex-col items-end leading-4">
                <span className="text-primary font-bold">{queueLabel}</span>
                {(weaknessSentence(puzzle.weakness?.description) || (puzzle.tags && puzzle.tags.length > 0)) && (
                  <span className="flex gap-2 text-on-surface-variant">
                    {weaknessSentence(puzzle.weakness?.description) && <span>{`This weakness: ${weaknessSentence(puzzle.weakness?.description)}`}</span>}
                    {puzzle.tags?.map((tag) => <span key={tag}>{PUZZLE_TAG_NAMES[tag]}</span>)}
                  </span>
                )}
              </div>
            )}
          </div>
        </>
      }
      evalBar={
        <EvalBar
          evalCp={ended ?? currentEvalCp}
          isUnknown={ended === null && isEvalUnknown}
        />
      }
      boardAttributes={{
        'data-puzzle-id': puzzle.puzzleId,
        'data-puzzle-source': puzzle.source,
        'data-target-move': puzzle.targetMove,
        'data-board-fen': currentBoardFen,
        'data-feedback-status': feedback.status,
      }}
      sidebar={
        <>
          {blindfold.state && (
            <NotationExchangeUI state={blindfold.state} onPlayerMove={blindfold.submitPlayerMove} />
          )}
          <PuzzleFeedbackPanel
            puzzle={puzzle}
            feedback={feedback}
            comesBack={comesBack}
            countsAttempts={recordable}
            missed={mistake && explanation?.idea?.revealsBestMove ? describeIdea(explanation.idea, mistake.move) : undefined}
            mistakeReply={mistake && isMiss && (
              <MistakeReply
                move={mistake.move}
                explanation={explanation}
                shown={replyMoves}
                onShow={(moves) => setShownReply(explanation && moves !== null ? { explanation, moves } : null)}
              />
            )}
            onPreviousPuzzle={onPreviousPuzzle}
            onNextPuzzle={onNextPuzzle}
            nextLabel={nextLabel}
            isExplorationActive={isExploring}
            explorationDecisionMove={lineExploration.explorationDecisionMove}
            gameEnding={gameEnding}
            onEnterExploration={gameEnding || feedback.leftBehind ? undefined : (isDemo ? reportDemoUnsupported : handleEnterExploration)}
            onExitExploration={lineExploration.handleExitExploration}
            onRetryPuzzle={handleRetryPuzzle}
            isBlindfoldActive={isBlindfoldActive}
            onToggleBlindfold={gameEnding && !blindfold.state ? undefined : (isDemo ? reportDemoUnsupported : handleToggleBlindfold)}
            isBlindfoldEntryDisabled={isBoardUnsettled || isMoveHeld}
            solveMs={replaying ? null : (solved?.solveMs ?? null)}
            onPlayAgain={handlePlayAgain}
            isReplay={replaying}
            onTakeBackMove={() => setTakeBacks((count) => count + 1)}
            onPunishMove={canPunish && exploredMove?.move ? () => onPunish(currentBoardFen, exploredMove.move ?? '', punishMateIn) : undefined}
            explorationPlayMode={mode}
            onExplorationPlayModeChange={lineExploration.handleExplorationPlayModeChange}
            sideToMove={lineExploration.sideToMove}
            continuationCandidate={lineExploration.continuation.selectedCandidate}
            isContinuationLoading={
              lineExploration.continuation.loading || !!lineExploration.requestedContinuationFen
            }
            onRetryContinuation={
              lineExploration.continuation.error && lineExploration.requestedContinuationFen
                ? () => void lineExploration.continuation.fetchContinuation(lineExploration.requestedContinuationFen ?? '')
                : undefined
            }
            unacceptableMoveMessage={lineExploration.unacceptableMoveMessage}
            explorationFeedback={lineExploration.explorationFeedback}
            lastContinuationCandidates={lineExploration.lastContinuationCandidates}
            onAlternativeSelected={lineExploration.handleAlternativeSelected}
            challengeCandidates={lineExploration.challengeCandidates}
            challengeSubmission={lineExploration.challengeSubmission}
            challengeInput={lineExploration.challengeInput}
            onChallengeInputChange={lineExploration.onChallengeInputChange}
            onChallengeSubmit={lineExploration.onChallengeSubmit}
            challengeFeedback={lineExploration.challengeFeedback}
            isChallengeLoading={lineExploration.isChallengeLoading}
            onChallengeCandidateSelect={lineExploration.onChallengeCandidateSelect}
            activeChallengeCandidate={lineExploration.activeChallengeCandidate}
            challengeBranches={lineExploration.challengeBranches}
            onFinishChallenge={lineExploration.handleExitExploration}
            calculationInput={lineExploration.calculationInput}
            onCalculationInputChange={lineExploration.onCalculationInputChange}
            onCalculationSubmit={lineExploration.onCalculationSubmit}
            calculationFeedback={lineExploration.calculationFeedback}
            isCalculationLoading={lineExploration.isCalculationLoading}
            onCalculationBack={lineExploration.onCalculationBack}
            onBackToCandidates={lineExploration.onBackToCandidates}
            timerMode={timed}
            hasTimer={!puzzle.typedIn}
            timerElapsedMs={solved ? solved.elapsedMs : timer.elapsedMs}
            timerAllowedMs={allowedMs}
            timerExpired={solved ? solved.expired : timer.expired}
            timerSubmissionError={timerError}
            attemptCountState={attempts.state}
            attemptRecording={attempts.recording}
            pendingAttempts={attempts.pending}
            onRetryAttempt={attempts.retry}
            onReloadAttemptCount={attempts.reload}
            /* The best and the count appear once this solve is part of them, never as they stood before it. */
            bestSolvedMs={
              solved && !puzzle.typedIn && !attempts.recording && !unstored && counts && counts.solvedCount > 1
                ? counts.bestSolvedMs
                : undefined
            }
            onTimerModeChange={onTimerModeChange}
            onTimerAllowedMsChange={onTimerAllowedMsChange}
          />
          {sidebarExtra}
        </>
      }
    >
      {(isEvaluatingMove || lineExploration.isMoveEvaluationPending || blindfold.state?.isEvaluating) && (
        // Laid over the board's top edge, so the board does not move while a move is judged.
        <div className="relative z-10 h-0 !mt-0">
          <p role="status" className="absolute left-1/2 top-2 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-high px-3 py-1.5 text-caption font-semibold text-on-surface shadow-lg">
            <span aria-hidden="true" className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
            Evaluating…
          </p>
        </div>
      )}
      <ChessBoardArea
        key={boardKey}
        previewFen={replyFen ?? undefined}
        puzzleId={opened.key}
        initialFen={puzzle.fen}
        initialBoardHistory={boardHistory}
        onBoardHistoryChange={setBoardHistory}
        initialMoveHistorySan={opened.sanHistory}
        initialMoveHistoryStartFen={opened.historyStartFen}
        playerColor={puzzle.playerColor}
        blindfoldMode={isBlindfoldActive}
        boardOrientation={boardOrientation}
        targetMove={puzzle.targetMove}
        acceptableMoves={puzzle.acceptableMoves}
        movesPlayed={puzzle.movesPlayed}
        onMoveAttempt={handleMoveAttempt}
        initialDecisionEnabled={!isEvaluatingMove && ready}
        isMoveEvaluationPending={
          isEvaluatingMove || feedback.status === 'EVALUATION_ERROR'
        }
        isLocked={feedback.status === 'CORRECT' && !isExploring && !isBlindfoldActive}
        onPreviousPuzzle={onPreviousPuzzle}
        onNextPuzzle={onNextPuzzle}
        nextLabel={nextLabel}
        onUndo={(fen) => handleBoardStep(fen, -1)}
        onRedo={(fen) => handleBoardStep(fen, 1)}
        onReset={handleBoardReset}
        resetTrigger={boardResetTrigger}
        followFen={followFen}
        onFollowed={() => setFollowFen(undefined)}
        pairedSteps={!isSingleStep}
        hintMove={hintMove ?? null}
        onHint={handleHint}
        // Solving, a miss and a solve all search the puzzle's own position, not where a move left the board.
        onFindSimilar={onFindSimilar && (() => onFindSimilar(isExploring || isBlindfoldActive ? currentBoardFen : puzzle.fen))}
        onFlipBoard={onFlipBoard}
        soundEnabled={soundEnabled}
        onToggleSound={onToggleSound}
        onFenChange={setCurrentBoardFen}
        pendingContinuationCandidate={lineExploration.pendingContinuationCandidate}
        onContinuationApplied={lineExploration.handleContinuationApplied}
        isExplorationActive={isExploring}
        onUnacceptableMove={lineExploration.handleUnacceptableMove}
        onUserExplorationMove={lineExploration.handleUserExplorationMove}
        onChessProbeExplorationMove={lineExploration.handleChessProbeExplorationMove}
        alternativeContinuationToApply={lineExploration.alternativeContinuationToApply}
        onAlternativeContinuationApplied={() =>
          lineExploration.setAlternativeContinuationToApply(null)
        }
        explorationPlayMode={mode}
        isMoveHeld={isMoveHeld}
        stepBackTrigger={takeBacks}
        onMoveEvaluationPendingChange={lineExploration.setIsMoveEvaluationPending}
      />

      {/* Keyboard Shortcuts Micro-Bar */}
      <div className="flex flex-wrap items-center justify-between text-caption text-on-surface-variant border-t border-outline-variant/60 pt-2 px-1">
        {/* Enter moves on only from a solved puzzle. */}
        <span>&larr; Prev Move &bull; &rarr; Next Move &bull; X Flip{onNextPuzzle && feedback.status === 'CORRECT' && <> &bull; &crarr; {nextLabel ?? 'Next Puzzle'}</>}</span>
        <span className="hidden sm:inline text-primary/80">&bull; Interactive analysis mode active</span>
      </div>
    </PracticeWorkspace>
  );
}

/** `practices` with the one just left as its newest. */
const leave = (practices: OneOff[], practice: OneOff | null): OneOff[] =>
  practice ? [...practices.filter((one) => one.practiceKey !== practice.practiceKey), practice] : practices;

const EMPTY_QUEUE: { items: Puzzle[]; open: null } = { items: [], open: null };

export function PracticePuzzlesView({
  hidden = false,
  actionsRef,
  sessionStatus,
  sessionUserId,
  activeAccountId,
  activeUsername,
  sessionGatePromise,
  sessionGateOpen,
  onNavigateTab,
  onReturnToTab,
  onFindSimilar,
  restoredExploration,
}: PracticePuzzlesViewProps) {
  /** The Practice Puzzles queue and its open item; none is open on the finish screen. */
  const [queue, setQueue] = useState<{ items: Puzzle[]; open: Opened | null }>(EMPTY_QUEUE);
  const queued = queue.open;
  /** Practice another page started, and those left since, newest last: going back or forward to one opens it again. */
  const [oneOff, setOneOff] = useState<OneOff | null>(null);
  const [left, setLeft] = useState<OneOff[]>([]);
  const openCountRef = React.useRef(0);
  const nextKey = React.useCallback((kind: string) => `${kind}-${++openCountRef.current}`, []);

  const [loadedPuzzleContext, setLoadedPuzzleContext] = useState('');
  const [isLoadingPuzzles, setIsLoadingPuzzles] = useState<boolean>(true);
  const [puzzleLoadError, setPuzzleLoadError] = useState<boolean>(false);
  const [puzzleReloadToken, setPuzzleReloadToken] = useState<number>(0);
  const puzzleLoadSeqRef = React.useRef<number>(0);
  /** Why an empty queue is empty, as far as the last load could tell. */
  const [emptyReason, setEmptyReason] = useState<'no-games' | 'no-weaknesses' | null>(null);
  const [finished, setFinished] = useState<boolean>(false);
  const [rebuilt, setRebuilt] = useState<boolean>(false);
  /** The account whose saved place has been restored: only its first queue starts anywhere but the top. */
  const restoredQueueRef = React.useRef<string | null>(null);
  /** When the clusters behind this queue were built; undefined when it could not be read. */
  const builtAtRef = React.useRef<Promise<string | undefined>>(Promise.resolve(undefined));

  const [isBoardFlipped, setIsBoardFlipped] = useState<boolean>(false);
  const [timerMode, setTimerMode] = useState<TimerMode>('STOPWATCH');
  const [timerAllowedMs, setTimerAllowedMs] = useState<number>(30000);
  // Sound is the one setting that is stored: it is read after hydration and follows the toggle below.
  const [soundOverride, setSoundOverride] = useState<boolean | null>(null);
  const soundEnabled = useSyncExternalStore(
    subscribeNever,
    () => soundOverride ?? soundService.isSoundEnabled(),
    () => true
  );

  // Leaving the practice tab sets the practice another page started aside.
  // Coming back to "nothing to practise" looks again, so a build or an import made elsewhere shows.
  const [wasHidden, setWasHidden] = useState(hidden);
  if (wasHidden !== hidden) {
    setWasHidden(hidden);
    if (hidden) {
      setLeft(leave(left, oneOff));
      setOneOff(null);
    } else if (emptyReason === 'no-games' || emptyReason === 'no-weaknesses') setPuzzleReloadToken((token) => token + 1);
  }

  // The history entry says which practice it shows: one left earlier comes back, and any other entry sets the open one aside.
  React.useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const practiceKey = (event.state as { practiceKey?: string } | null)?.practiceKey;
      if (oneOff?.practiceKey === practiceKey) return;
      setLeft((practices) => leave(practices, oneOff).filter((practice) => practice.practiceKey !== practiceKey));
      setOneOff(left.find((practice) => practice.practiceKey === practiceKey) ?? null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [left, oneOff]);

  const puzzleContextKey = JSON.stringify([sessionUserId, activeAccountId, activeUsername]);
  const [rebuiltContext, setRebuiltContext] = useState(puzzleContextKey);
  if (rebuiltContext !== puzzleContextKey) {
    setRebuiltContext(puzzleContextKey);
    setRebuilt(false);
  }
  const sessionSettled =
    sessionStatus === 'unauthenticated' ||
    sessionStatus === 'error' ||
    (sessionStatus === 'authenticated' && sessionGateOpen);
  const queueReady = loadedPuzzleContext === puzzleContextKey && !isLoadingPuzzles && sessionSettled;

  const shown: Opened | null = oneOff ?? queued;
  const shownReady = oneOff ? sessionSettled : queueReady;

  // The saved place is whatever the queue, or a Library queue, has on screen.
  let placed: Puzzle | null = null;
  if (!hidden && oneOff?.scoped) placed = oneOff.puzzle;
  else if (!hidden && !oneOff && queueReady && queued) placed = queued.puzzle;
  React.useEffect(() => {
    if (placed) localStorage.setItem(PUZZLE_ID_KEY, slotOf(placed));
  }, [placed]);

  /** The place in a Library drill left before its Done; Practice Puzzles goes on from it, as a reload does. */
  const leftDrillRef = React.useRef<string | null>(null);
  const inDrill = Boolean(oneOff?.scoped && !oneOff.done);
  React.useEffect(() => {
    if (placed) leftDrillRef.current = inDrill ? slotOf(placed) : null;
  }, [placed, inDrill]);

  /** Who and what an answer to `puzzle` is stored against; null when it cannot be stored. */
  const contextFor = (puzzle: Puzzle): PuzzleAttemptContext | null => {
    if (sessionStatus !== 'authenticated' || !sessionUserId || (!activeAccountId && !puzzle.typedIn)) return null;
    return {
      userId: sessionUserId,
      accountId: activeAccountId,
      puzzleId: puzzle.puzzleId,
      playerColor: puzzle.playerColor,
      positionId: puzzle.positionId,
      fen: puzzle.positionId ? undefined : puzzle.fen,
      schedules: isWeaknessBacked(puzzle) || Boolean(puzzle.practised),
    };
  };

  const shownContext = shown && shownReady ? contextFor(shown.puzzle) : null;
  const shownContextKey = JSON.stringify(shownContext);
  // Keyed by value: the hook reads the counts again only when what they are about changes.
  const attemptContext = React.useMemo(
    () => JSON.parse(shownContextKey) as PuzzleAttemptContext | null,
    [shownContextKey]
  );
  const attempts = usePuzzleAttemptCount(attemptContext, sessionUserId);

  const invalidatePuzzleRequests = React.useCallback(() => {
    puzzleLoadSeqRef.current++;
  }, []);

  const openQueued = React.useCallback((items: Puzzle[], index: number) => {
    setFinished(false);
    setQueue({ items, open: { key: nextKey('queue'), puzzle: items[index], index } });
  }, [nextKey]);

  const openOneOff = React.useCallback(
    (
      puzzle: Puzzle,
      from: { opener: TabType | null; list?: Puzzle[]; scoped?: boolean; index?: number; sanHistory?: string[]; historyStartFen?: string; restored?: boolean; exploredFrom?: OneOff | null }
    ) => {
      // The entry outlives a reload, which starts the count again.
      const practiceKey = `${nextKey('practice')}-${Date.now()}`;
      setLeft((practices) => leave(practices, oneOff));
      setOneOff({
        key: practiceKey,
        practiceKey,
        puzzle,
        index: from.index ?? 0,
        list: from.list ?? [puzzle],
        original: from.list ?? [puzzle],
        results: {},
        scoped: from.scoped,
        opener: from.opener === 'puzzles' ? null : from.opener,
        sanHistory: from.sanHistory,
        historyStartFen: from.historyStartFen,
        restored: from.restored,
        exploredFrom: from.exploredFrom,
      });
      onNavigateTab('puzzles');
      window.history.replaceState({ ...window.history.state, practiceKey }, '');
    },
    [nextKey, onNavigateTab, oneOff]
  );

  const handleExplorePosition = React.useCallback(
    (position: PositionExplorationStart, originatingTab?: TabType, restored?: boolean): boolean => {
      if (!isLegalFen(position.fen)) return false;
      const puzzle = singlePosition(`supplied-position-${openCountRef.current + 1}`, position.fen, {
        source: 'supplied',
        typedIn: true,
        eyebrow: 'Supplied Position Exploration',
        openingTitle: 'Custom Position',
        prompt: 'best move in this position.',
      });
      // A second "Explore a position" replaces the first and keeps the way back to where the first was opened (F152).
      const replaced = originatingTab === 'puzzles' && oneOff?.puzzle.typedIn ? oneOff : null;
      const open = () =>
        openOneOff(puzzle, {
          opener: replaced ? replaced.opener : (originatingTab ?? null),
          restored: replaced ? replaced.restored : restored,
          sanHistory: position.sanHistory,
          historyStartFen: position.historyStartFen,
        });
      if (replaced && window.history.state?.dialog) {
        // The dialog's history entry is taken out first, so the new position takes the old one's place.
        window.addEventListener('popstate', open, { once: true });
        window.history.back();
      } else {
        open();
      }
      return true;
    },
    [openOneOff, oneOff]
  );

  /** "Punish it": the explored blunder's position, played by the side that can mate. */
  const handlePunish = (fen: string, move: string, mateInMoves: number) => {
    openOneOff(
      singlePosition(`punish-${openCountRef.current + 1}`, fen, {
        source: 'supplied',
        typedIn: true,
        findMate: true,
        eyebrow: 'Punish the mistake',
        openingTitle: `Mate in ${mateInMoves}`,
        prompt: `forced checkmate after ${move}.`,
      }),
      { opener: null, exploredFrom: oneOff }
    );
  };

  /** Back to the exploration a punished blunder came from, as it was left. */
  const leavePunish = (from: OneOff | null) => {
    setLeft((practices) => practices.filter((practice) => practice.practiceKey !== from?.practiceKey));
    setOneOff(from);
    window.history.replaceState({ ...window.history.state, practiceKey: from?.practiceKey }, '');
  };

  const handleLongDecisionExplore = React.useCallback(
    (occurrenceOrFen: LongDecisionOccurrence | string): boolean => {
      const occurrence = typeof occurrenceOrFen === 'string' ? undefined : occurrenceOrFen;
      const fen = typeof occurrenceOrFen === 'string' ? occurrenceOrFen : occurrenceOrFen.fen;
      if (!isLegalFen(fen)) return false;
      const longDecisionContext: LongDecisionContext | undefined = occurrence && {
        timeControl: occurrence.timeControl,
        decisionTimeMs: occurrence.decisionTimeMs,
        movePlayed: occurrence.movePlayed,
        severity: occurrence.severity,
        gameUrl: occurrence.chessComUrl,
        platformGameId: occurrence.platformGameId,
        plyNumber: occurrence.plyNumber,
      };
      const puzzle = singlePosition(`decision-${occurrence?.id ?? openCountRef.current + 1}`, fen, {
        source: 'long-decision',
        sourceGameId: occurrence?.gameId,
        positionId: occurrence?.positionId,
        eyebrow: 'Decision Timing',
        openingTitle: 'Key game moment',
        prompt: 'best move. Can you improve upon your game decision under timing pressure?',
        longDecisionContext,
      });
      openOneOff(puzzle, { opener: 'long-decisions' });
      return true;
    },
    [openOneOff]
  );

  const handleSimilarPositionsExplore = React.useCallback(
    (position: PositionExplorationStart, metadata?: SimilarPositionContext): boolean => {
      if (!isLegalFen(position.fen)) return false;
      const puzzle = singlePosition(`similar-${position.positionId ?? openCountRef.current + 1}`, position.fen, {
        source: 'similar',
        positionId: position.positionId,
        eyebrow: 'Similar Position Exploration',
        openingTitle: 'Matching Structure Practice',
        prompt: 'best move or an acceptable alternative from this matching pawn structure.',
        similarContext: metadata,
      });
      openOneOff(puzzle, {
        opener: 'similar-positions',
        sanHistory: position.sanHistory,
        historyStartFen: position.historyStartFen,
      });
      return true;
    },
    [openOneOff]
  );

  /** This pass through the Practice Puzzles queue; a set opened elsewhere keeps its own. */
  const [passed, setPassed] = useState<PassResults>({});
  const queueOutdatedRef = React.useRef(false);
  /** The queue whose place and waiting misses the next one keeps, and the drill left since, which is then the place. */
  const carriedRef = React.useRef<(typeof queue & { left: string | null }) | null>(null);
  /** A new pass: the queue is read again and starts from the top. */
  const startPass = React.useCallback(() => {
    queueOutdatedRef.current = false;
    carriedRef.current = null;
    invalidatePuzzleRequests();
    setPuzzleReloadToken((token) => token + 1);
  }, [invalidatePuzzleRequests]);

  const handleSelectPractice = React.useCallback(
    (puzzle: Puzzle, fullList?: Puzzle[], originatingTab?: TabType, scoped?: boolean) => {
      let list = fullList?.length ? fullList : [puzzle];
      let index = list.findIndex((p) => p.puzzleId === puzzle.puzzleId);
      if (index === -1) {
        list = [...list, puzzle];
        index = list.length - 1;
      }
      // A scoped queue's items stay the ones in its list: a miss finds its puzzle by identity.
      // Puzzles analysed since the queue was read are missing from it.
      if (scoped && list.some((item) => queue.items.every((known) => known.puzzleId !== item.puzzleId))) queueOutdatedRef.current = true;
      const selected = scoped ? list[index] : { ...list[index], gameUrls: puzzle.gameUrls || list[index].gameUrls || [] };
      openOneOff(selected, { opener: originatingTab ?? null, list, index, scoped });
    },
    [openOneOff, queue.items]
  );

  const clearQueue = React.useCallback(() => {
    setQueue(EMPTY_QUEUE);
    setPuzzleLoadError(false);
    setIsLoadingPuzzles(false);
    setEmptyReason(null);
    setFinished(false);
    setRebuilt(false);
  }, []);

  const clearAccountUiState = React.useCallback(() => {
    restoredQueueRef.current = null;
    queueOutdatedRef.current = false;
    carriedRef.current = null;
    leftDrillRef.current = null;
    clearQueue();
    setOneOff(null);
    setLeft([]);
  }, [clearQueue]);

  React.useLayoutEffect(() => {
    if (actionsRef) {
      actionsRef.current = {
        explorePosition: handleExplorePosition,
        exploreLongDecision: handleLongDecisionExplore,
        exploreSimilarPositions: handleSimilarPositionsExplore,
        selectPracticeFromLibrary: handleSelectPractice,
        showQueue: (tab) => {
          setOneOff(null);
          // On the practice page the entry becomes the queue's; on the way to another page it stays the practice's.
          if (tab !== 'puzzles') setLeft((practices) => leave(practices, oneOff));
          else if (!hidden && window.history.state?.practiceKey) {
            window.history.replaceState({ ...window.history.state, practiceKey: undefined }, '');
          }
          const drillSlot = leftDrillRef.current;
          leftDrillRef.current = null;
          if (queueOutdatedRef.current) {
            startPass();
            carriedRef.current = { ...queue, left: drillSlot };
            return;
          }
          const index = queue.items.findIndex((item) => slotOf(item) === drillSlot);
          if (index !== -1 && slotOf(queue.items[index]) !== (queued && slotOf(queued.puzzle))) openQueued(queue.items, index);
        },
        clearAccountUiState,
        invalidatePuzzleRequests,
      };
    }
  }, [
    actionsRef,
    clearAccountUiState,
    handleExplorePosition,
    handleLongDecisionExplore,
    handleSelectPractice,
    handleSimilarPositionsExplore,
    invalidatePuzzleRequests,
    startPass,
    hidden,
    oneOff,
    queue,
    queued,
    openQueued,
  ]);

  const restoredRef = React.useRef(false);

  // The explored position is carried in the link, so a reload restores it (F151).
  React.useEffect(() => {
    // Until the link has been restored it must not be rewritten.
    if ((restoredExploration && !restoredRef.current) || hidden || !window.location.hash.startsWith('#puzzles')) return;
    // A mistake being punished is a step of its exploration, so that is what comes back.
    let linked = oneOff;
    while (linked?.puzzle.findMate) linked = linked.exploredFrom ?? null;
    const link = linked?.puzzle.typedIn
      ? `#puzzles?${new URLSearchParams({ fen: linked.puzzle.fen, from: linked.opener ?? 'puzzles' })}`
      : '#puzzles';
    // Only the entry's own mark is passed on: with Next's marks it would not record the address and would undo it.
    if (window.location.hash !== link) {
      window.history.replaceState({ practiceKey: window.history.state?.practiceKey }, '', link);
    }
  }, [hidden, oneOff, restoredExploration]);

  React.useEffect(() => {
    if (restoredRef.current || !restoredExploration) return;
    restoredRef.current = true;
    // The person may have gone elsewhere while the account loaded.
    if (!window.location.hash.startsWith('#puzzles')) return;
    queueMicrotask(() => handleExplorePosition({ fen: restoredExploration.fen, sanHistory: [] }, restoredExploration.from, true));
  }, [restoredExploration, handleExplorePosition]);

  const [trackedUsername, setTrackedUsername] = useState<{ value?: string } | null>(null);
  if (!trackedUsername || trackedUsername.value !== activeUsername) {
    setTrackedUsername({ value: activeUsername });
    if (!activeUsername) clearQueue();
  }

  const readBuiltAt = React.useCallback(
    () =>
      fetchClusterFreshness(activeAccountId, activeAccountId ? undefined : activeUsername).then(
        // Every type's time: a rebuild cancelled halfway has replaced one type, which the shared time does not show.
        (freshness) => freshness && [freshness.completedAt, ...Object.values(freshness.types).map((type) => type.completedAt)].join(' '),
        () => undefined
      ),
    [activeAccountId, activeUsername]
  );

  React.useEffect(() => {
    if (!activeUsername) {
      return;
    }
    const username = activeUsername;
    const requestSequence = puzzleLoadSeqRef;

    async function loadData() {
      const seq = ++puzzleLoadSeqRef.current;
      await sessionGatePromise;
      if (seq !== puzzleLoadSeqRef.current) return;
      setIsLoadingPuzzles(true);
      setPuzzleLoadError(false);
      setFinished(false);
      try {
        // Asked before the queue, so a rebuild between the two is noticed rather than missed.
        builtAtRef.current = readBuiltAt();
        const data = await fetchPuzzles(activeAccountId || username);
        if (seq !== puzzleLoadSeqRef.current) return;

        if (data && data.length > 0) {
          const restore = restoredQueueRef.current !== puzzleContextKey;
          restoredQueueRef.current = puzzleContextKey;
          const carried = carriedRef.current;
          carriedRef.current = null;
          if (!restore && (carried?.open || carried?.left)) {
            const kept = carryOver(data, carried.items, carried.open?.index ?? carried.items.length, carried.left);
            openQueued(kept.items, kept.index);
          } else {
            setPassed({});
            openQueued(data, restore ? resumeIndex(data, localStorage.getItem(PUZZLE_ID_KEY)) : 0);
          }
          setEmptyReason(null);
          setLoadedPuzzleContext(puzzleContextKey);
        } else {
          const games = await fetchGames(
            activeAccountId ? { accountId: activeAccountId, size: 1 } : { username, platform: 'CHESS_COM', size: 1 }
          );
          if (seq !== puzzleLoadSeqRef.current) return;
          const reason = games.totalElements === 0 ? 'no-games' : 'no-weaknesses';
          setQueue(EMPTY_QUEUE);
          setEmptyReason(reason);
        }
      } catch (err) {
        if (seq !== puzzleLoadSeqRef.current) return;
        // A guest's username the backend has never imported has no games: that is not a failed load.
        const unknownGuest = !activeAccountId && errorMessageOf(err) === 'ACCOUNT_NOT_FOUND';
        if (!unknownGuest) console.error('Failed to load puzzles from backend API:', err);
        setPuzzleLoadError(!unknownGuest);
        setQueue(EMPTY_QUEUE);
        setEmptyReason(unknownGuest ? 'no-games' : null);
      } finally {
        if (seq === puzzleLoadSeqRef.current) {
          setIsLoadingPuzzles(false);
        }
      }
    }
    loadData();
    return () => {
      requestSequence.current++;
    };
  }, [activeUsername, activeAccountId, puzzleReloadToken, puzzleContextKey, sessionGatePromise, readBuiltAt, openQueued]);

  const containerRef = React.useRef<HTMLDivElement>(null);
  /** After a move in the queue, or on coming back to it: clusters rebuilt since it was read restart it. */
  const checkRebuilt = React.useCallback(async () => {
    const seq = puzzleLoadSeqRef.current;
    const before = await builtAtRef.current;
    const after = await readBuiltAt();
    if (seq !== puzzleLoadSeqRef.current || before === undefined || after === undefined || before === after) return;
    setRebuilt(true);
    startPass();
  }, [readBuiltAt, startPass]);

  const wasAwayRef = React.useRef(hidden);
  React.useEffect(() => {
    const cameBack = wasAwayRef.current && !hidden;
    wasAwayRef.current = hidden;
    // An empty queue is already read again on coming back.
    if (cameBack && !emptyReason) void checkRebuilt();
  }, [hidden, emptyReason, checkRebuilt]);

  /** An answer can arrive after its practice was left, so those are updated too. */
  const updatePractices = (update: (practice: OneOff) => OneOff) => {
    setOneOff((practice) => practice && update(practice));
    setLeft((practices) => practices.map(update));
  };

  /** A missed puzzle comes back at the end of its weakness, in whichever queue it was answered. */
  const requeueMissed = (puzzle: Puzzle) => {
    setQueue((previous) => {
      // A Library drill holds its own copies of the queue's puzzles.
      const own = previous.items.includes(puzzle) ? puzzle : previous.items.find((item) => slotOf(item) === slotOf(puzzle));
      const next = own ? requeue(previous.items, own, previous.open?.index ?? -1) : null;
      return next ? { items: next.items, open: previous.open && { ...previous.open, index: next.index } } : previous;
    });
    updatePractices((practice) => {
      const next = practice.scoped ? requeue(practice.list, puzzle, practice.index) : null;
      return next ? { ...practice, list: next.items, index: next.index } : practice;
    });
  };

  /** A puzzle solved in one queue no longer waits in any of them for having been missed. */
  const settleSolved = (puzzle: Puzzle) => {
    setQueue((previous) => {
      const items = settle(previous.items, puzzle, previous.open?.index ?? -1);
      return items ? { ...previous, items } : previous;
    });
    updatePractices((practice) => {
      const list = practice.scoped ? settle(practice.list, puzzle, practice.index) : null;
      return list ? { ...practice, list } : practice;
    });
  };

  // Each position is a new set of controls, so focus is put back on the Prev / Next Puzzle button that was used.
  const focusTitleRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const title = focusTitleRef.current;
    if (!title) return;
    focusTitleRef.current = null;
    containerRef.current?.querySelector<HTMLElement>(`button[title="${title}"]`)?.focus();
  }, [shown?.key]);

  /** Opens another item of the queue; past its last item the queue is finished. */
  const openAt = (index: number) => {
    setRebuilt(false);
    if (index < queue.items.length) openQueued(queue.items, index);
    else {
      setFinished(true);
      setQueue((previous) => ({ ...previous, open: null }));
    }
    void checkRebuilt();
  };

  /** Prev / Next Puzzle, in the queue or in a list another page handed over. */
  const step = (delta: -1 | 1) => {
    focusTitleRef.current = document.activeElement?.getAttribute('title') ?? null;
    if (!oneOff) {
      if (queued) openAt(queued.index + delta);
      return;
    }
    const { list, scoped, opener } = oneOff;
    if (scoped && oneOff.index + delta >= list.length) {
      // Done: the Library says how its weakness went, and what is next. A set opened elsewhere is summed up here.
      const results = Object.values(oneOff.results);
      const solved = results.filter(Boolean).length;
      leftDrillRef.current = null;
      if (opener === 'weaknesses') {
        onReturnToTab?.(opener, {
          clusterId: oneOff.original[0]?.weakness?.clusterId,
          solved,
          missed: results.length - solved,
          total: oneOff.original.length,
        });
      } else if (results.length > 0) setOneOff({ ...oneOff, done: true });
      else if (opener) onReturnToTab?.(opener);
      return;
    }
    const index = (oneOff.index + delta + list.length) % list.length;
    setOneOff({ ...oneOff, key: nextKey('practice'), index, puzzle: list[index], sanHistory: undefined, historyStartFen: undefined });
  };

  const findSimilar = (fen: string) => {
    setLeft(leave(left, oneOff));
    setOneOff(null);
    onFindSimilar?.(fen, shown?.puzzle.sourceGameId);
  };

  let queueStatus: 'loading' | 'error' | 'finished' | 'empty' | null = null;
  if (isLoadingPuzzles) queueStatus = 'loading';
  else if (puzzleLoadError) queueStatus = 'error';
  else if (finished) queueStatus = 'finished';
  else if (!queued) queueStatus = 'empty';
  // One list, keyed, so a position keeps its state while it moves between being open and set aside.
  // Of those left, the newest stays mounted; an older one reopens at its puzzle. So does every exploration that a
  // mistake being punished goes back to.
  const mounted = new Map<string, Opened>();
  for (const practice of [oneOff, ...left.slice(-1)]) {
    for (let one = practice; one; one = one.exploredFrom ?? null) if (!one.done) mounted.set(one.key, one);
  }
  const sessions: Opened[] = [...(queued ? [queued] : []), ...mounted.values()];

  const rebuildNotice = rebuilt && <p role="status" className="text-caption text-primary font-bold">Your weaknesses were rebuilt and renumbered.</p>;
  const toLibrary: [string, () => void] = ['Go to Weakness Library', () => onNavigateTab('weaknesses')];
  const toImport: [string, () => void] = ['Import Your Games Now', () => onNavigateTab('import')];

  // A guest's answers are not stored, so nothing brings their misses forward.
  const comesSooner = sessionStatus === 'authenticated' && Boolean(activeAccountId);

  /** The summary a set opened elsewhere ends on. */
  const setSummary = () => {
    if (!oneOff?.done) return null;
    const { original, results, opener } = oneOff;
    const weakness = original[0]?.weakness;
    const again = () => setOneOff({
      ...oneOff, key: nextKey('practice'), index: 0, puzzle: original[0], list: original,
      results: {}, done: false, sanHistory: undefined, historyStartFen: undefined,
    });
    const back: Array<[string, () => void]> = opener ? [[`Back to ${TAB_NAMES[opener]}`, () => onReturnToTab?.(opener)]] : [];
    return (
      <QueueMessage
        icon={Trophy}
        title={weakness ? weaknessName(weakness.clusterType, weakness.rank) : 'Practice set'}
        lines={summaryLines(results, original, comesSooner)}
        actions={[...back, ['Practise again', again]]}
      />
    );
  };

  let message: React.ReactNode = null;
  if (queueStatus === 'finished') {
    message = (
      <QueueMessage
        icon={Trophy}
        title="You've practised every weakness."
        lines={Object.keys(passed).length > 0 ? summaryLines(passed, queue.items, comesSooner) : []}
        actions={[['Start again', () => { setRebuilt(false); startPass(); }], toLibrary]}
      />
    );
  } else if (queueStatus === 'empty') {
    if (!activeUsername) {
      // Until the session is known it is not known which of the two no-account lines applies.
      message = sessionStatus === 'loading'
        ? null
        : <AccountNeeded signedOut={sessionStatus === 'unauthenticated'} tab="puzzles" onGoToImport={() => onNavigateTab('import')} />;
    } else if (emptyReason === 'no-games') {
      message = <QueueMessage icon={Download} title="Import your games to start practising." actions={[toImport]} />;
    } else if (emptyReason === 'no-weaknesses') {
      message = <QueueMessage icon={Target} title="No weaknesses to practise yet." actions={[toLibrary]} />;
    }
  }

  return (
    <div
      ref={containerRef}
      hidden={hidden}
      className={`flex-1 flex flex-col justify-start min-h-0 ${
        hidden ? 'hidden' : ''
      }`}
    >
      <div className="flex-1 flex flex-col justify-start min-h-0">
        {!hidden && !oneOff && queueStatus !== null && rebuildNotice && (
          <div className="flex flex-col items-center gap-3 mb-3">{rebuildNotice}</div>
        )}
        {!oneOff && queueStatus === 'loading' && (
          <div className="flex-1 flex items-center justify-center py-16">
            <div className="flex items-center space-x-3 text-primary bg-surface-container-low px-5 py-3 rounded-2xl border border-outline-variant shadow-lg">
              <div className="w-5 h-5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              <span className="text-caption font-bold text-on-surface-variant">
                Loading Practice Puzzles...
              </span>
            </div>
          </div>
        )}
        {!oneOff && queueStatus === 'error' && (
          <div className="py-16 text-center space-y-4 max-w-lg mx-auto bg-surface-container-low p-8 rounded-2xl border border-error/30 shadow-xl">
            <div className="w-14 h-14 rounded-2xl bg-error-container/20 border border-error/40 flex items-center justify-center mx-auto text-error">
              <span className="text-page font-bold">!</span>
            </div>
            <div>
              <h3 className="text-section font-bold text-on-surface">Couldn&apos;t Load Puzzles</h3>
              <p className="text-caption text-error mt-1">
                We couldn&apos;t load your puzzles. Please try again.
              </p>
            </div>
            <button
              onClick={startPass}
              className="px-5 py-2.5 bg-surface-container-high hover:bg-surface-bright text-on-surface font-bold text-caption rounded-xl border border-outline-variant transition inline-flex items-center gap-1.5 cursor-pointer"
            >
              <span>Retry</span>
            </button>
          </div>
        )}
        {!oneOff && message}
        {!hidden && setSummary()}

        {sessions.map((opened) => {
          const isOneOff = opened === oneOff;
          const isShown = opened.key === shown?.key;
          const inQueue = opened === queued;
          const list = isOneOff ? oneOff.list : queue.items;
          const scoped = isOneOff && Boolean(oneOff.scoped);
          const hasQueue = isOneOff ? scoped || list.length > 1 : inQueue;
          const opener = isOneOff ? oneOff.opener : null;
          const previous = inQueue ? previousWeakness(list, opened.index) : null;
          const next = inQueue ? nextWeakness(list, opened.index) : null;
          // The queue never wraps: Prev stops at its weakness's first puzzle.
          const canStepBack = hasQueue && !((inQueue || scoped) && opened.index === runAt(list, opened.index)[0]);
          return (
            <PracticeSession
              key={opened.key}
              opened={opened}
              onScreen={!hidden && isShown}
              covered={!isOneOff && queueStatus !== null}
              ready={shownReady}
              backLabel={isOneOff && oneOff.exploredFrom !== undefined ? 'your exploration' : opener ? TAB_NAMES[opener] : null}
              onBack={() => {
                if (isOneOff && oneOff.exploredFrom !== undefined) return leavePunish(oneOff.exploredFrom);
                if (opener) (isOneOff && oneOff.restored ? onNavigateTab : onReturnToTab)?.(opener);
              }}
              queueLabel={hasQueue ? queueLabel(list, opened.index) : null}
              onPreviousPuzzle={canStepBack ? () => step(-1) : undefined}
              onNextPuzzle={hasQueue ? () => step(1) : undefined}
              nextLabel={scoped && opened.index === list.length - 1 ? 'Done' : undefined}
              weaknessNav={inQueue && opened.puzzle.weakness ? {
                onPrevious: previous === null ? undefined : () => openAt(previous),
                onNext: next === null ? undefined : () => openAt(next),
              } : undefined}
              sidebarExtra={inQueue ? rebuildNotice : undefined}
              timerMode={timerMode}
              timerAllowedMs={timerAllowedMs}
              onTimerModeChange={setTimerMode}
              onTimerAllowedMsChange={setTimerAllowedMs}
              isBoardFlipped={isBoardFlipped}
              onFlipBoard={() => setIsBoardFlipped((prev) => !prev)}
              soundEnabled={soundEnabled}
              onToggleSound={() => setSoundOverride(soundService.toggleSound())}
              recordable={contextFor(opened.puzzle) !== null}
              comesBack={inQueue || scoped}
              attempts={attempts}
              onAnswer={(attempt, move) => {
                if (attempt.solved) settleSolved(opened.puzzle);
                else requeueMissed(opened.puzzle);
                const { puzzleId } = opened.puzzle;
                if (inQueue) setPassed((results) => withResult(results, puzzleId, attempt.solved));
                updatePractices((set) =>
                  set.key === opened.key ? { ...set, results: withResult(set.results, puzzleId, attempt.solved) } : set);
                const context = contextFor(opened.puzzle);
                if (context) void attempts.submit(attempt, move, context);
              }}
              onFindSimilar={onFindSimilar && findSimilar}
              onPunish={handlePunish}
            />
          );
        })}
      </div>
    </div>
  );
}
