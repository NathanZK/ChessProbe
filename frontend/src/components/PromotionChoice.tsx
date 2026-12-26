import React from 'react';

const PIECES = [['q', 'Queen'], ['r', 'Rook'], ['b', 'Bishop'], ['n', 'Knight']] as const;
export type PromotionPiece = (typeof PIECES)[number][0];

/** Asks what a pawn becomes; laid over the board's top edge, so the board does not move. */
export function PromotionChoice({ onChoose, onCancel }: { onChoose: (piece: PromotionPiece) => void; onCancel: () => void }) {
  const button = 'cursor-pointer rounded-lg border border-outline-variant px-3 py-1.5 text-caption font-semibold text-on-surface hover:bg-surface-bright';
  return (
    <div className="relative z-20 h-0 !mt-0">
      <div
        role="group"
        aria-label="Promote to"
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel();
        }}
        className="absolute left-1/2 top-2 flex w-max max-w-full -translate-x-1/2 flex-wrap items-center gap-2 rounded-lg border border-outline-variant bg-surface-container-high p-2 shadow-lg"
      >
        <span className="text-caption font-semibold text-on-surface-variant">Promote to</span>
        {PIECES.map(([piece, name], index) => (
          <button key={piece} type="button" autoFocus={index === 0} className={button} onClick={() => onChoose(piece)}>{name}</button>
        ))}
        <button type="button" className={button} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
