import { useEffect, useRef, useState } from 'react';
import { explainMistake, type MistakeExplanation } from '@/services/api';

/** The move that missed, the position it was played in, and the moves that would have been right there. */
export interface Mistake {
  fen: string;
  move: string;
  answers: string[];
}

const bare = (san: string) => san.replace(/[+#]$/, '');

/** [explanation] with its line cut where the player would play one of [answers] after all: that gives the puzzle away. */
function withoutAnswers(explanation: MistakeExplanation, answers: string[]): MistakeExplanation {
  const known = answers.map(bare);
  const given = explanation.reply.findIndex((san, ply) => ply % 2 === 1 && known.includes(bare(san)));
  return given < 0 ? explanation : { ...explanation, reply: explanation.reply.slice(0, given) };
}

/**
 * What `mistake` allowed or missed: undefined while the engine looks, null when it could not be asked. Asks one at a
 * time, and never for a mistake that another has replaced meanwhile.
 */
export function useMistakeExplanation(mistake: Mistake | null): MistakeExplanation | null | undefined {
  const [answer, setAnswer] = useState<{ mistake: Mistake; explanation: MistakeExplanation | null } | null>(null);
  const asking = useRef<Promise<void>>(Promise.resolve());
  const answered = !!mistake && !!answer && (answer.mistake === mistake
    // The same miss again needs no second search, unless the first one failed.
    || (!!answer.explanation && answer.mistake.fen === mistake.fen && answer.mistake.move === mistake.move));
  useEffect(() => {
    if (!mistake || answered) return;
    let current = true;
    asking.current = asking.current.then(async () => {
      if (!current) return;
      const explanation = await explainMistake(mistake.fen, mistake.move);
      setAnswer({ mistake, explanation: explanation && withoutAnswers(explanation, mistake.answers) });
    });
    return () => {
      current = false;
    };
  }, [mistake, answered]);
  return answered ? answer.explanation : undefined;
}
