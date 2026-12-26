import { useState } from 'react';
import { Chess } from 'chess.js';

/** How much of the hint for one move in one position has been asked for. Another position or move starts over. */
export function useHintSteps(fen: string, target: string | null | undefined) {
  const [asked, setAsked] = useState<{ key: string; step: 1 | 2; shown: boolean } | null>(null);
  const key = `${fen}|${target}`;
  const current = asked?.key === key ? asked : null;

  const find = () => {
    if (!target) return undefined;
    try {
      return new Chess(fen).moves({ verbose: true }).find((move) => move.san === target);
    } catch {
      // A position chess.js cannot read has no hint.
      return undefined;
    }
  };

  return {
    find,
    step: current?.step ?? 0,
    shown: current?.shown ?? false,
    advance: () => setAsked({ key, step: current ? 2 : 1, shown: current?.shown ?? false }),
    show: () => setAsked({ key, step: 2, shown: true }),
  };
}
