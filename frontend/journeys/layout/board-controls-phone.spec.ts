import { test, expect } from '@playwright/test';
import { setupJourneyApiMocks, DEFAULT_MOCK_PUZZLE } from '../fixtures/mockApi';

for (const width of [375, 320]) {
  test(`every button under the practice board is on screen at ${width} px wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    await setupJourneyApiMocks(page, { authenticated: true, puzzles: [DEFAULT_MOCK_PUZZLE] });
    await page.goto('/#puzzles');
    const similar = page.getByRole('button', { name: 'Find similar positions' });
    await expect(similar).toBeVisible();

    const buttons = await similar.locator('xpath=../..').getByRole('button').all();
    expect(buttons.length).toBeGreaterThan(4);
    for (const button of buttons) {
      const box = (await button.boundingBox())!;
      expect(box.x, `${await button.innerText()} starts on screen`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `${await button.innerText()} ends on screen`).toBeLessThanOrEqual(width);
    }
  });
}
