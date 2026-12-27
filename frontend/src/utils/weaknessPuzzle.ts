import { getClusterPositions, type ClusterMemberPosition, type WeaknessResponse } from '@/services/api';
import { BOARD_BATCH } from '@/components/ShowMoreGrid';
import type { Puzzle } from '@/types/puzzle';

export function sideOf(weakness: WeaknessResponse): 'WHITE' | 'BLACK' {
  return weakness.playerColor ?? (weakness.fen?.split(' ')[1] === 'b' ? 'BLACK' : 'WHITE');
}

export function adaptWeaknessToPuzzle(
  weakness: WeaknessResponse,
  fallbackColor: 'WHITE' | 'BLACK' = 'WHITE'
): Puzzle {
  const fenTurn = weakness.fen ? weakness.fen.split(' ')[1] : undefined;
  const playerColor: 'WHITE' | 'BLACK' =
    fenTurn === 'b' ? 'BLACK' : fenTurn === 'w' ? 'WHITE' : fallbackColor;

  return {
    puzzleId: weakness.positionId,
    positionId: weakness.positionId,
    source: 'weakness',
    fen: weakness.fen,
    playerColor,
    targetMove: weakness.bestMove || '',
    openingTitle: 'Weakness Position',
    acceptableMoves: weakness.acceptableMoves || [],
    movesPlayed: weakness.movesPlayed || [],
    priority: weakness.priority,
    timesReached: weakness.timesReached,
    mistakeCount: weakness.mistakeCount,
    mistakeRate: weakness.mistakeRate,
    gameUrls: weakness.gameUrls || [],
    evalCp: typeof weakness.evalCp === 'number' ? weakness.evalCp : undefined,
  };
}

/**
 * Pages `from` to `to` (exclusive) of a cluster's positions, BOARD_BATCH to a page. All of them come from one
 * build: a rebuild makes the read fail with CLUSTER_SUPERSEDED. Throws rather than return a short list.
 */
export async function fetchClusterPositionPages(
  clusterId: string,
  options: { accountId?: string },
  from: number,
  to: number
): Promise<{ positions: ClusterMemberPosition[]; total: number; hasNext: boolean; withdrawn: string[] }> {
  const positions: ClusterMemberPosition[] = [];
  let total = 0;
  let hasNext = true;
  let withdrawn: string[] = [];
  for (let page = from; page < to && hasNext; page++) {
    const data = await getClusterPositions(clusterId, { ...options, size: BOARD_BATCH, page });
    const batch = data.positions || [];
    hasNext = Boolean(data.hasNext);
    positions.push(...batch);
    withdrawn = data.withdrawnPositionIds ?? [];
    total = data.totalElements ?? positions.length;
    if (hasNext && batch.length === 0) {
      throw new Error('Inconsistent pagination metadata: empty page received with hasNext=true');
    }
    // Every page before `from` was full.
    const retrieved = (from * BOARD_BATCH) + positions.length;
    if (!hasNext && retrieved < total) {
      throw new Error(`Incomplete playlist: retrieved ${retrieved} of ${total} positions`);
    }
  }
  return { positions, total, hasNext, withdrawn };
}
