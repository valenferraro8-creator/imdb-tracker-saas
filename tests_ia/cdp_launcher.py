"""
Arranca Chromium con --remote-debugging-port y devuelve la URL CDP para browser-use
(conectar con BrowserProfile(cdp_url=..., is_local=False)), evitando el lanzamiento
interno que en algunos entornos Windows no expone CDP a tiempo.
"""

from __future__ import annotations

import asyncio
import logging
import socket
import tempfile
import time
from pathlib import Path

logger = logging.getLogger(__name__)


def _free_tcp_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


async def _wait_for_cdp_json_version(port: int, *, timeout: float) -> None:
    try:
        import aiohttp
    except ImportError as e:
        raise RuntimeError("aiohttp es necesario (viene con browser-use).") from e

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            async with aiohttp.ClientSession() as session:
                async with session.get(f"http://127.0.0.1:{port}/json/version") as resp:
                    if resp.status == 200:
                        return
        except Exception:
            pass
        await asyncio.sleep(0.12)
    raise TimeoutError(f"CDP no respondió en {timeout}s (puerto {port})")


async def launch_chromium_cdp_subprocess(
    chromium_exe: Path,
    *,
    headless: bool,
    viewport_width: int,
    viewport_height: int,
    user_agent: str,
    wait_timeout: float = 120.0,
) -> tuple[str, asyncio.subprocess.Process, str]:
    """
    Devuelve (cdp_url, proceso, user_data_dir) para limpiar si hace falta.
    """
    if not chromium_exe.is_file():
        raise FileNotFoundError(chromium_exe)

    port = _free_tcp_port()
    user_data = tempfile.mkdtemp(prefix="seguro-cdp-")

    cmd: list[str] = [
        str(chromium_exe),
        f"--remote-debugging-port={port}",
        f"--user-data-dir={user_data}",
        "--profile-directory=Default",
        "--no-first-run",
        "--no-default-browser-check",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--disable-background-networking",
        f"--user-agent={user_agent}",
        f"--window-size={viewport_width},{viewport_height}",
    ]
    if headless:
        cmd.append("--headless=new")

    logger.info("Lanzando Chromium (CDP externo) puerto=%s", port)
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )

    try:
        await _wait_for_cdp_json_version(port, timeout=wait_timeout)
    except Exception:
        if proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=8.0)
            except asyncio.TimeoutError:
                proc.kill()
        raise

    cdp_url = f"http://127.0.0.1:{port}/"
    return cdp_url, proc, user_data
