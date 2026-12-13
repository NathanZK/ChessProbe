'use client';

import React from 'react';
import { ChessBoardView } from './ChessBoardView';
import { evaluationLossLabel, type EvaluationLossSeverity } from '@/utils/severityNames';

/** The one band ramp (red, orange, yellow, green). Hex so computed colours stay readable as rgb(). */
export const BAND_BORDER: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'border-[#ef4444]',
  MISTAKE: 'border-[#f97316]',
  INACCURACY: 'border-[#eab308]',
  NO_CONCERN: 'border-[#22c55e]',
};

/** The same ramp as fills, for the bars that draw a share in a band's colour. */
export const BAND_FILL: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'bg-[#ef4444]',
  MISTAKE: 'bg-[#f97316]',
  INACCURACY: 'bg-[#eab308]',
  NO_CONCERN: 'bg-[#22c55e]',
};

/** A tint of the same ramp for a banded card's header strip. */
const BAND_TINT: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'border-[#ef4444]/40 bg-[#ef4444]/10',
  MISTAKE: 'border-[#f97316]/40 bg-[#f97316]/10',
  INACCURACY: 'border-[#eab308]/40 bg-[#eab308]/10',
  NO_CONCERN: 'border-[#22c55e]/40 bg-[#22c55e]/10',
};

/** The same ramp for a variation's band name. */
const BAND_TEXT: Partial<Record<EvaluationLossSeverity, string>> = {
  BLUNDER: 'text-[#ef4444]',
  MISTAKE: 'text-[#f97316]',
  INACCURACY: 'text-[#eab308]',
  NO_CONCERN: 'text-[#22c55e]',
};

/** A variation writes its band's name in the band's colour (J01); other cards in the muted text colour. */
const bandLabelClass = (band: EvaluationLossSeverity | null | undefined, variationId?: string) =>
  (variationId && band && BAND_TEXT[band]) || 'text-on-surface-variant';

export interface BoardCardProps {
  fen: string;
  orientation: 'WHITE' | 'BLACK';
  /** Colours the board's border and writes the band's name beside it. */
  band?: EvaluationLossSeverity | null;
  badge: React.ReactNode;
  /** A caption above the board. */
  boardLabel?: string;
  /** A pointer shortcut; the same action must also be a button in `actions`. */
  onBoardClick?: () => void;
  /** Makes this the small card of one variation: its band colours the whole card and is always named. */
  variationId?: string;
  headline?: React.ReactNode;
  /** Colours the headline (for example a result) from the card's own state. */
  headlineClass?: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}

/** The badge row. A banded card tints it with the band's colour and bleeds it to the card's edge. */
function CardHeader({
  badge,
  headline,
  headlineClass,
  band,
}: {
  badge: React.ReactNode;
  headline?: React.ReactNode;
  headlineClass?: string;
  band?: EvaluationLossSeverity | null;
}) {
  const tint = band ? BAND_TINT[band] : undefined;
  return (
    <div
      className={`flex items-center justify-between gap-2 border-b text-caption ${
        tint ? `-mx-4 -mt-4 rounded-t-[15px] px-4 pb-3 pt-3 ${tint}` : 'border-outline-variant pb-3'
      }`}
    >
      <span className="rounded-full border border-outline-variant bg-surface-container px-2.5 py-0.5 font-semibold text-on-surface">{badge}</span>
      {headline && <span className={`font-semibold ${headlineClass ?? 'text-on-surface-variant'}`}>{headline}</span>}
    </div>
  );
}

/** The one card with a board on it. Pages supply the badge, stats and actions; the card holds no page data. */
export function BoardCard({ fen, orientation, band, badge, headline, headlineClass, children, actions, boardLabel, onBoardClick, variationId }: BoardCardProps) {
  const bandBorder = band ? BAND_BORDER[band] : undefined;
  return (
    <article
      data-testid="board-card"
      data-variation-id={variationId}
      data-band={variationId ? band ?? 'UNEVALUATED' : undefined}
      className={`flex flex-col gap-3 rounded-2xl bg-surface-container-low p-4 shadow-md ${variationId ? `border-2 ${bandBorder ?? 'border-outline-variant'}` : 'border border-outline-variant'}`}
    >
      <CardHeader badge={badge} headline={headline} headlineClass={headlineClass} band={variationId ? undefined : band} />
      <div className="mx-auto w-full max-w-[260px]">
        {boardLabel && <p className="pb-1 text-center text-caption text-on-surface-variant">{boardLabel}</p>}
        <div data-testid="board-card-board" data-band={band ?? undefined} onClick={onBoardClick} className={`${onBoardClick ? 'cursor-pointer ' : ''}aspect-square w-full overflow-hidden rounded-lg border-4 ${bandBorder ?? 'border-outline-variant'}`}>
          <ChessBoardView fen={fen} boardOrientation={orientation} allowDragging={false} containerClassName="w-full h-full" frameClassName="w-full h-full" />
        </div>
        {(bandBorder || variationId) && (
          <p className={`pt-1 text-center text-caption ${bandLabelClass(band, variationId)}`}>{evaluationLossLabel(band)}</p>
        )}
      </div>
      <div className="space-y-1 text-caption text-on-surface-variant">{children}</div>
      {actions && <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-outline-variant pt-3 text-caption">{actions}</div>}
    </article>
  );
}

/** A board card's one leading line: who played, how long the decision took, how often the move went wrong. */
export const CARD_LEAD = 'text-section font-bold leading-tight text-on-surface';

/** Leaving the app for Chess.com. In-app actions stay buttons. min-h-6 keeps a 24 px target. */
export const CARD_LINK = 'inline-flex min-h-6 items-center font-semibold text-primary hover:underline';

export type CardStatusTone = 'idle' | 'running' | 'partial' | 'done';
const STATUS_STYLE: Record<CardStatusTone, { band: string; dot: string }> = {
  idle: { band: 'border-outline-variant bg-surface-container text-on-surface-variant', dot: 'border border-outline' },
  running: { band: 'border-primary/40 bg-primary/10 text-primary', dot: 'bg-primary' },
  partial: { band: 'border-dashed border-primary/50 bg-primary/5 text-primary', dot: 'border-2 border-primary' },
  done: { band: 'border-primary/40 bg-primary/15 text-primary', dot: 'bg-primary' },
};

/** Where a card's own work stands, in words on a tinted band; the dot repeats it and is hidden from assistive technology. */
export function CardStatus({ tone, children }: { tone: CardStatusTone; children: string }) {
  const style = STATUS_STYLE[tone];
  return (
    <p className={`mt-1 flex items-center gap-2 rounded-md border px-2.5 py-1.5 font-semibold ${style.band}`}>
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${style.dot}`} />
      {children}
    </p>
  );
}

export const CARD_BUTTON = 'rounded-lg border border-outline-variant px-3 py-1.5 font-semibold text-on-surface-variant hover:text-on-surface transition cursor-pointer';
export const CARD_PRIMARY_BUTTON = 'rounded-lg bg-primary-container hover:bg-primary px-3 py-1.5 font-bold text-on-primary-container transition cursor-pointer';
