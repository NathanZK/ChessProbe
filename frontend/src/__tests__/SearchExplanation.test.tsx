import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SearchExplanation } from '../components/SimilarResults';
import type { SimilarPositionResult, SimilarPositionsResponse } from '../services/api';

const response = (over: Partial<SimilarPositionsResponse> = {}): SimilarPositionsResponse => ({
  queryFen: '8/8/8/8/8/8/8/K6k w - - 0 1',
  candidatesEvaluated: 0,
  shortlistedCandidatesCount: 0,
  engineCompletedCount: 0,
  dynamicSimilarityApplied: true,
  fallbackReason: null,
  queryStatus: 'COMPLETED',
  queryAchievedDepth: 10,
  queryPrincipalVariations: [],
  preparationState: 'READY',
  preparedPositions: 1500,
  totalPositions: 1500,
  checkedPositions: 1500,
  results: [],
  ...over,
});

const show = (over: Partial<SimilarPositionsResponse>, onSearchByStructure = vi.fn()) =>
  render(<SearchExplanation response={response(over)} preparation={null} onRetry={vi.fn()} onSearchByStructure={onSearchByStructure} />);

const RERANK = 'Ordered by similarity only: the engine has not checked these positions in depth.';

describe('why a Dynamic search found nothing', () => {
  it.each<[string, Partial<SimilarPositionsResponse>, string]>([
    ['an engine failure', { fallbackReason: 'ENGINE_FAILED', checkedPositions: 1 }, "We couldn't analyse this position right now."],
    ['preparation still running', { preparationState: 'RUNNING', preparedPositions: 1, totalPositions: 3 }, 'Dynamic search is still getting your games ready: 1 of 3 positions.'],
    ['preparation partly failed', { preparationState: 'PARTLY_FAILED' }, "Some positions couldn't be prepared for similar-position search."],
    ['preparation not started', { preparationState: 'NOT_STARTED', preparedPositions: 0, checkedPositions: 0 }, 'Your games are not ready for Dynamic search yet.'],
    ['moves still being checked', { checkedPositions: 1200, corpusSize: 4, mistakePositionsInCorpus: 0 }, 'Nothing found yet: the moves you played are still being checked (1,200 of 1,500 positions).'],
    ['a line with nothing to compare', { fallbackReason: 'NO_DYNAMIC_TOKENS', checkedPositions: 1 }, "The engine's line for this position gives nothing to compare, so there is nothing to search with."],
    ['no similar line at all', { corpusSize: 0, mistakePositionsInCorpus: 0 }, 'None of your positions has a similar line.'],
    ['no mistake among them', { corpusSize: 7, mistakePositionsInCorpus: 0 }, 'None of your positions with a similar line holds a mistake.'],
    ['mistakes only in the left-out game', { corpusSize: 7, mistakePositionsInCorpus: 1 }, 'The only similar positions with a mistake are in the game you are searching from.'],
    ['an answer without counts', {}, 'No similar positions found for this position.'],
  ])('says so for %s', (_, over, message) => {
    show(over);
    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('offers a structural search when the line gives nothing to compare', () => {
    const onSearchByStructure = vi.fn();
    show({ fallbackReason: 'NO_DYNAMIC_TOKENS' }, onSearchByStructure);
    fireEvent.click(screen.getByRole('button', { name: 'Search by structure' }));
    expect(onSearchByStructure).toHaveBeenCalled();
  });

  it('says what was searched, in the singular and the plural', () => {
    show({ corpusSize: 1204, mistakePositionsInCorpus: 310 });
    expect(screen.getByText('1,204 of your positions have a similar line; 310 hold a mistake.')).toBeInTheDocument();
    show({ corpusSize: 1, mistakePositionsInCorpus: 1 });
    expect(screen.getByText('1 of your positions has a similar line; 1 holds a mistake.')).toBeInTheDocument();
  });

  it('treats a skipped engine check as normal: a note on the results and no "Try again"', () => {
    show({ fallbackReason: 'RERANK_SKIPPED', results: [{} as SimilarPositionResult] });
    expect(screen.getByRole('status')).toHaveTextContent(RERANK);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
