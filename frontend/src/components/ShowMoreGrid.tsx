'use client';

import React, { useEffect, useRef } from 'react';
import { CARD_BUTTON } from './BoardCard';

/** How many boards a list draws at first, and how many more each "Show more" adds: one board is hundreds of elements. */
export const BOARD_BATCH = 24;

/** A list of boards drawn a batch at a time. "Show more" moves focus to the first new item. */
export function ShowMoreGrid({ as: Tag = 'div', className, total, shown, busy, onMore, children }: {
  as?: 'div' | 'ul';
  className: string;
  total: number;
  shown: number;
  /** The next batch is loading. */
  busy?: boolean;
  onMore: () => void;
  children: React.ReactNode;
}) {
  const listRef = useRef<HTMLDivElement & HTMLUListElement>(null);
  const focusFrom = useRef<number | null>(null);

  useEffect(() => {
    if (focusFrom.current === null) return;
    const first = listRef.current?.children[focusFrom.current] as HTMLElement | undefined;
    if (!first) return;
    focusFrom.current = null;
    first.tabIndex = -1;
    first.focus();
  });

  return (
    <>
      <Tag ref={listRef} className={className}>{children}</Tag>
      {shown < total && (
        <div className="flex flex-wrap items-center justify-center gap-3 text-caption text-on-surface-variant">
          <span role="status">{`Showing ${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`}</span>
          <button
            type="button"
            className={`${CARD_BUTTON} aria-disabled:opacity-50`}
            aria-disabled={busy}
            onClick={() => {
              if (busy) return;
              focusFrom.current = listRef.current?.children.length ?? null;
              onMore();
            }}
          >
            Show more
          </button>
        </div>
      )}
    </>
  );
}
