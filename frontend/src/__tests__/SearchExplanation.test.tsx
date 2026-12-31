import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

const ORDERED = 'Every position here has been analysed to depth 10, and they are ordered by how alike those lines are.';
const result = (over: Partial<SimilarPositionResult> = {}) => ({ achievedDepth: 10, ...over }) as SimilarPositionResult;

describe('why a Dynamic search found nothing', () => {
  it.each<[string, Partial<SimilarPositionsResponse>, string]>([
    ['an engine failure', { fallbackReason: 'ENGINE_FAILED', checkedPositions: 1 }, "We couldn't analyse this position right now."],
    ['preparation still running', { preparationState: 'RUNNING', preparedPositions: 1, totalPositions: 3 }, 'Dynamic search is still getting your games ready: 1 of 3 positions.'],
    ['preparation partly failed', { preparationState: 'PARTLY_FAILED' }, "Some positions couldn't be prepared for similar-position search."],
    ['preparation not started', { preparationState: 'NOT_STARTED', preparedPositions: 0, checkedPositions: 0 }, 'Your games are not ready for Dynamic search yet.'],
    ['a line with nothing to compare', { fallbackReason: 'NO_DYNAMIC_TOKENS', checkedPositions: 1 }, "The engine's line for this position gives nothing to compare, so there is nothing to search with."],
    ['no similar line at all', { corpusSize: 0, mistakePositionsInCorpus: 0 }, 'None of your positions has a similar line. A line is similar when it is at least half as close as an identical line would be, going by which pieces move, what they take and what they attack. Rare features count more than common ones.'],
    ['matches only in the left-out game', { corpusSize: 7, mistakePositionsInCorpus: 1 }, 'The only similar positions are in the game you are searching from.'],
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
    expect(screen.getByText(/^A line is similar when it is at least half as close as an identical line would be/)).toBeInTheDocument();
    show({ corpusSize: 1, mistakePositionsInCorpus: 1 });
    expect(screen.getByText('1 of your positions has a similar line; 1 holds a mistake.')).toBeInTheDocument();
  });

  it('treats a skipped engine check as normal: a note on the results and no "Try again"', () => {
    show({ fallbackReason: 'RERANK_SKIPPED', results: [result()] });
    expect(screen.getByRole('status')).toHaveTextContent(`${ORDERED} They were not compared again at a greater depth.`);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    // Every match has had the depth-10 analysis (F224).
    expect(document.body).not.toHaveTextContent(/not checked|without the engine/);
  });

  it('says when the closest matches were compared at a greater depth, and when no deeper look was possible', () => {
    show({ results: [result({ achievedDepth: 16 }), result()] });
    expect(screen.getByText(`${ORDERED} The closest were compared again at depth 16.`)).toBeInTheDocument();
    show({ fallbackReason: 'CAPACITY_EXCEEDED', results: [result()] });
    expect(screen.getByRole('status')).toHaveTextContent(`${ORDERED} The deeper comparison isn't available right now.`);
  });

  it('says that mistakes come first only when one is listed, and that some may be unmarked while moves are unchecked', () => {
    show({ results: [result({ mistake: true }), result()] });
    expect(screen.getByText('Similar positions where you made a mistake come first.')).toBeInTheDocument();
    cleanup();
    show({ results: [result()], checkedPositions: 1200 });
    expect(screen.queryByText(/come first/)).not.toBeInTheDocument();
    expect(screen.getByText('The moves you played are still being checked (1,200 of 1,500 positions), so some mistakes are not marked yet.')).toBeInTheDocument();
  });
});
