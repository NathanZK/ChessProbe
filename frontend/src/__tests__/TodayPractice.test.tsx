import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TodayPractice } from '@/components/TodayPractice';
import * as api from '@/services/api';

vi.mock('@/services/api', () => ({ fetchPracticeSince: vi.fn() }));

const read = (practised: number, solvedFirstTime = 0) =>
  vi.mocked(api.fetchPracticeSince).mockResolvedValue({ practised, solvedFirstTime, missed: practised - solvedFirstTime });

const open = (hasProgress = true, onGoToPractice = vi.fn()) =>
  render(<TodayPractice accountId="a1" hasProgress={hasProgress} onGoToPractice={onGoToPractice} />);

afterEach(() => vi.clearAllMocks());

describe('today\'s practice on Progress', () => {
  it('counts what was practised since local midnight', async () => {
    read(6, 4);
    open();
    expect(await screen.findByText('Today you practised 6 positions: 4 solved first time, 2 missed. Games you play from now on will show whether it helped.')).toBeInTheDocument();
    const since = vi.mocked(api.fetchPracticeSince).mock.calls[0][1];
    expect([since.getHours(), since.getMinutes(), since.toDateString()]).toEqual([0, 0, new Date().toDateString()]);
  });

  it('offers practice to someone with progress and nothing today', async () => {
    read(0);
    const go = vi.fn();
    open(true, go);
    expect(await screen.findByText("You haven't practised today.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Practice Puzzles' }));
    expect(go).toHaveBeenCalled();
  });

  it.each([
    ['nothing was ever practised', () => read(0), false],
    ['the read fails', () => vi.mocked(api.fetchPracticeSince).mockRejectedValue(new Error('down')), true],
  ])('says nothing when %s', async (_, arrange, hasProgress) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    arrange();
    const { container } = open(hasProgress);
    await waitFor(() => expect(api.fetchPracticeSince).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
