"""
Resuelve la ruta del Chromium instalado por Playwright (`playwright install chromium`).
browser-use puede fallar si usa otro binario o si Chromium no está instalado.
"""

from __future__ import annotations

import logging
from pathlib import Path

logger = logging.getLogger(__name__)


def resolve_playwright_chromium_executable() -> Path | None:
    """
    Devuelve la ruta al ejecutable de Chromium de Playwright, o None si no está disponible.

    Debe llamarse en hilo principal **sin** `asyncio.run()` activo: `sync_playwright()` no es
    compatible dentro del bucle asyncio (Playwright lo rechaza y rompe el arranque).
    """
    import asyncio

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        pass
    else:
        logger.error(
            "resolve_playwright_chromium_executable() no debe ejecutarse dentro de async "
            "(p. ej. dentro de async def main). Llámala antes de asyncio.run()."
        )
        return None

    try:
        from playwright.sync_api import sync_playwright
    except ImportError as e:
        logger.warning("Playwright no importable: %s", e)
        return None

    try:
        with sync_playwright() as p:
            exe = p.chromium.executable_path
            if not exe:
                return None
            path = Path(exe)
            if path.is_file():
                return path
            logger.warning("Playwright chromium executable_path no es un archivo: %s", exe)
    except Exception as e:
        logger.warning("No se pudo obtener Chromium de Playwright: %s", e)
    return None
