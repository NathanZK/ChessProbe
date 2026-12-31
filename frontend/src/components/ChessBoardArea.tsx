'use client';

import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Chess, type Square } from 'chess.js';
import { ChessBoardView } from './ChessBoardView';
import { BoardControls } from './BoardControls';
import { useHintSteps } from '@/hooks/useHintSteps';
import {
  BOARD_CONTAINER_CLASS,
} from './boardPresentation';
import { playSound } from '@/services/soundService';
import { moveEvaluationService } from '@/services/continuationService';
import { ContinuationCandidate, ExplorationPlayMode } from '@/services/api';
import {
  applyChessMoveOrUseFen,
  cloneChessGameWithHistory,
  createChessGameAtPosition,
} from '@/utils/chessGame';
import { illegalMoveReason } from '@/utils/illegalMove';
import { PromotionChoice, type PromotionPiece } from './PromotionChoice';
import { STRICT_OPPONENT_EVAL_LOSS_THRESHOLD } from '@/utils/practiceConstants';
import { formatPawnLoss } from '@/utils/formatters';
import { judgeMove, missesForcedMate, moveVerdictMessage, type MoveVerdict } from '@/utils/moveJudgement';

const EMPTY_BOARD_FEN = '8/8/8/8/8/8/8/8 w - - 0 1';

export interface ChessBoardHistorySnapshot {
  fens: string[];
  index: number;
}

export interface ExplorationMoveFeedback {
  verdict: MoveVerdict;
  message: string;
  evalCp?: number | null;
  fromFen?: string;
}

const VERDICT_SOUNDS = {
  best: 'completion', good: 'correct', inaccuracy: 'correct', mistake: 'incorrect', blunder: 'incorrect', unscored: 'move',
} as const;

interface ChessBoardAreaProps {
  puzzleId?: string;
  initialDecisionEnabled?: boolean;
  isMoveEvaluationPending?: boolean;
  /**
   * Rejects board input while a solved single-decision puzzle is showing.
   * Ignored during Line Exploration, which is how a solved board is unlocked.
   */
  isLocked?: boolean;
  blindfoldMode?: boolean;
  initialFen: string;
  initialBoardHistory?: ChessBoardHistorySnapshot | null;
  onBoardHistoryChange?: (snapshot: ChessBoardHistorySnapshot) => void;
  initialMoveHistorySan?: string[];
  initialMoveHistoryStartFen?: string;
  playerColor: 'WHITE' | 'BLACK';
  boardOrientation?: 'white' | 'black';
  targetMove: string;
  acceptableMoves: Array<{ move: string; evalLoss: number }>;
  movesPlayed: Array<{ move: string; timesPlayed: number; averageLoss: number }>;
  onMoveAttempt: (
    moveSan: string,
    isCorrect: boolean,
    isHistoricalMistake: boolean,
    historicalInfo?: { timesPlayed: number; averageLoss: number },
    isInitialDecision?: boolean
  ) => void;
  onPreviousPuzzle?: () => void;
  onNextPuzzle?: () => void;
  /** A position shown in place of the board's own, which waits unchanged and takes no move meanwhile. */
  previewFen?: string;
  nextLabel?: string;
  /** Previous / Next Move have stepped the board to `fen`. */
  onUndo?: (fen: string) => void;
  onRedo?: (fen: string) => void;
  /** The move Hint points at: `targetMove` when omitted, and Hint is off when null. */
  hintMove?: string | null;
  onHint?: () => void;
  onFindSimilar?: () => void;
  /** A position to move to from outside the board: a forced reply, or a move entered blindfold. */
  followFen?: string;
  /** The board has moved to `followFen`; until then it stays asked for, even while the board is off screen. */
  onFollowed?: () => void;
  /** One press of Previous / Next Move steps to the user's own turn, over the reply as well. */
  pairedSteps?: boolean;
  onFlipBoard?: () => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  onFenChange?: (fen: string) => void;
  pendingContinuationCandidate?: ContinuationCandidate | null;
  onContinuationApplied?: () => void;
  isExplorationActive?: boolean;
  onUnacceptableMove?: (message?: string | null) => void;
  onUserExplorationMove?: (moveSan: string, nextFen: string, feedback?: ExplorationMoveFeedback) => void;
  /** An exploration mistake is on the board: nothing more is played from it until it is taken back. */
  isMoveHeld?: boolean;
  /** Each new value takes one move back, as Previous Move does. */
  stepBackTrigger?: number;
  onChessProbeExplorationMove?: (moveSan: string) => void;
  onReset?: () => void;
  alternativeContinuationToApply?: { parentFen: string; candidate: ContinuationCandidate } | null;
  onAlternativeContinuationApplied?: () => void;
  explorationPlayMode?: ExplorationPlayMode;
  isChallengeComplete?: boolean;
  onMoveEvaluationPendingChange?: (pending: boolean) => void;
  resetTrigger?: number;
}

