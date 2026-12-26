'use client';

import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  applyChessProbeMove,
  applyPlayerMove,
  createBlinfoldGameState,
  resetBlinfoldGame,
  setPlayerMoveEvaluation,
  type BlindfoldGameState,
  type BlindfoldPlayerColor,
} from '@/utils/blindfoldGameState';
import { moveEvaluationService } from '@/services/continuationService';
import { formatPawnLoss } from '@/utils/formatters';
import { isSeriousMistake, judgeMove, missesForcedMate, refusedMoveMessage, type MoveVerdict } from '@/utils/moveJudgement';
import { evaluationLossName, classifyEvaluationLoss } from '@/utils/severityNames';
import type { MoveEvaluationResponse } from '@/services/api';

export type RequestChessProbeMove = (fen: string) => Promise<string | null>;

function acceptedMoveText(verdict: MoveVerdict, loss: number): string {
  if (verdict === 'unscored') return 'Evaluation unavailable';
  if (verdict === 'best') return 'Best move!';
  if (verdict === 'good') return `Good move! It loses ${formatPawnLoss(loss)} pawns.`;
  return `${evaluationLossName(classifyEvaluationLoss(loss))}. It loses ${formatPawnLoss(loss)} pawns.`;
}

export interface BlindfoldSession {
  state: BlindfoldGameState | null;
  entryFen: string | null;
  start: (entryFen: string, playerColor: BlindfoldPlayerColor) => void;
  submitPlayerMove: (san: string) => void;
  reveal: () => void;
  hide: () => void;
  toggleVisibility: () => void;
  reset: () => void;
  exit: () => void;
}

export function useBlindfoldSession(requestChessProbeMove: RequestChessProbeMove): BlindfoldSession {
  const [state, setState] = useState<BlindfoldGameState | null>(null);
  const [entry, setEntry] = useState<{ fen: string; playerColor: BlindfoldPlayerColor } | null>(null);
  const stateRef = useRef<BlindfoldGameState | null>(null);
  const entryRef = useRef(entry);
  // Incremented on start/reset/exit so replies from an earlier session are dropped.
  const sessionTokenRef = useRef(0);
  const requestRef = useRef(requestChessProbeMove);

  useLayoutEffect(() => {
    requestRef.current = requestChessProbeMove;
  });

  const commit = useCallback((next: BlindfoldGameState | null) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const requestReply = useCallback((from: BlindfoldGameState) => {
    const token = sessionTokenRef.current;
    commit({ ...from, isLoading: true });

    const isCurrent = () => sessionTokenRef.current === token && stateRef.current !== null;
    const fail = (message: string) => {
      if (!isCurrent()) return;
      commit({ ...stateRef.current!, isLoading: false, isFailed: true, notationError: message });
    };

    requestRef.current(from.currentFen).then(
      (reply) => {
        if (!isCurrent()) return;
        if (!reply) {
          fail('ChessProbe could not provide a move.');
          return;
        }
        const result = applyChessProbeMove(from, reply, from.currentFen);
        if ('error' in result) {
          fail(result.error);
          return;
        }
        commit({
          ...result,
          isLoading: false,
          isVisible: stateRef.current!.isVisible,
          lastPlayerMove: stateRef.current?.lastPlayerMove ?? result.lastPlayerMove,
        });
      },
      (error: unknown) => fail(error instanceof Error ? error.message : 'ChessProbe request failed.'),
    );
  }, [commit]);

  const begin = useCallback((initial: BlindfoldGameState) => {
    sessionTokenRef.current += 1;
    if (initial.currentTurn === 'CHESSPROBE') {
      requestReply(initial);
    } else {
      commit(initial);
    }
  }, [commit, requestReply]);

  const start = useCallback((entryFen: string, playerColor: BlindfoldPlayerColor) => {
    let initial: BlindfoldGameState;
    try {
      initial = createBlinfoldGameState(entryFen, playerColor);
    } catch (error) {
      console.error('Unable to start blindfold training:', error);
      return;
    }
    const nextEntry = { fen: entryFen, playerColor };
    entryRef.current = nextEntry;
    setEntry(nextEntry);
    begin(initial);
  }, [begin]);

  const reset = useCallback(() => {
    const current = stateRef.current;
    const currentEntry = entryRef.current;
    if (!current || !currentEntry) return;
    begin(resetBlinfoldGame(current, currentEntry.fen, currentEntry.playerColor));
  }, [begin]);

  const exit = useCallback(() => {
    sessionTokenRef.current += 1;
    entryRef.current = null;
    setEntry(null);
    commit(null);
  }, [commit]);

  /** Plays a judged move and asks for the reply, unless it was too costly to be played at all. */
  const settlePlayerMove = useCallback((played: BlindfoldGameState, san: string, res: MoveEvaluationResponse | null) => {
    const current = stateRef.current;
    if (!current) return;
    const loss = res?.evalLoss ?? 0;
    const verdict: MoveVerdict = res
      ? judgeMove({ evalLoss: res.evalLoss, evalCp: res.evalCp, isBest: san === res.bestMove })
      : 'unscored';
    if (isSeriousMistake(verdict)) {
      commit({ ...current, isEvaluating: false, refusal: refusedMoveMessage(loss, res !== null && missesForcedMate(res)) });
      return;
    }
    const unscored = verdict === 'unscored';
    const next = setPlayerMoveEvaluation(
      { ...played, isVisible: current.isVisible },
      unscored ? undefined : loss,
      unscored ? undefined : verdict !== 'inaccuracy',
      acceptedMoveText(verdict, loss),
    );
    if (next.isTerminal) commit(next);
    else requestReply(next);
  }, [commit, requestReply]);

  const submitPlayerMove = useCallback((san: string) => {
    const current = stateRef.current;
    if (!current || current.currentTurn !== 'PLAYER' || current.isTerminal || current.isEvaluating) return;
    const fromFen = current.currentFen;
    const result = applyPlayerMove(current, san, fromFen);
    if ('error' in result) {
      commit({ ...current, notationError: result.error, refusal: null });
      return;
    }
    const token = sessionTokenRef.current;
    const played = { ...result, isEvaluating: false, refusal: null };
    commit({ ...current, notationError: null, refusal: null, isEvaluating: true });
    const settle = (res: MoveEvaluationResponse | null) => {
      if (sessionTokenRef.current === token) settlePlayerMove(played, result.lastPlayerMove?.san ?? san, res);
    };
    moveEvaluationService.evaluateMove(fromFen, san).then(settle, () => settle(null));
  }, [commit, settlePlayerMove]);

  const reveal = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    commit({ ...current, isVisible: true });
  }, [commit]);

  const hide = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    commit({ ...current, isVisible: false });
  }, [commit]);

  const toggleVisibility = useCallback(() => {
    const current = stateRef.current;
    if (!current) return;
    commit({ ...current, isVisible: !current.isVisible });
  }, [commit]);

  return { state, entryFen: entry?.fen ?? null, start, submitPlayerMove, reveal, hide, toggleVisibility, reset, exit };
}
