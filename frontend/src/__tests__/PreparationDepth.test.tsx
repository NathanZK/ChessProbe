import { act, fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClusterStaleness } from '@/components/ClusterStaleness';
import { PreparationDepth } from '@/components/PreparationDepth';
import { useRestartableSimilarityPreparation } from '@/hooks/useSimilarityPreparation';
import * as api from '@/services/api';
import { observePace, timeLeft, type PaceWindow } from '@/utils/preparationPace';

vi.mock('@/services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof api>()),
  fetchSimilarityPreparation: vi.fn(),
  setPreparationDepth: vi.fn(),
}));

const preparation = (patch: Partial<api.SimilarityPreparation> = {}): api.SimilarityPreparation => ({
  state: 'RUNNING', preparedPositions: 0, totalPositions: 100, checkedPositions: 0, depth: 10, ...patch,
});

const after = (...samples: Array<[number, number, Partial<api.SimilarityPreparation>?]>) =>
  samples.reduce<PaceWindow | null>(
    (window, [seconds, preparedPositions, patch]) => observePace(window, preparation({ preparedPositions, ...patch }), seconds * 1000),
    null
  );

afterEach(() => vi.useRealTimers());
beforeEach(() => vi.resetAllMocks());

describe('time left', () => {
  it.each([
    ['only one read', after([0, 0])],
    ['under 30 s', after([0, 0], [29, 50])],
    ['under 5 positions', after([0, 0], [300, 4])],
    ['nothing left', after([0, 0], [60, 100])],
  ])('says nothing with %s', (_, window) => expect(timeLeft(window)).toBeNull());

  it.each([
    ['About 3 minutes left at the current pace.', after([0, 0], [30, 5], [60, 25])],
    ['About 1 minute left at the current pace.', after([0, 0], [60, 50])],
    ['Less than a minute left at the current pace.', after([0, 0], [60, 90])],
    ['About 90 minutes left at the current pace.', after([0, 0], [600, 10])],
    ['About 3 hours left at the current pace.', after([0, 0], [1200, 10])],
  ])('says "%s"', (text, window) => expect(timeLeft(window)).toBe(text));

  it.each([
    ['the depth changes', { depth: 12 }, 20],
    ['the total changes', { totalPositions: 200 }, 20],
    ['the count goes back', {}, 5],
  ])('restarts the window when %s', (_, patch, prepared) => {
    expect(after([0, 0], [60, 10], [120, prepared, patch])).toMatchObject({ startMs: 120_000, startCount: prepared });
  });
});

it('reads again at once after a restart, showing the given answer first', async () => {
  vi.mocked(api.fetchSimilarityPreparation).mockResolvedValue(preparation({ state: 'READY', preparedPositions: 100, checkedPositions: 100 }));
  let hook!: ReturnType<typeof useRestartableSimilarityPreparation>;
  function Probe() {
    hook = useRestartableSimilarityPreparation({ accountId: 'a1' });
    return null;
  }
  render(<Probe />);
  await act(async () => {});
  vi.mocked(api.fetchSimilarityPreparation).mockReturnValue(new Promise(() => {}));
  await act(async () => hook.restart(preparation({ depth: 14 })));
  expect(hook.preparation).toMatchObject({ state: 'RUNNING', depth: 14 });
  expect(api.fetchSimilarityPreparation).toHaveBeenCalledTimes(2);
});

it.each([
  [409, { error: 'DISCOVERY_JOB_CONFLICT' }, 'Wait for the build to finish, then change the depth.'],
  [501, { details: ['Only in the full app.'] }, 'Only in the full app.'],
  [500, {}, 'Could not change the preparation depth (500).'],
])('words a %i refusal', async (status, body, message) => {
  const actual = await vi.importActual<typeof api>('@/services/api');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })));
  await expect(actual.setPreparationDepth('a1', 12)).rejects.toThrow(message);
  vi.unstubAllGlobals();
});

describe('depth chooser', () => {
  const open = (disabled = false) => {
    const onChanged = vi.fn();
    render(<PreparationDepth accountId="a1" depth={10} disabled={disabled} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preparation depth: 10' }));
    return onChanged;
  };
  const select = (value: string) => fireEvent.change(screen.getByRole('combobox', { name: 'Depth' }), { target: { value } });
  const send = () => screen.getByRole('button', { name: /^Prepare again at depth/ });

  it('sends only from the button, and not for the current depth', async () => {
    vi.mocked(api.setPreparationDepth).mockResolvedValue(preparation({ depth: 14 }));
    const onChanged = open();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['10 (default)', '12', '14', '16', '18', '20']);
    expect(send()).toBeDisabled();
    select('14');
    expect(api.setPreparationDepth).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(send()));
    expect(api.setPreparationDepth).toHaveBeenCalledWith('a1', 14);
    expect(onChanged).toHaveBeenCalledWith(preparation({ depth: 14 }));
  });

  it('cannot send while a build runs', () => {
    open(true);
    select('12');
    expect(send()).toBeDisabled();
  });

  it('cannot send twice, and says why it was refused', async () => {
    let refuse!: (error: Error) => void;
    vi.mocked(api.setPreparationDepth).mockReturnValue(new Promise((_, reject) => (refuse = reject)));
    open();
    select('12');
    fireEvent.click(send());
    expect(send()).toBeDisabled();
    await act(async () => refuse(new Error('Wait for the build to finish, then change the depth.')));
    expect(screen.getByRole('alert')).toHaveTextContent('Wait for the build to finish, then change the depth.');
    expect(send()).toBeEnabled();
  });
});

describe('clusters behind the preparation', () => {
  const of = (preparationDepth: number | null, current = false) => ({ built: true, completedAt: null, preparationDepth, current });
  const show = (props: Partial<React.ComponentProps<typeof ClusterStaleness>>) =>
    render(
      <ClusterStaleness types={{ STRUCTURAL: of(10), DYNAMIC: of(10) }} preparation={preparation({ depth: 14, state: 'READY' })}
        built newGames={0} hideButton={false} disabled={false} onRebuild={vi.fn()} {...props} />
    );

  it('says so while preparing, and offers the rebuild that will wait for it', () => {
    show({ preparation: preparation({ depth: 14 }) });
    expect(screen.getByText('These clusters were built at depth 10. Your positions are being prepared at depth 14.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rebuild clusters' })).toBeEnabled();
  });

  it.each(['READY', 'PARTLY_FAILED'] as const)('offers one rebuild once %s, without new games', (state) => {
    show({ preparation: preparation({ depth: 14, state }) });
    expect(screen.getByText('These clusters were built at depth 10. Your positions are now prepared at depth 14.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rebuild clusters' })).toBeEnabled();
  });

  it('keeps one button when there are new games too', () => {
    show({ newGames: 2 });
    expect(screen.getAllByRole('button', { name: 'Rebuild clusters' })).toHaveLength(1);
  });

  it('names each type when their depths differ', () => {
    show({ types: { STRUCTURAL: of(10), DYNAMIC: of(14, true) } });
    expect(screen.getByText(/^Structural clusters were built at depth 10 and Dynamic clusters at depth 14\./)).toBeInTheDocument();
  });

  it('says the engine settings changed when the depth did not', () => {
    show({ types: { STRUCTURAL: of(14), DYNAMIC: of(14) } });
    expect(screen.getByText(/^The engine settings have changed since these clusters were built\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rebuild clusters' })).toBeEnabled();
  });

  it('says nothing when both types are current', () => {
    const { container } = show({ types: { STRUCTURAL: of(14, true), DYNAMIC: of(null, true) } });
    expect(container).toBeEmptyDOMElement();
  });
});
