import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyzeGamesControl } from '../components/AnalyzeGamesControl';
import { ENGINE_UNAVAILABLE } from '../services/api';
import type { AccountAnalysisControl } from '../hooks/useAccountAnalysis';

const control = (state: 'NOT_ANALYSED' | 'ANALYSED'): AccountAnalysisControl => ({
  status: { state, newGamesSinceAnalysis: 0 }, needsToken: false, isStarting: false, startError: null, start: vi.fn(),
});

describe('AnalyzeGamesControl', () => {
  afterEach(cleanup);

  it.each(['NOT_ANALYSED', 'ANALYSED'] as const)('says which positions the analysis covers when %s', (state) => {
    render(<AnalyzeGamesControl analysis={control(state)} />);
    expect(screen.getByText('This covers positions you have reached 5 times or more. To check a whole game, open it in My Games.')).toBeInTheDocument();
  });

  it('offers no retry when there is no engine', () => {
    render(<AnalyzeGamesControl analysis={{ ...control('NOT_ANALYSED'), startError: ENGINE_UNAVAILABLE }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('The chess engine is not available, so nothing can be analysed.');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
