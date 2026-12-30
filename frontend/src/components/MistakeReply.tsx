import React, { useRef } from 'react';
import type { MistakeExplanation } from '@/services/api';
import { describeIdea } from '@/utils/mistakeIdea';

export interface MistakeReplyProps {
  move: string;
  explanation: MistakeExplanation | null | undefined;
  /** How many of the reply's moves the board shows; null while it shows the puzzle. */
  shown: number | null;
  onShow: (moves: number | null) => void;
}

const BUTTON = 'cursor-pointer rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-caption font-bold text-slate-200 transition hover:bg-slate-700 disabled:cursor-default disabled:opacity-40';

/** What is said when no idea can be: never that there is none when one is only kept back, as it gives the answer away. */
function withoutIdea({ reply, idea }: MistakeExplanation, move: string): string {
  if (idea) return `ChessProbe knows what ${move} missed, and tells you once you solve this: it would give the answer away.`;
  return reply.length > 0 ? `A strong answer to ${move} is ${reply[0]}.` : `ChessProbe found no single answer that punishes ${move}.`;
}

/** What a wrong move allows: the opponent's answer, playable on the board, and the idea behind it if one is sure. */
export function MistakeReply({ move, explanation, shown, onShow }: MistakeReplyProps) {
  const panel = useRef<HTMLDivElement>(null);
  if (explanation === null) return null;
  const reply = explanation?.reply ?? [];
  const idea = explanation?.idea && !explanation.idea.revealsBestMove ? describeIdea(explanation.idea, move) : null;
  // The pressed button goes away with the change, so the focus stays on the panel.
  const show = (moves: number | null) => {
    onShow(moves);
    panel.current?.focus();
  };
  return (
    <div ref={panel} tabIndex={-1} data-testid="mistake-reply" className="mt-2 focus:outline-none space-y-2 rounded-xl border border-slate-700 bg-slate-950/60 p-3 text-caption text-slate-200">
      <div role="status" className="space-y-1">
        {!explanation && <p className="text-slate-400">{`Looking for a strong answer to ${move}…`}</p>}
        {idea && <p className="font-semibold">{idea.what}</p>}
        {explanation && !idea && <p>{withoutIdea(explanation, move)}</p>}
        {idea && <p className="text-slate-400">{`Next time: ${idea.next}`}</p>}
      </div>
      {reply.length > 0 && (shown === null ? (
        <button type="button" className={BUTTON} onClick={() => show(1)}>{`Show ${reply[0]} on the board`}</button>
      ) : (
        <div className="space-y-2">
          <p data-mono>
            {move}
            {reply.map((san, index) => (
              <span key={index} className={index === shown - 1 ? 'font-bold text-white' : 'text-slate-400'}>{` ${san}`}</span>
            ))}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BUTTON} disabled={shown === 0} onClick={() => onShow(shown - 1)}>Previous</button>
            <button type="button" className={BUTTON} disabled={shown === reply.length} onClick={() => onShow(shown + 1)}>Next</button>
            <button type="button" className={BUTTON} onClick={() => show(null)}>Back to the puzzle</button>
          </div>
        </div>
      ))}
    </div>
  );
}
