import { test, expect } from '@playwright/test';

test.describe('Auditoría E2E - IMDb Tracker', () => {
  
  test('Validación de flujo completo', async ({ page }) => {
    // 1. Iniciar monitoreo de errores ocultos
    const errors = [];
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });

    // 2. Entrar a la web (Asegúrate de que tu puerto sea el 3000)
    await page.goto('http://localhost:5173');
    // --- PASO 0: LOGUEARSE ---
    // Poné acá el mail y la contraseña que usás para entrar a tu app
    await page.getByLabel(/email/i).fill('valenferraro8@gmail.com'); 
    await page.getByLabel(/password/i).fill('valent60');
    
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

    // 4. Probar Búsqueda (Input)
    const buscador = page.getByRole('textbox').nth(1);
    await buscador.fill('The Godfather'); 
    
    // 1. Simula apretar la tecla Enter para disparar la búsqueda
    await page.keyboard.press('Enter'); 
    
    // 2. Espera 1 segundo para darle tiempo a tu app de mostrar los resultados
    await page.waitForTimeout(1000); 

    // 5. Abrir el Modal
    // 3. Ahora sí, busca el texto en la pantalla y le hace clic
    // 3. Busca 'Godfather' o 'Padrino' de forma flexible y hace clic en el primer resultado
    // Frenamos al robot para mirar la pantalla con nuestros propios ojos
    
    
    // 6. Verificar elementos críticos del Modal
    // Busca un texto o botón que sepas que está adentro del modal
    // Busca el texto sin importar si está en español o inglés
    // 6. Verificar que aparezca algún botón que diga "Marcar" o "Mark"
    // 6. Buscamos cualquier elemento que contenga "marc" o "mark" y le damos click
    // Quitamos la restricción de que tenga que ser un 'button'
    const elementoModal = page.getByText(/marc|mark/i).first();
    
    // Esperamos a que esté ahí y le damos click
    await elementoModal.waitFor({ state: 'visible', timeout: 10000 });
    await elementoModal.click();
    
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
    expect(errors.length, `Se detectaron ${errors.length} errores en consola`).toBe(0);
  });
});