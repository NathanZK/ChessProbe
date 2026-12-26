import React from 'react';
import { CARD_PRIMARY_BUTTON } from './BoardCard';
import type { AccountAnalysisControl } from '@/hooks/useAccountAnalysis';
import { ENGINE_UNAVAILABLE } from '@/services/api';
import { ANALYSIS_MIN_TIMES_REACHED } from '@/utils/practiceConstants';

const COVERS = `This covers positions you have reached ${ANALYSIS_MIN_TIMES_REACHED} times or more. To check a whole game, open it in My Games.`;

/** Whether there is nothing for the page to list yet, so the control stands in for its content. */
export function replacesContent(analysis: AccountAnalysisControl | undefined): boolean {
  const state = analysis?.status?.state;
  return state === 'NOT_ANALYSED' || state === 'NO_GAMES';
}

/** What the control says and offers about the analysis; a fully analysed account has nothing to do. */
function contentOf(analysis: AccountAnalysisControl): { message?: string; button?: string } | null {
  const { status, needsToken } = analysis;
  if (needsToken) return { button: 'Analyze my games' };
  switch (status?.state) {
    case 'NO_GAMES':
      return { message: 'Import your games to start.' };
    case 'NOT_ANALYSED':
      return { message: "Your games haven't been analysed yet.", button: 'Analyze my games' };
    case 'RUNNING':
      return { message: `Analysing your games… ${status.positionsAnalysed ?? 0} of ${status.positionsTotal ?? 0} positions` };
    case 'STOPPED':
    case 'PARTLY_ANALYSED':
      return { message: 'Analysis stopped.', button: 'Continue' };
    case 'ANALYSED': {
      const count = status.newGamesSinceAnalysis ?? 0;
      if (count === 0) return null;
      return { message: `${count} new ${count === 1 ? 'game' : 'games'} since the last analysis.`, button: 'Analyze new games' };
    }
    default:
      return null;
  }
}

/** The "Analyze my games" control of Exact-Position Analysis. */
export function AnalyzeGamesControl({ analysis, onNavigateImport }: {
  analysis?: AccountAnalysisControl;
  onNavigateImport?: () => void;
}) {
  if (!analysis) return null;
  const state = analysis.status?.state;
  const covers = analysis.needsToken || state === 'NOT_ANALYSED' || state === 'ANALYSED';
  const content = contentOf(analysis);
  if (!content && !covers) return null;
  const { message, button } = content ?? {};
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-outline-variant bg-surface-container-low p-4 text-body text-on-surface">
      {message && <p role="status">{message}</p>}
      {button && analysis.startError !== ENGINE_UNAVAILABLE && (
        <button type="button" className={`${CARD_PRIMARY_BUTTON} disabled:opacity-50`} disabled={analysis.isStarting} onClick={analysis.start}>
          {button}
        </button>
      )}
      {analysis.status?.state === 'NO_GAMES' && (
        <button type="button" className={CARD_PRIMARY_BUTTON} onClick={onNavigateImport}>
          Go to Import
        </button>
      )}
      {covers && <p className="w-full text-caption text-on-surface-variant">{COVERS}</p>}
      {analysis.startError && <p role="alert" className="w-full text-caption text-error">{analysis.startError}</p>}
    </div>
  );
}
