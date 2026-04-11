import { test, expect } from '@playwright/test';
import { shouldIgnoreE2eConsoleError } from './e2e-console-allowlist.mjs';

/**
 * Sustituye la checklist manual de pulido UX (skeleton, a11y toolbar, scroll al cerrar modal).
 * Requiere las mismas variables que `audit.spec.js`.
 */
const e2eEmail = process.env.E2E_EMAIL || '';
const e2ePassword = process.env.E2E_PASSWORD || '';

test.describe('UX / a11y (automated)', () => {
  /* Por defecto Playwright usa 30s; aquí hay esperas de hasta 90s (login + carga en WebKit). */
  test.describe.configure({ timeout: 180_000 });

  test('catálogo: stats, skeleton, teclado en chips, scroll tras modal', async ({ page }) => {
    test.skip(!e2eEmail || !e2ePassword, 'Definí E2E_EMAIL y E2E_PASSWORD (ver .env.example)');

    const consoleErrors = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      if (shouldIgnoreE2eConsoleError(msg)) return;
      consoleErrors.push(msg.text());
    });

    await page.emulateMedia({ reducedMotion: 'reduce' });

    await test.step('login', async () => {
      await page.goto('/');
      await page.getByLabel(/email/i).fill(e2eEmail);
      await page.getByLabel(/password/i).fill(e2ePassword);
      await page.getByRole('button', { name: /entrar|log in/i }).click();
      await page.waitForURL('**/');
      await expect(page.locator('.card-open').first()).toBeVisible({ timeout: 90_000 });
    });

    await test.step('stats-line expone región viva', async () => {
      await expect(page.locator('#stats-line')).toHaveAttribute('aria-live', 'polite');
    });

    await test.step('skeleton y aria-busy al cambiar de lista con red lenta', async () => {
      await page.route('**/rest/v1/list_items**', async (route) => {
        await new Promise((r) => setTimeout(r, 3200));
        await route.continue();
      });
      try {
        await page.locator('[data-list="imdb_top_100_series"]').click();
        await expect(page.locator('#grid .card-skeleton').first()).toBeVisible({ timeout: 4000 });
        await expect(page.locator('#grid')).toHaveAttribute('aria-busy', 'true');
        await expect(page.locator('#grid .card-open').first()).toBeVisible({ timeout: 90_000 });
      } finally {
        await page.unroute('**/rest/v1/list_items**');
      }
    });

    await test.step('flechas en radiogroup de filtros', async () => {
      await page.locator('[data-filter="all"]').click();
      await expect(page.locator('[data-filter="all"]')).toHaveAttribute('aria-checked', 'true');
      const allChip = page.locator('[data-filter="all"]');
      await allChip.focus();
      await expect(allChip).toBeFocused();
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('[data-filter="unwatched"]')).toBeFocused();
      await expect(page.locator('[data-filter="unwatched"]')).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('restaurar scroll al cerrar modal de ficha', async () => {
      await page.locator('[data-filter="all"]').click();
      await page.waitForTimeout(100);
      const targetY = 420;
      await page.evaluate((y) => window.scrollTo(0, y), targetY);
      await expect
        .poll(async () => page.evaluate(() => window.scrollY))
        .toBeGreaterThanOrEqual(targetY - 40);

      /* Playwright hace scroll-into-view antes del clic y mueve la página (~1100px);
         eso rompe la prueba de “restaurar scroll”. click() nativo no añade ese scroll. */
      await page.locator('.card-open').first().evaluate((el) => el.click());
      await expect(page.locator('#detail-modal-backdrop')).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press('Escape');
      await expect(page.locator('#detail-modal-backdrop')).toHaveCount(0, { timeout: 10_000 });

      await expect
        .poll(async () => page.evaluate(() => window.scrollY), { timeout: 15_000 })
        .toBeGreaterThanOrEqual(targetY - 80);
      await expect
        .poll(async () => page.evaluate(() => window.scrollY), { timeout: 15_000 })
        .toBeLessThanOrEqual(targetY + 80);
    });

    expect(consoleErrors, JSON.stringify(consoleErrors, null, 2)).toEqual([]);
  });
});
