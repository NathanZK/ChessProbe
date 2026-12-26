import { classifyEvaluationLoss, EVALUATION_LOSS_NAMES, evaluationLossName } from '@/utils/severityNames';
import { formatPawnLoss } from '@/utils/formatters';

export type MoveVerdict = 'best' | 'good' | 'inaccuracy' | 'mistake' | 'blunder' | 'unscored';

export interface MoveEvaluationFacts {
  evalLoss?: number | null;
  /** Null when the engine cannot compare moves (a forced mate). */
  evalCp?: number | null;
  isBest: boolean;
}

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
  if (isSeriousMistake(verdict)) return `${name}. ${move} loses ${loss} pawns compared with the best move.`;
  return `${name}. It loses ${loss} pawns compared with the best move${bestMove ? ` (${bestMove})` : ''}.`;
}

/** What blindfold training says about a move it refuses to play. */
export function refusedMoveMessage(evalLoss: number): string {
  const name = evaluationLossName(classifyEvaluationLoss(evalLoss)) ?? EVALUATION_LOSS_NAMES.MISTAKE;
  return `${name}. That loses ${formatPawnLoss(evalLoss)} pawns. Try another move.`;
}
