const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: './tests', // Dónde están tus pruebas
  use: {
    // Acá le decimos que use el Google Chrome oficial de tu PC
    channel: 'chrome', 
    
    // Si preferís usar Edge, borrá 'chrome' y escribí: 'msedge'
    
    headless: false, // Esto hace que el navegador siempre sea visible (como poner --headed)
    viewport: { width: 1280, height: 720 }, // Tamaño de la ventana
  },
});