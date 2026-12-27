import { cpSync, existsSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { prepare, read } from '../support/journeyEnv';
import { APP_EXECUTABLE, expect, expectNoProcesses, installRoot, test } from './app';

/*
 * The application without its engine. The engine cannot be taken out of the packaged application without changing
 * the build, so a copy of the application is made in a temporary folder, the engine is deleted from the copy, and
 * the copy is started on a data directory of its own. The copy (about 500 MB) is removed afterwards.
 *
 * Agreed behaviour (docs/architecture/desktop.md, "Readiness and engine"): the application still opens, a failure
 * to start the engine "is reported in words", and nothing that needs the engine hangs.
 */

type Status = { ready: boolean; engine: { available: boolean; message: string | null } };
type AnalysisStatus = { state: string };
type GameAnalysis = { analysisStatus: string; movesAnalysed: number };

test('engine missing: the application opens and says the engine could not be started, and an analysis is refused with the reason', async ({ desktop }) => {
  if (desktop.running) await desktop.quit();
  const work = desktop.temporaryDir('noengine');
  const root = installRoot(APP_EXECUTABLE);
  const copy = join(work, 'app');
  const executable = join(copy, relative(root, APP_EXECUTABLE));
  const resources = process.platform === 'darwin' ? join(copy, 'Contents', 'Resources') : join(copy, 'resources');
  const engine = join(resources, 'engine', process.platform === 'win32' ? 'stockfish.exe' : 'stockfish');
  const dataDir = join(work, 'data');
  {
    // The bundle's own symbolic links must stay links, or the copy does not start.
    cpSync(root, copy, { recursive: true, verbatimSymlinks: true });
    expect(existsSync(engine), `the bundled engine at ${relative(copy, engine)}`).toBe(true);
    rmSync(engine);

    desktop.preparePort(dataDir);
    await desktop.launch({ executable, dataDir });
    const page = desktop.page;

    // 1. It opens, and says on every page that the engine could not be started, with the reason.
    await expect(page.getByRole('heading', { name: /Recurring Weakness Library/i })).toBeVisible();
    const status = await read<Status>(page, '/desktop/status');
    expect(status.ready, 'the backend is ready').toBe(true);
    expect(status.engine.available, 'the engine').toBe(false);
    expect(status.engine.message, 'the reason, in words').toBeTruthy();
    const notice = page.getByRole('alert').filter({ hasText: 'The chess engine could not be started, so analysis is unavailable.' });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(status.engine.message ?? '');
    await page.goto('/#import', { waitUntil: 'domcontentloaded' });
    await expect(notice).toBeVisible();

    // 2. What needs no engine still works: the games are imported.
    await prepare(page, 'imported');

    // 3. "Analyze my games" is refused at once and says why; there is nothing to try again without an engine (#980).
    const refusal = page.getByText('The chess engine is not available, so nothing can be analysed.');
    await page.goto('/#weakness-analysis', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Analyze my games' }).click();
    await expect(refusal).toBeVisible();
    await expect(page.getByRole('button', { name: 'Analyze my games' })).toHaveCount(0);
    await expect(page.getByText(/Analysing your games…/)).toHaveCount(0);
    const accountId = (await read<{ id: string }[]>(page, '/accounts'))[0].id;
    expect((await read<AnalysisStatus>(page, `/analysis/status?accountId=${accountId}`)).state).toBe('NOT_ANALYSED');
    await expect(notice).toBeVisible();

    // 4. Analysing one game is refused the same way: nothing is analysed and it stays unanalysed.
    await page.goto('/#game-analysis', { waitUntil: 'domcontentloaded' });
    const listed = await read<{ content: { id: string }[] }>(page, `/games?accountId=${accountId}&page=0&size=50&sort=playedAt,desc`);
    await page.locator('[data-testid="board-card"]').first().getByRole('button', { name: 'Analyze', exact: true }).click();
    const gameAnalysis = () => read<GameAnalysis>(page, `/games/${listed.content[0].id}/analysis`);
    await expect(page.getByRole('status').filter({ hasText: /^Analysing your game…/ })).toHaveCount(0, { timeout: 120_000 });
    await expect.poll(async () => (await gameAnalysis()).analysisStatus, { message: 'the game analysis ends', timeout: 120_000 }).toBe('NOT_ANALYZED');
    expect((await gameAnalysis()).movesAnalysed, 'moves analysed without an engine').toBe(0);
    await expect(refusal).toBeVisible();
    await expect(notice).toBeVisible();

    await desktop.quit(10_000);
    await expectNoProcesses(copy, 10_000);
    rmSync(work, { recursive: true, force: true });
  }
});
