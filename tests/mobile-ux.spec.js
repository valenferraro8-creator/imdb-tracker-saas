import { test, expect } from '@playwright/test';
import { shouldIgnoreE2eConsoleError } from './e2e-console-allowlist.mjs';

const e2eEmail = process.env.E2E_EMAIL || '';
const e2ePassword = process.env.E2E_PASSWORD || '';

test.describe('Mobile UX — catálogo y modal', () => {
  test.describe.configure({ timeout: 120_000 });

  test('meta abre ficha; ver más no recarga iframe del trailer', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'Mobile Chrome', 'Solo viewport móvil (proyecto Mobile Chrome)');
    test.skip(!e2eEmail || !e2ePassword, 'Definí E2E_EMAIL y E2E_PASSWORD (ver .env.example)');

    const errors = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      if (shouldIgnoreE2eConsoleError(msg)) return;
      errors.push(msg.text());
    });

    await page.goto('/');
    await page.getByLabel(/email/i).fill(e2eEmail);
    await page.getByLabel(/password/i).fill(e2ePassword);
    await page.getByRole('button', { name: /entrar|log in/i }).click();

    await page.waitForTimeout(2000);
    await page.locator('#search-input').fill('Godfather');
    await page.locator('#search-input').press('Enter');

    const firstMeta = page.locator('.card .meta').first();
    await expect(firstMeta).toBeVisible({ timeout: 25_000 });
    await firstMeta.click();

    await expect(page.locator('#detail-modal-backdrop')).toBeVisible({ timeout: 20_000 });

    const trailer = page.locator('#detail-modal-backdrop iframe.trailer-embed');
    const hasTrailer = (await trailer.count()) > 0;
    const toggle = page.locator('#toggle-overview-btn');

    if (hasTrailer && (await toggle.count()) > 0) {
      const srcBefore = await trailer.first().getAttribute('src');
      await toggle.click();
      await toggle.click();
      const srcAfter = await trailer.first().getAttribute('src');
      expect(srcAfter, 'El iframe del trailer no debe cambiar de src al expandir/colapsar la sinopsis').toBe(
        srcBefore
      );
    }

    await page.keyboard.press('Escape');
    await expect(page.locator('#detail-modal-backdrop')).toHaveCount(0);

    expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
  });
});
