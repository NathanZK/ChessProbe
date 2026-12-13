import React from 'react';
import type { LucideIcon } from 'lucide-react';

/** A page's own panel (filters, search). rounded-xl, so it never reads as a board card. */
export const PANEL = 'space-y-4 rounded-xl border border-outline-variant bg-surface-container-low p-5 shadow-md';

/** The panel's title row: icon, words, divider (the Import page's panel header). */
export function PanelHeader({ icon: Icon, title }: { icon: LucideIcon; title: string }) {
  return (
    <h3 className="flex items-center gap-2 border-b border-outline-variant pb-3 text-body font-bold text-on-surface">
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />
      {title}
    </h3>
  );
}

export const TILE = 'rounded-lg border border-outline-variant bg-surface-container-lowest px-3 py-2';
export const TILE_SELECTED = 'rounded-lg border border-primary/40 bg-primary/10 px-3 py-2';

/** A figure's own box: wraps existing text lines and adds only decoration, an icon before them and an optional meter under. */
export function StatTile({
  icon: Icon,
  selected = false,
  meter,
  children,
}: {
  icon?: LucideIcon;
  selected?: boolean;
  meter?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className={`${selected ? TILE_SELECTED : TILE} space-y-1.5`}>
      <div className="flex items-start gap-2">
        {Icon && <Icon aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />}
        <div className="min-w-0 space-y-0.5">{children}</div>
      </div>
      {meter}
    </div>
  );
}

/** A decorative bar of shares; the numbers it draws are always written beside it. */
export function Meter({ segments, total }: { segments: ReadonlyArray<{ value: number; fill: string }>; total?: number }) {
  const sum = total ?? segments.reduce((n, s) => n + s.value, 0);
  if (!(sum > 0)) return null;
  return (
    <div aria-hidden="true" className="flex h-1.5 overflow-hidden rounded-full bg-surface-container">
      {segments.map((s, i) => (
        <div key={i} className={s.fill} style={{ width: `${Math.min(100, Math.max(0, (s.value / sum) * 100))}%` }} />
      ))}
    </div>
  );
}

/** Import's status pill, for a word that carries a state (severity, trend). */
export const PILL = 'inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-caption font-bold tracking-wide';
export const PILL_TONE = {
  good: 'border-primary/30 bg-primary/20 text-primary',
  bad: 'border-error-container/30 bg-error-container/20 text-error',
  warn: 'border-amber-accent/30 bg-amber-accent/20 text-amber-accent',
  neutral: 'border-outline-variant bg-surface-container text-on-surface-variant',
} as const;
