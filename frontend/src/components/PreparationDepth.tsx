import React, { useState } from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import { setPreparationDepth, type SimilarityPreparation } from '@/services/api';
import { errorMessageOf } from '@/utils/errorMessage';

const DEPTHS = [10, 12, 14, 16, 18, 20];
const EXPLANATION =
  'How far ahead the engine looks when it prepares your positions. 10 is the fastest. A deeper setting prepares every position again, and each step can take much longer. Whether it finds your weaknesses more accurately has not been established. Your current clusters stay until you rebuild.';

/** The collapsed chooser of how deep an account's positions are prepared. Only its button sends. */
export function PreparationDepth({
  accountId,
  depth,
  disabled,
  onChanged,
}: {
  accountId: string;
  depth: number;
  /** A build is running. */
  disabled: boolean;
  onChanged: (preparation: SimilarityPreparation) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wanted = selected ?? depth;

  const send = async () => {
    setIsSending(true);
    setError(null);
    try {
      onChanged(await setPreparationDepth(accountId, wanted));
      setSelected(null);
      setIsOpen(false);
    } catch (err: unknown) {
      setError(errorMessageOf(err) ?? 'Could not change the preparation depth.');
    }
    setIsSending(false);
  };

  return (
    <div className="space-y-2 text-caption text-on-surface">
      <button type="button" className="underline cursor-pointer" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
        {`Preparation depth: ${depth}`}
      </button>
      {isOpen && (
        <div className="max-w-md space-y-2 rounded-xl border border-outline-variant bg-surface-container-low p-4">
          <label className="flex items-center gap-2">
            Depth
            <select
              className="rounded border border-outline-variant bg-surface px-2 py-1"
              value={wanted}
              onChange={(event) => {
                setSelected(Number(event.target.value));
                setError(null);
              }}
            >
              {DEPTHS.map((value) => (
                <option key={value} value={value}>
                  {value === 10 ? '10 (default)' : value}
                </option>
              ))}
            </select>
          </label>
          <p className="text-on-surface-variant">{EXPLANATION}</p>
          <button
            type="button"
            className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`}
            disabled={disabled || isSending || wanted === depth}
            onClick={() => void send()}
          >
            {`Prepare again at depth ${wanted}`}
          </button>
          {error && <p role="alert" className="text-error">{error}</p>}
        </div>
      )}
    </div>
  );
}
