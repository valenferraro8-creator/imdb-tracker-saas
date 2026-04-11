import { test, expect } from '@playwright/test';
import { shouldIgnoreE2eConsoleError } from './e2e-console-allowlist.mjs';

/**
 * Credenciales solo por entorno (nunca en el repo).
 * Local: definí E2E_EMAIL y E2E_PASSWORD en `.env` (cargado por playwright.config)
 * o exportalas en la shell antes de `npx playwright test`.
 * Si alguna vez commiteaste una contraseña real, rotala en Supabase.
 */
const e2eEmail = process.env.E2E_EMAIL || '';
const e2ePassword = process.env.E2E_PASSWORD || '';

test.describe('Auditoría E2E - IMDb Tracker', () => {
  test.describe.configure({ timeout: 120_000 });

  test('Validación de flujo completo', async ({ page }) => {
    test.skip(!e2eEmail || !e2ePassword, 'Definí E2E_EMAIL y E2E_PASSWORD (ver .env.example)');

    // 1. Iniciar monitoreo de errores ocultos
    const errors = [];
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      if (shouldIgnoreE2eConsoleError(msg)) return;
      errors.push(msg.text());
    });

    // 2. Entrar a la web (vite dev: puerto 5173)
    await page.goto('/');
    await page.getByLabel(/email/i).fill(e2eEmail);
    await page.getByLabel(/password/i).fill(e2ePassword);
    
    // Hacemos clic en el botón de "Log in"
    // Busca "Entrar" o "Log in" (por si algún día tu app arranca en inglés por defecto)
    await page.getByRole('button', { name: /entrar|log in/i }).click();

    // Esperamos a que cargue el dashboard (buscamos algo que esté adentro, como el buscador)
    await page.waitForURL('**/'); // Esto espera a que cambie la URL si es necesario
    await page.waitForTimeout(2000); // Le damos 2 segundos para que cargue la lista de pelis

    // 3. Probar Cambio de Idioma
    // Cambiamos a Inglés y verificamos un texto estático
    await page.selectOption('select', 'en'); // Asumiendo que es el único select o tiene un id
    await expect(page.locator('h1')).toContainText('IMDb Tracker');

    // 4. Búsqueda (#search-input: nth(textbox) puede fallar en WebKit)
    await page.locator('#search-input').fill('The Godfather');
    await page.locator('#search-input').press('Enter');
    await expect(page.locator('.card-open').first()).toBeVisible({ timeout: 20_000 });
 

    // 5–6. Abrir ficha y marcar desde el modal (en la grilla el botón es "Pending", no "Mark")
    await page.locator('.card-open').first().evaluate((el) => el.click());
    await expect(page.locator('#detail-modal-backdrop')).toBeVisible({ timeout: 15_000 });
    const toggleWatch = page.locator('#toggle-modal-watch');
    await toggleWatch.waitFor({ state: 'visible', timeout: 15_000 });
    await toggleWatch.click();
    
    console.log('✅ Click en el botón del modal realizado con éxito');
    
    // Verificamos si hay un trailer cargado (iframe de YouTube)
    const trailer = page.locator('iframe[src*="youtube"]');
    if (await trailer.count() === 0) {
        console.log('⚠️ Aviso: Esta película no tiene trailer cargado.');
    }

    // 7. Simular Calificación (Las 5 estrellas)
    // Hacemos clic en la 4ta estrella (índice 3 si empieza en 0)
    const estrellas = page.locator('.star-rating .star');
    if (await estrellas.count() > 0) {
        await estrellas.nth(3).click();
        console.log('✅ Calificación enviada');
    }

    // 8. Cerrar y verificar estado visual
    await page.keyboard.press('Escape');
    
    // Si hay errores de consola, el test fallará al final
    expect(errors, JSON.stringify(errors, null, 2)).toEqual([]);
  });
});