export const ChessBoardArea: React.FC<ChessBoardAreaProps> = ({
  puzzleId,
  initialDecisionEnabled = true,
  isMoveEvaluationPending = false,
  isLocked = false,
  blindfoldMode = false,
  initialFen,
  initialBoardHistory,
  onBoardHistoryChange,
  initialMoveHistorySan = [],
  initialMoveHistoryStartFen,
  playerColor,
  boardOrientation,
  targetMove,
  acceptableMoves,
  movesPlayed,
  onMoveAttempt,
  onPreviousPuzzle,
  onNextPuzzle,
  previewFen,
  nextLabel,
  onUndo,
  onRedo,
  hintMove,
  onHint,
  onFindSimilar,
  followFen,
  onFollowed,
  pairedSteps = false,
  onFlipBoard,
  soundEnabled,
  onToggleSound,
  onFenChange,
  pendingContinuationCandidate,
  onContinuationApplied,
  isExplorationActive = false,
  onUnacceptableMove,
  onUserExplorationMove,
  onChessProbeExplorationMove,
  onReset,
  alternativeContinuationToApply,
  onAlternativeContinuationApplied,
  explorationPlayMode = 'CHESSPROBE',
  onMoveEvaluationPendingChange,
  resetTrigger,
  isMoveHeld = false,
  stepBackTrigger,
}) => {
  const createInitialHistory = (snapshot?: ChessBoardHistorySnapshot | null) => {
    if (
      snapshot &&
      snapshot.fens[0] === initialFen &&
      Number.isInteger(snapshot.index) &&
      snapshot.index >= 0 &&
      snapshot.index < snapshot.fens.length
    ) {
      const history = snapshot.fens.map((fen) => new Chess(fen));
      return { games: history, fens: snapshot.fens, index: snapshot.index };
    }
    const initialGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    return { games: [initialGame], fens: [initialFen], index: 0 };
  };
  const [initialHistory] = useState(() => createInitialHistory(initialBoardHistory));
  const [game, setGame] = useState<Chess>(() => initialHistory.games[initialHistory.index]);
  const [gameHistory, setGameHistory] = useState<Chess[]>(() => initialHistory.games);
  const currentBoardFenRef = useRef<string>(initialFen);
  const [fenHistory, setFenHistory] = useState<string[]>(() => initialHistory.fens);
  const [historyIndex, setHistoryIndex] = useState<number>(() => initialHistory.index);
  const [customSquareStyles, setCustomSquareStyles] = useState<Record<string, React.CSSProperties>>({});
  const [moveFromSquare, setMoveFromSquare] = useState<string | null>(null);
  const pendingEvaluationsRef = useRef(0);
  // Said only of the position it was tried on: every move, reset and new puzzle sets another `game`.
  const [illegal, setIllegal] = useState<{ game: Chess; reason: string } | null>(null);
  /** A pawn move to the last rank, waiting for its piece; dropped with the position it was made on. */
  const [promoting, setPromoting] = useState<{ game: Chess; from: string; to: string } | null>(null);

  // Commit-phase mirror of the board position used by the stale-evaluation guard
  useEffect(() => {
    currentBoardFenRef.current = game.fen();
  }, [game]);

  // Latest-callback refs, declared before every consumer
  const onFenChangeRef = useRef(onFenChange);
  const onChessProbeExplorationMoveRef = useRef(onChessProbeExplorationMove);
  const onContinuationAppliedRef = useRef(onContinuationApplied);
  const onAlternativeContinuationAppliedRef = useRef(onAlternativeContinuationApplied);
  const onMoveEvaluationPendingChangeRef = useRef(onMoveEvaluationPendingChange);
  useLayoutEffect(() => {
    onMoveEvaluationPendingChangeRef.current = onMoveEvaluationPendingChange;
    onFenChangeRef.current = onFenChange;
    onChessProbeExplorationMoveRef.current = onChessProbeExplorationMove;
    onContinuationAppliedRef.current = onContinuationApplied;
    onAlternativeContinuationAppliedRef.current = onAlternativeContinuationApplied;
  });

  // A board that goes off screen drops the judgement it was waiting for, and says it is no longer waiting.
  useEffect(
    () => () => {
      currentBoardFenRef.current = '';
      if (pendingEvaluationsRef.current > 0) onMoveEvaluationPendingChangeRef.current?.(false);
    },
    []
  );

  // Reset board state whenever initialFen or puzzle identity changes
  const [fenNotification, setFenNotification] = useState<{ fen: string }>(() => ({ fen: initialHistory.fens[initialHistory.index] }));
  const initialPositionKey = `${puzzleId ?? ''}\u0000${initialFen}\u0000${initialMoveHistoryStartFen ?? ''}\u0000${initialMoveHistorySan.join('\u0000')}`;
  const [trackedInitialPositionKey, setTrackedInitialPositionKey] = useState(initialPositionKey);
  if (trackedInitialPositionKey !== initialPositionKey) {
    const initialGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    setTrackedInitialPositionKey(initialPositionKey);
    setGame(initialGame);
    setGameHistory([initialGame]);
    setFenHistory([initialFen]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    setFenNotification({ fen: initialFen });
  }

  const [trackedResetTrigger, setTrackedResetTrigger] = useState(resetTrigger);
  if (resetTrigger !== undefined && trackedResetTrigger !== resetTrigger) {
    setTrackedResetTrigger(resetTrigger);
    const prevFen = fenHistory[0] ?? initialFen;
    setGame(cloneChessGameWithHistory(gameHistory[0] ?? new Chess(prevFen)));
    setFenHistory([prevFen]);
    setGameHistory((prev) => [prev[0] ?? new Chess(prevFen)]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    setFenNotification({ fen: prevFen });
  }

  useEffect(() => {
    onBoardHistoryChange?.({ fens: fenHistory, index: historyIndex });
  }, [fenHistory, historyIndex, onBoardHistoryChange]);

  // Delivered in the same commit as the render that produced the position, so a
  // deferred notification can never overwrite a newer position with a stale one.
  useLayoutEffect(() => {
    onFenChangeRef.current?.(fenNotification.fen);
  }, [fenNotification]);

  // Starts unset, so a position asked for while the board was off screen is played when it mounts.
  const [trackedFollow, setTrackedFollow] = useState<string | undefined>(undefined);
  if (trackedFollow !== followFen) {
    setTrackedFollow(followFen);
    if (followFen && followFen !== fenHistory[historyIndex]) {
      const nextGame = new Chess(followFen);
      setGame(nextGame);
      setFenHistory([...fenHistory.slice(0, historyIndex + 1), followFen]);
      setGameHistory([...gameHistory.slice(0, historyIndex + 1), nextGame]);
      setHistoryIndex(historyIndex + 1);
      setMoveFromSquare(null);
      setCustomSquareStyles({});
      setFenNotification({ fen: followFen });
    }
  }

  type BoardEffectuation =
    | { kind: 'applied'; fen: string; move?: string; source: 'pending' | 'alternative' }
    | { kind: 'failed'; error: unknown; source: 'pending' | 'alternative' };

  const [effectuation, setEffectuation] = useState<BoardEffectuation | null>(null);

  const onFollowedRef = useRef(onFollowed);
  useEffect(() => {
    onFollowedRef.current = onFollowed;
  });
  useEffect(() => {
    if (followFen) onFollowedRef.current?.();
  }, [followFen]);

  // Apply continuation candidate move when pendingContinuationCandidate changes
  const [trackedPending, setTrackedPending] = useState<{ value: typeof pendingContinuationCandidate } | null>(null);
  if (!trackedPending || trackedPending.value !== pendingContinuationCandidate) {
    setTrackedPending({ value: pendingContinuationCandidate });
    if (isExplorationActive && pendingContinuationCandidate?.resultingFen) {
      const nextFen = pendingContinuationCandidate.resultingFen;
      try {
        const nextGame = applyChessMoveOrUseFen(game, pendingContinuationCandidate.move, nextFen);
        setGame(nextGame);

        setFenHistory((prev) => {
          const newHistory = prev.slice(0, historyIndex + 1);
          newHistory.push(nextFen);
          return newHistory;
        });
        setGameHistory((prev) => {
          const newHistory = prev.slice(0, historyIndex + 1);
          newHistory.push(nextGame);
          return newHistory;
        });
        setHistoryIndex((prev) => prev + 1);

        setEffectuation({
          kind: 'applied',
          fen: nextFen,
          move: pendingContinuationCandidate.move,
          source: 'pending',
        });
      } catch (e) {
        setEffectuation({ kind: 'failed', error: e, source: 'pending' });
      }
    }
  }

  // Apply alternative continuation candidate (replaces the current ChessProbe move)
  const [trackedAlternative, setTrackedAlternative] = useState<{ value: typeof alternativeContinuationToApply } | null>(null);
  if (!trackedAlternative || trackedAlternative.value !== alternativeContinuationToApply) {
    setTrackedAlternative({ value: alternativeContinuationToApply });
    if (isExplorationActive && alternativeContinuationToApply) {
      const { parentFen, candidate } = alternativeContinuationToApply;

      // Find parentFen strictly in fenHistory using exact match
      const parentIndex = fenHistory.findIndex(f => f === parentFen);
      if (parentIndex !== -1) {
        try {
          const parentGame = gameHistory[parentIndex] ?? game;
          const nextGame = applyChessMoveOrUseFen(parentGame, candidate.move, candidate.resultingFen);

          setGame(nextGame);
          setFenHistory((prev) => [...prev.slice(0, parentIndex + 1), candidate.resultingFen]);
          setGameHistory((prev) => [...prev.slice(0, parentIndex + 1), nextGame]);
          setHistoryIndex(parentIndex + 1);

          setEffectuation({
            kind: 'applied',
            fen: candidate.resultingFen,
            move: candidate.move,
            source: 'alternative',
          });
        } catch (e) {
          setEffectuation({ kind: 'failed', error: e, source: 'alternative' });
        }
      }
    }
  }

  // Replay the side effects of an applied (or failed) candidate after it is committed
  useEffect(() => {
    if (!effectuation) return;
    const isPending = effectuation.source === 'pending';
    const message = isPending
      ? 'Failed to apply continuation candidate resultingFen:'
      : 'Failed to apply alternative candidate:';
    try {
      if (effectuation.kind === 'failed') {
        console.error(message, effectuation.error);
        return;
      }

      playSound('move');
      onFenChangeRef.current?.(effectuation.fen);

      if (effectuation.move && onChessProbeExplorationMoveRef.current) {
        onChessProbeExplorationMoveRef.current(effectuation.move);
      }
    } catch (e) {
      console.error(message, e);
    } finally {
      if (isPending) {
        onContinuationAppliedRef.current?.();
      } else {
        onAlternativeContinuationAppliedRef.current?.();
      }
    }
  }, [effectuation]);



  const isInputLocked = (isLocked && !isExplorationActive) || previewFen !== undefined;

  const isUserTurn = (fen: string) => (fen.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE') === playerColor;

  // Challenge Mode takes typed answers only; vs ChessProbe takes the user's side only; a held mistake takes nothing.
  const refusesMoves = isExplorationActive && (
    isMoveHeld
    || explorationPlayMode === 'CHALLENGE'
    || (explorationPlayMode === 'CHESSPROBE' && !isUserTurn(game.fen()))
  );

  /** Whether the move brings a pawn to the last rank, where the player says what it becomes. */
  const isPromotion = (from: string, to: string) =>
    game.get(from as Square)?.type === 'p' && (to[1] === '8' || to[1] === '1');

  const handlePieceDrop = (sourceSquare: string, targetSquare: string, promotion?: PromotionPiece): boolean => {
    if (blindfoldMode || isMoveEvaluationPending) return false;
    if (isInputLocked || refusesMoves) return false;
    if (historyIndex === 0 && !initialDecisionEnabled) return false;
    const reason = illegalMoveReason(game, sourceSquare, targetSquare);
    setIllegal(reason ? { game, reason } : null);
    if (reason) return false;
    if (isPromotion(sourceSquare, targetSquare) && !promotion) {
      setPromoting({ game, from: sourceSquare, to: targetSquare });
      return false;
    }
    setPromoting(null);
    try {
      const gameCopy = cloneChessGameWithHistory(game);
      const move = gameCopy.move({
        from: sourceSquare,
        to: targetSquare,
        promotion,
      });

      if (!move) return false; // Illegal chess move

      const moveSan = move.san;

      const isInitialDecision = historyIndex === 0;

      if (isExplorationActive) {
        const currentFen = game.fen();
        const nextFen = gameCopy.fen();

        setMoveFromSquare(null);
        setCustomSquareStyles({});
        currentBoardFenRef.current = nextFen;
        setGame(gameCopy);

        pendingEvaluationsRef.current += 1;
        if (pendingEvaluationsRef.current === 1) onMoveEvaluationPendingChangeRef.current?.(true);

        const isOpponentMove = !isUserTurn(currentFen) && explorationPlayMode === 'BOTH_SIDES';
        const takeBack = (errorMessage: string) => {
          playSound('incorrect');
          setGame(cloneChessGameWithHistory(gameHistory[historyIndex] ?? new Chess(currentFen)));
          onUnacceptableMove?.(errorMessage);
        };
        const keep = (feedback: ExplorationMoveFeedback) => {
          playSound(VERDICT_SOUNDS[feedback.verdict]);
          onUnacceptableMove?.(null);
          const newHistory = fenHistory.slice(0, historyIndex + 1);
          newHistory.push(nextFen);
          setFenHistory(newHistory);
          setGameHistory((prev) => [...prev.slice(0, historyIndex + 1), gameCopy]);
          setHistoryIndex(newHistory.length - 1);
          onFenChange?.(nextFen);
          onUserExplorationMove?.(moveSan, nextFen, feedback);
        };
        const unevaluated: ExplorationMoveFeedback = {
          verdict: 'unscored', message: 'This move could not be evaluated.', evalCp: null, fromFen: currentFen,
        };

        moveEvaluationService.evaluateMove(currentFen, moveSan).then((res) => {
          // Stale evaluation guard: verify board has not moved or reset while request was in flight
          if (currentBoardFenRef.current !== nextFen) {
            return;
          }
          // Only the opponent's side in Play Both Sides still has to find their strongest move.
          if (isOpponentMove && (!res || (res.evalLoss ?? 0) > STRICT_OPPONENT_EVAL_LOSS_THRESHOLD)) {
            const loss = formatPawnLoss(res?.evalLoss);
            const mate = res !== null && missesForcedMate(res);
            if (!res) takeBack('Evaluation failed. Please try again.');
            else if (res.acceptable) takeBack(`Good response, but there's a stronger move. This move ${mate ? 'misses a forced mate' : `loses ${loss} pawns`}. Keep looking.`);
            else takeBack(`That move is too inaccurate. It ${mate ? 'misses a forced mate' : `loses ${loss} pawns compared with the best move`}.`);
            return;
          }
          if (!res) {
            keep(unevaluated);
            return;
          }
          const facts = { evalLoss: res.evalLoss, evalCp: res.evalCp, bestEvalCp: res.bestEvalCp, isBest: moveSan === res.bestMove };
          keep({
            verdict: judgeMove(facts),
            message: moveVerdictMessage(moveSan, facts, res.bestMove),
            evalCp: res.evalCp ?? null,
            fromFen: currentFen,
          });
        }).catch(() => {
          // Stale evaluation guard: verify board has not moved or reset
          if (currentBoardFenRef.current !== nextFen) {
            return;
          }
          keep(unevaluated);
        }).finally(() => {
          pendingEvaluationsRef.current -= 1;
          if (pendingEvaluationsRef.current === 0) onMoveEvaluationPendingChangeRef.current?.(false);
        });

        return true;
      }

      setMoveFromSquare(null);
      setCustomSquareStyles({});
      setGame(gameCopy);

      // Truncate future history if making a move after undo
      const newHistory = fenHistory.slice(0, historyIndex + 1);
      newHistory.push(gameCopy.fen());
      setFenHistory(newHistory);
      setGameHistory((prev) => [...prev.slice(0, historyIndex + 1), gameCopy]);
      setHistoryIndex(newHistory.length - 1);
      onFenChange?.(gameCopy.fen());

      if (isInitialDecision) {
        // Check if move matches best move or acceptable moves
        const isBest = targetMove ? moveSan === targetMove : false;
        const isAcceptable = acceptableMoves.some((m) => m.move === moveSan);
        const isCorrect = isBest || isAcceptable;

        // Check if move matches a historical mistake played by the user
        const historicalMistake = movesPlayed.find((m) => m.move === moveSan);

        // Sound feedback for initial puzzle decision
        if (!targetMove) {
          playSound('move');
        } else if (isBest) {
          playSound('completion');
        } else if (isAcceptable) {
          playSound('correct');
        } else if (historicalMistake) {
          playSound('incorrect');
        } else {
          // The evaluation service judges this move; its verdict plays the sound.
          playSound('move');
        }

        onMoveAttempt(
          moveSan,
          isCorrect,
          !!historicalMistake,
          historicalMistake
            ? {
                timesPlayed: historicalMistake.timesPlayed,
                averageLoss: historicalMistake.averageLoss,
              }
            : undefined,
          true
        );
      } else {
        // Opponent move / line continuation: do not evaluate against initial targetMove
        playSound('move');
        onMoveAttempt(moveSan, false, false, undefined, false);
      }

      return true;
    } catch {
      return false;
    }
  };

  /** The history entry one press of Previous (-1) or Next (+1) Move lands on. */
  const stepTarget = (delta: -1 | 1) => {
    let target = historyIndex + delta;
    while (pairedSteps && target > 0 && target < fenHistory.length - 1 && !isUserTurn(fenHistory[target])) {
      target += delta;
    }
    return target;
  };

  const step = (delta: -1 | 1) => {
    if (isInputLocked) return;
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    const index = stepTarget(delta);
    if (index < 0 || index >= fenHistory.length) return;
    const fen = fenHistory[index];
    currentBoardFenRef.current = fen;
    setGame(cloneChessGameWithHistory(gameHistory[index] ?? new Chess(fen)));
    setHistoryIndex(index);
    onFenChange?.(fen);
    (delta < 0 ? onUndo : onRedo)?.(fen);
  };

  const handleUndo = () => step(-1);
  const handleRedo = () => step(1);

  // Laptop arrow key navigation (ArrowLeft = <, ArrowRight = >)
  const handleUndoRef = useRef(handleUndo);
  const handleRedoRef = useRef(handleRedo);
  // A layout effect, so a key pressed as soon as a position is on screen acts on that position.
  useLayoutEffect(() => {
    handleUndoRef.current = handleUndo;
    handleRedoRef.current = handleRedo;
  });

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Don't trigger if user is typing in an input field
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) return;

      if (e.key === 'ArrowLeft') {
        handleUndoRef.current();
      } else if (e.key === 'ArrowRight') {
        handleRedoRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const seenStepBackRef = useRef(stepBackTrigger);
  useEffect(() => {
    if (seenStepBackRef.current === stepBackTrigger) return;
    seenStepBackRef.current = stepBackTrigger;
    handleUndoRef.current();
  }, [stepBackTrigger]);

  const handleReset = () => {
    if (isInputLocked) return;
    const resetGame = createChessGameAtPosition(
      initialFen,
      initialMoveHistorySan,
      initialMoveHistoryStartFen,
    );
    currentBoardFenRef.current = initialFen;
    setGame(resetGame);
    setGameHistory([resetGame]);
    setFenHistory([initialFen]);
    setHistoryIndex(0);
    setMoveFromSquare(null);
    setCustomSquareStyles({});
    onFenChange?.(initialFen);
    onReset?.();
  };

  const hintTarget = hintMove === undefined ? targetMove : hintMove;
  // `targetMove` belongs to the starting position; a `hintMove` belongs to the one on the board.
  const hintBase = hintMove === undefined && !isExplorationActive ? initialFen : (fenHistory[historyIndex] ?? game.fen());
  const hints = useHintSteps(hintBase, hintTarget);

  /** First press highlights the piece that makes the hint move, the next one its target square too. */
  const handleHint = () => {
    const move = hints.find();
    if (!move) return;
    const style = {
      backgroundColor: 'rgba(245, 158, 11, 0.65)',
      boxShadow: 'inset 0 0 10px rgba(245, 158, 11, 0.8)',
    };
    setCustomSquareStyles(hints.step === 0 ? { [move.from]: style } : { [move.from]: style, [move.to]: style });
    hints.advance();
    onHint?.();
  };

  const handleShowMove = () => {
    hints.show();
    onHint?.();
  };

  const orientation = boardOrientation ?? (playerColor === 'BLACK' ? 'black' : 'white');

  const handleSquareClick = ({ piece, square }: { piece?: unknown; square: string }) => {
    if (blindfoldMode || isMoveEvaluationPending) return;
    if (isInputLocked || refusesMoves) return;

    if (!moveFromSquare) {
      // The library reports the old pieces while a move is still animating; the position itself is current.
      if (piece ?? game.get(square as Square)) {
        setMoveFromSquare(square);
        setCustomSquareStyles({
          [square]: { backgroundColor: 'rgba(245, 158, 11, 0.4)' },
        });
      }
      return;
    }

    if (moveFromSquare === square) {
      setMoveFromSquare(null);
      setCustomSquareStyles({});
      return;
    }

    // Clicking another of your own pieces selects it; it is no attempt to move there.
    const selectsOwn = game.get(square as Square)?.color === game.turn();
    const legal = !selectsOwn && !illegalMoveReason(game, moveFromSquare, square);
    const success = !selectsOwn && (handlePieceDrop(moveFromSquare, square) || (legal && isPromotion(moveFromSquare, square)));
    setMoveFromSquare(null);
    if (!success && piece) {
      setMoveFromSquare(square);
      setCustomSquareStyles({
        [square]: { backgroundColor: 'rgba(245, 158, 11, 0.4)' },
      });
    } else {
      setMoveFromSquare(null);
      setCustomSquareStyles({});
    }
  };

  return (
    <div className={BOARD_CONTAINER_CLASS}>
      {illegal?.game === game && !blindfoldMode && (
        // Laid over the board's top edge, so the board does not move when it is said.
        <div className="relative z-10 h-0 !mt-0">
          <p role="status" className="pointer-events-none absolute left-1/2 top-2 w-max max-w-full -translate-x-1/2 rounded-lg border border-outline-variant bg-surface-container-high px-3 py-1.5 text-caption font-semibold text-on-surface shadow-lg">
            {illegal.reason}
          </p>
        </div>
      )}
      {promoting?.game === game && !blindfoldMode && (
        <PromotionChoice
          onChoose={(piece) => handlePieceDrop(promoting.from, promoting.to, piece)}
          onCancel={() => setPromoting(null)}
        />
      )}
      <ChessBoardView
        fen={blindfoldMode ? EMPTY_BOARD_FEN : (previewFen ?? game.fen())}
        boardOrientation={orientation}
        allowDragging={!blindfoldMode && !isMoveEvaluationPending && !isInputLocked && !refusesMoves}
        customSquareStyles={blindfoldMode || previewFen ? {} : customSquareStyles}
        animationDurationInMs={200}
        onSquareClick={handleSquareClick}
        onPieceDrop={({ sourceSquare, targetSquare }) => {
          setMoveFromSquare(null);
          if (!targetSquare) return false;
          return handlePieceDrop(sourceSquare, targetSquare);
        }}
        containerClassName="w-full"
      />

      {/* Board Navigation Controls */}
      <BoardControls
        onUndo={handleUndo}
        onRedo={handleRedo}
        onReset={blindfoldMode ? undefined : handleReset}
        onHint={handleHint}
        onFindSimilar={onFindSimilar}
        onPreviousPuzzle={onPreviousPuzzle}
        onNextPuzzle={onNextPuzzle}
        nextLabel={nextLabel}
        canUndo={!isInputLocked && historyIndex > 0}
        canRedo={!isInputLocked && historyIndex < fenHistory.length - 1}
        canReset={!isInputLocked}
        canHint={Boolean(hintTarget)}
        onShowMove={hints.step === 2 && !hints.shown ? handleShowMove : undefined}
        shownMove={hints.shown ? (hintTarget ?? undefined) : undefined}
        onFlipBoard={onFlipBoard}
        soundEnabled={soundEnabled}
        onToggleSound={onToggleSound}
      />
    </div>
  );
};
