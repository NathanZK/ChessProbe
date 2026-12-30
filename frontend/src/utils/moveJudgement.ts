import { classifyEvaluationLoss, EVALUATION_LOSS_NAMES, evaluationLossName } from '@/utils/severityNames';
import { formatPawnLoss } from '@/utils/formatters';

export type MoveVerdict = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'unscored';

export interface MoveEvaluationFacts {
  evalLoss?: number | null;
  /** Null when the engine cannot compare moves (a forced mate). */
  evalCp?: number | null;
  bestEvalCp?: number | null;
  isBest: boolean;
}

/** The server writes a mate in N as 10000 - 10 * N centipawns. */
export const MATE_CP = 9000;

/** The moves to a mate for the side a score belongs to; null when it has none. */
export const mateIn = (evalCp: number | null | undefined): number | null =>
  typeof evalCp === 'number' && evalCp >= MATE_CP ? Math.round((10000 - evalCp) / 10) : null;

/** The best move forced a mate and this one does not: said instead of a pawn count. */
export const missesForcedMate = ({ bestEvalCp, evalCp }: Pick<MoveEvaluationFacts, 'bestEvalCp' | 'evalCp'>): boolean =>
  typeof bestEvalCp === 'number' && bestEvalCp >= MATE_CP && typeof evalCp === 'number' && evalCp < MATE_CP;

/** The verdict on one move, from the same loss bands as everywhere else. A move without a loss is never called good. */
export function judgeMove({ evalLoss, evalCp, isBest }: MoveEvaluationFacts): MoveVerdict {
  const severity = classifyEvaluationLoss(evalLoss);
  if (evalCp === null || severity === 'UNEVALUATED') return 'unscored';
  if (isBest) return 'best';
  if (severity === 'NO_CONCERN') return 'good';
  return severity.toLowerCase() as MoveVerdict;
}

/** A mistake or a blunder: the move is shown, but neither answered nor played on from. */
export const isSeriousMistake = (verdict: MoveVerdict | undefined): boolean => verdict === 'mistake' || verdict === 'blunder';

/** What line exploration says about a move. */
export function moveVerdictMessage(move: string, facts: MoveEvaluationFacts, bestMove?: string): string {
  const verdict = judgeMove(facts);
  const loss = formatPawnLoss(facts.evalLoss);
  if (verdict === 'best') return 'Best move. No evaluation loss.';
  if (verdict === 'unscored') {
    return facts.evalCp === null ? "The engine can't compare moves here." : 'This move could not be evaluated.';
  }
  const name = evaluationLossName(classifyEvaluationLoss(facts.evalLoss)) ?? 'Good move';
  if (missesForcedMate(facts)) {
    return `${name}. ${isSeriousMistake(verdict) ? move : 'It'} misses a forced mate.`;
  }
  if (isSeriousMistake(verdict)) return `${name}. ${move} loses ${loss} pawns compared with the best move.`;
  return `${name}. It loses ${loss} pawns compared with the best move${bestMove ? ` (${bestMove})` : ''}.`;
}

/** What blindfold training says about a move it refuses to play. */
export function refusedMoveMessage(evalLoss: number, missedMate = false): string {
  const name = evaluationLossName(classifyEvaluationLoss(evalLoss)) ?? EVALUATION_LOSS_NAMES.MISTAKE;
  const cost = missedMate ? 'misses a forced mate' : `loses ${formatPawnLoss(evalLoss)} pawns`;
  return `${name}. That ${cost}. Try another move.`;
}
