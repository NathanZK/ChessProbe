import React from 'react';
import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImportGamesView } from '../components/ImportGamesView';
import * as api from '../services/api';
import { activeJobStore } from '../utils/browserStores';

vi.mock('../services/api', async () => ({
  ...(await vi.importActual<typeof import('../services/api')>('../services/api')),
  fetchLatestImport: vi.fn(),
  pollJobStatus: vi.fn(),
  fetchSimilarityPreparation: vi.fn(() => Promise.resolve({ state: 'READY', preparedPositions: 0, totalPositions: 0 })),
}));

const account = { id: 'acc-A', platform: 'CHESS_COM', username: 'player1' } as api.AccountSummary;
const job = (over: Partial<api.JobStatusResponse>): api.JobStatusResponse => ({
  jobId: 'job-1',
  status: 'COMPLETED',
  gamesImported: 7,
  gamesSkipped: 0,
  gamesFound: 7,
  accountId: 'acc-A',
  ...over,
});

const open = async () => {
  render(
    <ImportGamesView
      sessionStatus="authenticated"
      accountStatus="connected"
      connectedAccount={account}
      connectedAccountId="acc-A"
      connectedUsername="player1"
    />
  );
  await act(async () => {});
};

describe('the Import page with no record of its own (#979)', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('chessecho_session_user', 'user-1');
    activeJobStore.set(null);
    vi.clearAllMocks();
  });

  it('shows an import that finished', async () => {
    vi.mocked(api.fetchLatestImport).mockResolvedValue(job({}));
    await open();
    expect(api.fetchLatestImport).toHaveBeenCalledWith('acc-A');
    expect(screen.getByText('Import finished')).toBeInTheDocument();
  });

  it('shows an import that is still running, and does not offer to start another', async () => {
    vi.mocked(api.fetchLatestImport).mockResolvedValue(job({ status: 'PROCESSING' }));
    await open();
    expect(screen.getByText('An import for this account is already running.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Import Job Active/ })).toBeDisabled();
  });

  it('shows an import that was interrupted', async () => {
    vi.mocked(api.fetchLatestImport).mockResolvedValue(job({ status: 'FAILED', failureReason: 'INTERRUPTED' }));
    await open();
    expect(screen.getByText('The import stopped before it finished. Try again.')).toBeInTheDocument();
  });

  it('keeps the record it has, without asking', async () => {
    activeJobStore.set(job({ jobId: 'mine' }));
    await open();
    expect(api.fetchLatestImport).not.toHaveBeenCalled();
  });

  it.each([
    ['there was never one', () => vi.mocked(api.fetchLatestImport).mockResolvedValue(null)],
    ['the server does not answer', () => vi.mocked(api.fetchLatestImport).mockRejectedValue(new Error('down'))],
  ])('says "No import to show." when %s', async (_, arrange) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    arrange();
    await open();
    expect(screen.getByText('No import to show.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start Import' })).toBeEnabled();
  });
});
