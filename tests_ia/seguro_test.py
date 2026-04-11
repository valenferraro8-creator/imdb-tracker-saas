"""
QA exploratorio agentic (browser-use + LLM vía LangChain: Gemini, OpenAI o Anthropic) contra producción.
Ejecutar desde la raíz del repo; credenciales en .env de la raíz.

Por defecto arranca Chromium con CDP propio (subproceso) y browser-use solo se conecta; suele evitar
timeouts en Windows. Para volver al lanzador interno: SEGURO_TEST_LEGACY_BROWSER=1

Recomendado: Python 3.11 o 3.12 (evitar versiones experimentales p. ej. 3.14 con dependencias nativas).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shutil
import sys
import traceback
from datetime import datetime, timezone
from pathlib import Path

# Importante: ANTES de `import browser_use` — define timeouts de eventos CDP
# (p. ej. TIMEOUT_BrowserStartEvent por defecto 30s; aquí damos margen en PCs lentos).
def _apply_browser_use_env_defaults() -> None:
    os.environ.setdefault("TIMEOUT_BrowserStartEvent", "120")
    os.environ.setdefault("TIMEOUT_BrowserLaunchEvent", "120")
    os.environ.setdefault("TIMEOUT_BrowserConnectedEvent", "120")
    os.environ.setdefault("BROWSER_USE_DISABLE_EXTENSIONS", "1")


_apply_browser_use_env_defaults()


def _patch_browser_use_cdp_poll_timeout(seconds: float = 90.0) -> None:
    """
    local_browser_watchdog._wait_for_cdp_url usa 30s fijo; en PCs lentos o 1er arranque puede fallar.
    """
    from browser_use.browser.watchdogs.local_browser_watchdog import LocalBrowserWatchdog

    sm = LocalBrowserWatchdog.__dict__.get("_wait_for_cdp_url")
    _orig = sm.__func__ if isinstance(sm, staticmethod) else sm

    async def _wait_for_cdp_url_patched(port: int, timeout: float = seconds) -> str:
        return await _orig(port, timeout=timeout)

    LocalBrowserWatchdog._wait_for_cdp_url = staticmethod(_wait_for_cdp_url_patched)


from dotenv import load_dotenv  # noqa: E402

_TESTS_IA = Path(__file__).resolve().parent
if str(_TESTS_IA) not in sys.path:
    sys.path.insert(0, str(_TESTS_IA))

from browser_use import Agent, BrowserProfile, BrowserSession  # noqa: E402
from browser_use.agent.views import AgentHistoryList  # noqa: E402
from browser_use.browser.profile import ViewportSize  # noqa: E402

_patch_browser_use_cdp_poll_timeout(90.0)

from cdp_launcher import launch_chromium_cdp_subprocess  # noqa: E402
from langchain_browser_use_adapter import LangChainBrowserUseLLM  # noqa: E402
from playwright_chromium import resolve_playwright_chromium_executable  # noqa: E402
from stealth_script import build_combined_stealth_js  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

logger = logging.getLogger("seguro_test")


def _default_log_path() -> Path:
    raw = os.getenv("SEGURO_TEST_LOG_FILE")
    if raw:
        p = Path(raw)
        return p if p.is_absolute() else _TESTS_IA / p
    return _TESTS_IA / "ultima_ejecucion.log"


def _configure_logging(log_path: Path) -> None:
    """
    Consola + archivo (todo lo que va por logging: browser-use, Agent, seguro_test, etc.).
    Cada ejecución sobrescribe el archivo (modo w).
    """
    log_path.parent.mkdir(parents=True, exist_ok=True)

    fmt = logging.Formatter(
        "%(asctime)s | %(levelname)s | %(name)s | %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )
    root = logging.getLogger()
    root.handlers.clear()
    root.setLevel(logging.DEBUG)

    fh = logging.FileHandler(log_path, mode="w", encoding="utf-8")
    fh.setLevel(logging.DEBUG)
    fh.setFormatter(fmt)

    sh = logging.StreamHandler(sys.stdout)
    sh.setLevel(logging.INFO)
    sh.setFormatter(fmt)

    root.addHandler(fh)
    root.addHandler(sh)

    # Menos ruido de clientes HTTP salvo depuración
    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)
    logging.getLogger("urllib3").setLevel(logging.WARNING)


def _append_report_section(log_path: Path, title: str, body: str) -> None:
    """Bloque resaltado al final de cada fase (resultado del agente, errores)."""
    sep = "=" * 72
    block = f"\n{sep}\n{title}\n{sep}\n{body}\n"
    try:
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(block)
    except OSError as e:
        logger.warning("No se pudo anexar al log %s: %s", log_path, e)


def _write_run_marker(log_path: Path, *, status: str = "running") -> None:
    """
    Puntero para el IDE/Cursor: ruta del log de la última ejecución.
    Regla del proyecto: .cursor/rules/seguro-test-qa-log.mdc
    """
    marker = _TESTS_IA / ".last_qa_run.json"
    try:
        rel = log_path.relative_to(ROOT)
    except ValueError:
        rel = log_path
    payload = {
        "log_file_absolute": str(log_path.resolve()),
        "log_file_workspace": str(rel).replace("\\", "/"),
        "status": status,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        with open(marker, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2, ensure_ascii=False)
    except OSError:
        pass


def _install_excepthook(log_path: Path) -> None:
    """Escribe en el mismo archivo tracebacks no capturados."""

    def _hook(exc_type, exc, tb) -> None:
        logging.getLogger().error("Excepción no capturada (excepthook)", exc_info=(exc_type, exc, tb))
        try:
            with open(log_path, "a", encoding="utf-8") as f:
                f.write("\n--- EXCEPCIÓN NO CAPTURADA ---\n")
                traceback.print_exception(exc_type, exc, tb, file=f)
        except OSError:
            pass
        sys.__excepthook__(exc_type, exc, tb)

    sys.excepthook = _hook

TARGET_URL = "https://main.imdb-tracker-saas.pages.dev/"

CHROME_WINDOWS_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

VIEWPORTS: list[tuple[str, int, int]] = [
    ("Desktop", 1920, 1080),
    ("Tablet", 768, 1024),
    ("Mobile", 375, 667),
]


def _qa_credentials() -> tuple[str | None, str | None]:
    """
    Misma cuenta que Playwright E2E (E2E_EMAIL / E2E_PASSWORD) o alias SEGURO_TEST_QA_*.
    Creá el usuario una vez en la app o en Supabase; contraseña mínimo 6 caracteres (auth.js).
    """
    email = (os.getenv("SEGURO_TEST_QA_EMAIL") or os.getenv("E2E_EMAIL") or "").strip()
    password = (os.getenv("SEGURO_TEST_QA_PASSWORD") or os.getenv("E2E_PASSWORD") or "").strip()
    if not email or len(password) < 6:
        return None, None
    return email, password


def _login_task_block(email: str, password: str) -> str:
    """Instrucciones concretas para el formulario #auth-email / #auth-password (sin OAuth)."""
    return (
        "\nAUTENTICACIÓN (hacer primero, antes del checklist del catálogo):\n"
        "Si ves la pantalla de login de la app: NO uses «Continue with Google» ni OAuth.\n"
        "1) Campo email: #auth-email — escribe exactamente esta dirección (una línea):\n"
        + email
        + "\n2) Campo contraseña: #auth-password — escribe exactamente esta contraseña:\n"
        + password
        + "\n3) Pulsa el botón #auth-btn-login (Entrar / Log in), no el de registro (#auth-btn-signup).\n"
        "4) Espera a que el catálogo sea visible (rejilla de títulos / tarjetas). Si el mensaje pide "
        "confirmar el correo, indícalo en el done y no intentes registrarte en bucle.\n"
    )


# Mobile suele necesitar más pasos (menú, scroll, modales). Override con SEGURO_TEST_MOBILE_MAX_STEPS.
def _max_steps_for_label(label: str) -> int:
    default = int(os.getenv("SEGURO_TEST_MAX_STEPS", "12"))
    mobile_extra = int(os.getenv("SEGURO_TEST_MOBILE_MAX_STEPS", "18"))
    if label.strip().lower() == "mobile":
        return mobile_extra
    return default


def _extracts_are_trivial(parts: list[str]) -> bool:
    """True si solo hay mensajes de navegación o líneas demasiado cortas."""
    if not parts:
        return True
    substantive = 0
    for p in parts:
        s = p.strip()
        if len(s) < 24:
            continue
        if re.search(r"Navigated to\s+https?://", s, re.I) and len(s) < 160:
            continue
        substantive += 1
    return substantive == 0


def _format_long_term_memories(history: AgentHistoryList, *, limit: int = 24) -> str:
    lines: list[str] = []
    for r in history.action_results():
        if r.long_term_memory and str(r.long_term_memory).strip():
            lines.append(str(r.long_term_memory).strip())
    if not lines:
        return ""
    tail = lines[-limit:]
    return "Memorias de acciones (long_term_memory):\n" + "\n---\n".join(tail)


def _format_model_thoughts(history: AgentHistoryList, *, max_steps: int = 10) -> str:
    thoughts = history.model_thoughts()
    if not thoughts:
        return ""
    slice_t = thoughts[-max_steps:]
    start_idx = len(thoughts) - len(slice_t) + 1
    blocks: list[str] = []
    for i, brain in enumerate(slice_t):
        step_no = start_idx + i
        lines: list[str] = []
        if brain.memory:
            lines.append(f"Memoria: {brain.memory}")
        if brain.next_goal:
            lines.append(f"Siguiente meta: {brain.next_goal}")
        if brain.evaluation_previous_goal:
            lines.append(f"Evaluación: {brain.evaluation_previous_goal}")
        if brain.thinking:
            lines.append(f"Pensamiento: {brain.thinking}")
        if lines:
            blocks.append(f"[Paso {step_no}]\n" + "\n".join(lines))
    if not blocks:
        return ""
    return "Planes y estado interno del modelo (por paso):\n\n" + "\n\n".join(blocks)


def _resolve_agent_report(history: AgentHistoryList, *, max_chars: int = 16_000) -> str:
    """
    `final_result()` solo refleja el último extracted_content del último paso.
    Si el modelo no usa `done` o solo quedan mensajes de navegación, componemos el informe con
    long_term_memory y AgentBrain (memoria / meta / evaluación por paso).
    """
    final = None
    try:
        final = history.final_result()
    except Exception:
        final = None
    if final is not None and str(final).strip():
        return str(final).strip()[:max_chars]

    parts = [str(c).strip() for c in history.extracted_content() if c and str(c).strip()]
    trivial = _extracts_are_trivial(parts)
    ltm = _format_long_term_memories(history)
    thoughts_txt = _format_model_thoughts(history)

    if parts and not trivial:
        tail = "\n---\n".join(parts[-6:])
        if len(tail) > max_chars:
            tail = tail[-max_chars:]
        return "(final_result vacío; extractos de la corrida)\n\n" + tail

    sections: list[str] = []
    if ltm:
        sections.append(ltm)
    if thoughts_txt:
        sections.append(thoughts_txt)
    if parts and trivial:
        sections.append(
            "Extractos DOM (poca señal; a menudo solo navegación):\n" + "\n---\n".join(parts[-8:])
        )

    if sections:
        head = (
            "(Informe compuesto: el modelo no entregó done con resumen; se usan memorias de acción "
            "y planes del agente)\n\n"
        )
        body = "\n\n".join(s for s in sections if s)
        out = head + body
        return out[:max_chars]

    steps = history.agent_steps()
    if steps:
        joined = "\n".join(steps[-6:])
        if len(joined) > max_chars:
            joined = joined[-max_chars:]
        return "(final_result vacío; últimos pasos estructurados)\n\n" + joined

    bits: list[str] = []
    if history.number_of_steps():
        bits.append(f"Pasos ejecutados: {history.number_of_steps()}")
    if history.is_done() is not None:
        bits.append(f"is_done: {history.is_done()}")
    if history.is_successful() is not None:
        bits.append(f"is_successful: {history.is_successful()}")
    errs = [e for e in history.errors() if e]
    if errs:
        bits.append("Errores recientes: " + "; ".join(str(e) for e in errs[-3:]))
    return "(sin contenido extraíble en historial)\n" + "\n".join(bits)

# Ruta del .log de la ejecución actual (solo `if __name__ == "__main__"`).
_RUN_LOG_PATH: Path | None = None


def _headless_from_env() -> bool:
    """Por defecto True (más estable). SEGURO_TEST_HEADLESS=0 abre ventana visible."""
    v = os.getenv("SEGURO_TEST_HEADLESS", "1").strip().lower()
    return v not in ("0", "false", "no", "off")


def _use_legacy_browser_launch() -> bool:
    """SEGURO_TEST_LEGACY_BROWSER=1 usa solo el lanzador interno de browser-use (menos fiable en algunos Windows)."""
    v = os.getenv("SEGURO_TEST_LEGACY_BROWSER", "0").strip().lower()
    return v in ("1", "true", "yes", "on")


def _require_google_key() -> None:
    if not os.getenv("GOOGLE_API_KEY"):
        raise RuntimeError(
            "Falta GOOGLE_API_KEY en el .env de la raíz del proyecto (misma carpeta que package.json)."
        )


def _resolve_gemini_model() -> str:
    """Bot QA: siempre `gemini-2.5-flash` salvo otro modelo explícito que no sea Pro."""
    default = "gemini-2.5-flash"
    raw = (os.getenv("SEGURO_TEST_GEMINI_MODEL") or default).strip().lower()
    if not raw:
        return default
    # .env antiguos o docs mencionaban pro; este bot debe usar Flash (más rápido / barato).
    pro_aliases = (
        "gemini-2.5-pro",
        "gemini-2.5-pro-preview",
        "gemini-pro",
        "gemini-1.5-pro",
        "gemini-1.5-pro-latest",
    )
    if raw in pro_aliases:
        logger.warning(
            "SEGURO_TEST_GEMINI_MODEL apunta a Pro (%s); usando %s para seguro_test.",
            raw,
            default,
        )
        return default
    return raw


def _build_llm() -> LangChainBrowserUseLLM:
    """
    Proveedor: SEGURO_TEST_LLM_PROVIDER = google | openai | anthropic (default: google).
    - google: GOOGLE_API_KEY + SEGURO_TEST_GEMINI_MODEL (ver _resolve_gemini_model)
    - openai: OPENAI_API_KEY + SEGURO_TEST_OPENAI_MODEL (default gpt-4o-mini)
    - anthropic: ANTHROPIC_API_KEY + SEGURO_TEST_ANTHROPIC_MODEL (default claude-3-5-haiku-20241022)
    """
    prov = (os.getenv("SEGURO_TEST_LLM_PROVIDER") or "google").strip().lower()
    if prov in ("google", "gemini", ""):
        from langchain_google_genai import ChatGoogleGenerativeAI

        _require_google_key()
        model = _resolve_gemini_model()
        logger.info("LLM: Google Gemini %s", model)
        lc = ChatGoogleGenerativeAI(model=model, temperature=0.0)
        return LangChainBrowserUseLLM(_lc=lc, _provider_slug="google")

    if prov in ("openai", "oai"):
        from langchain_openai import ChatOpenAI

        key = os.getenv("OPENAI_API_KEY")
        if not key:
            raise RuntimeError("Falta OPENAI_API_KEY para SEGURO_TEST_LLM_PROVIDER=openai")
        model = (os.getenv("SEGURO_TEST_OPENAI_MODEL") or "gpt-4o-mini").strip()
        logger.info("LLM: OpenAI %s", model)
        lc = ChatOpenAI(model=model, temperature=0.0, api_key=key)
        return LangChainBrowserUseLLM(_lc=lc, _provider_slug="openai")

    if prov in ("anthropic", "claude"):
        from langchain_anthropic import ChatAnthropic

        key = os.getenv("ANTHROPIC_API_KEY")
        if not key:
            raise RuntimeError("Falta ANTHROPIC_API_KEY para SEGURO_TEST_LLM_PROVIDER=anthropic")
        model = (os.getenv("SEGURO_TEST_ANTHROPIC_MODEL") or "claude-3-5-haiku-20241022").strip()
        logger.info("LLM: Anthropic %s", model)
        lc = ChatAnthropic(model=model, temperature=0.0, api_key=key)
        return LangChainBrowserUseLLM(_lc=lc, _provider_slug="anthropic")

    raise RuntimeError(
        f"SEGURO_TEST_LLM_PROVIDER='{prov}' no soportado. Usa: google, openai o anthropic"
    )


def _stealth_callback(browser_session: BrowserSession):
    stealth_applied = False

    async def _cb(_state, _output, _step_idx: int) -> None:
        nonlocal stealth_applied
        if stealth_applied:
            return
        stealth_applied = True
        try:
            js = build_combined_stealth_js(CHROME_WINDOWS_UA)
            await browser_session._cdp_add_init_script(js)
            logger.info("Stealth JS inyectado vía CDP (addScriptToEvaluateOnNewDocument).")
        except Exception as e:
            logger.warning(
                "No se pudo inyectar playwright-stealth por CDP (%s). "
                "Se sigue con User-Agent y viewport configurados.",
                e,
            )

    return _cb


def _task_prompt(label: str, w: int, h: int) -> str:
    mobile_hint = ""
    if label.strip().lower() == "mobile":
        mobile_hint = """
Viewport móvil: abre menú/hamburguesa si la navegación está oculta; haz scroll en el catálogo;
antes del último paso reserva capacidad para la acción done (no cierres solo con scroll).
"""
    qa_email, qa_pw = _qa_credentials()
    login_section = (
        _login_task_block(qa_email, qa_pw)
        if qa_email and qa_pw
        else (
            "\nSi aparece login y no hay credenciales en este prompt, no inventes datos ni "
            "registres cuentas en bucle: describe el bloqueo en el done.\n"
        )
    )
    return f"""
Eres un ingeniero de QA exploratorio en producción.

URL inicial obligatoria: {TARGET_URL}
Viewport objetivo: {label} ({w}x{h}).
{mobile_hint}
{login_section}
Debes ejecutar una exploración real (no basta con cargar la URL).

Checklist obligatorio antes de cerrar (después de superar login si existe):
1) Comprueba carga y rejilla de pósters/tarjetas (sin roturas obvias).
2) Usa el buscador O un filtro del catálogo (al menos uno).
3) Abre el detalle de al menos un título (película o serie) desde una tarjeta.
4) Si hay modal, ciérralo antes de seguir. No uses Logout/Sign out. No salgas del dominio de la app.
5) Si ves fallos de layout, foco o interacción, descríbelos.

Cierre obligatorio:
- El ÚLTIMO paso útil debe ser la acción **done** (no un click suelto ni solo scroll).
- El texto de **done** debe ser en español, mínimo 4 frases, incluyendo: qué probaste, qué viste,
  URL o pantalla final, y defectos encontrados o explícitamente "ninguno detectado".
"""


def _browser_profile(
    width: int,
    height: int,
    *,
    headless: bool,
    chromium_exe: Path | None,
) -> BrowserProfile:
    """
    Usa el Chromium de Playwright si existe; en Windows desactiva sandbox por bloqueos frecuentes.
    """
    kwargs: dict = {
        "headless": headless,
        "user_agent": CHROME_WINDOWS_UA,
        "viewport": ViewportSize(width=width, height=height),
        "enable_default_extensions": False,
    }
    if chromium_exe is not None:
        kwargs["executable_path"] = chromium_exe
    if sys.platform == "win32":
        kwargs["chromium_sandbox"] = False
    return BrowserProfile(**kwargs)


async def _terminate_chromium(proc: asyncio.subprocess.Process | None) -> None:
    if proc is None or proc.returncode is not None:
        return
    proc.terminate()
    try:
        await asyncio.wait_for(proc.wait(), timeout=12.0)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()


async def run_device(
    label: str,
    width: int,
    height: int,
    llm: LangChainBrowserUseLLM,
    *,
    headless: bool,
    chromium_exe: Path | None,
) -> None:
    proc: asyncio.subprocess.Process | None = None
    user_data_dir: str | None = None

    try:
        if chromium_exe is not None and not _use_legacy_browser_launch():
            cdp_url, proc, user_data_dir = await launch_chromium_cdp_subprocess(
                chromium_exe,
                headless=headless,
                viewport_width=width,
                viewport_height=height,
                user_agent=CHROME_WINDOWS_UA,
            )
            logger.info("CDP listo (subproceso propio): %s", cdp_url)
            profile = BrowserProfile(
                cdp_url=cdp_url,
                is_local=False,
                headless=headless,
                user_agent=CHROME_WINDOWS_UA,
                viewport=ViewportSize(width=width, height=height),
                enable_default_extensions=False,
            )
        else:
            if chromium_exe is None:
                logger.warning(
                    "Sin ejecutable de Playwright: se usa lanzador interno de browser-use. "
                    "Recomendado: playwright install chromium"
                )
            profile = _browser_profile(width, height, headless=headless, chromium_exe=chromium_exe)

        browser_session = BrowserSession(browser_profile=profile)

        qa_email, qa_pw = _qa_credentials()
        extend_sys = (
            "Restricciones: no ejecutes logout; no navegues a sitios externos; "
            "cierra modales antes de nuevas acciones; prioriza la app desplegada.\n\n"
            "Obligatorio: antes de agotar los pasos, llama a la acción done con un párrafo largo en español "
            "(varias frases) que resuma búsqueda/filtro, apertura de un título y defectos vistos. "
            "No finalices la tarea solo con navegar o hacer scroll."
        )
        if qa_email and qa_pw:
            extend_sys += (
                "\n\nSi la tarea incluye email y contraseña para #auth-email / #auth-password, "
                "inicia sesión con ellos y no uses Google OAuth."
            )

        agent = Agent(
            task=_task_prompt(label, width, height),
            llm=llm,
            browser=browser_session,
            max_actions_per_step=5,
            planning_exploration_limit=8,
            register_new_step_callback=_stealth_callback(browser_session),
            extend_system_message=extend_sys,
        )

        max_steps = _max_steps_for_label(label)
        logger.info(
            "=== Iniciando %s (%sx%s) max_steps=%s headless=%s ===",
            label,
            width,
            height,
            max_steps,
            headless,
        )
        history = await agent.run(max_steps=max_steps)
        body = _resolve_agent_report(history)
        logger.info("=== Fin %s ===\n%s", label, body[:4000] + ("…" if len(body) > 4000 else ""))
        log_ref = _RUN_LOG_PATH or _default_log_path()
        _append_report_section(log_ref, f"RESULTADO DEL AGENTE — {label} ({width}x{height})", body)
    except Exception as e:
        log_ref = _RUN_LOG_PATH or _default_log_path()
        tb = traceback.format_exc()
        logger.exception("Fallo en run_device %s", label)
        _append_report_section(
            log_ref,
            f"ERROR EN DISPOSITIVO — {label}",
            f"{type(e).__name__}: {e}\n\n{tb}",
        )
        raise
    finally:
        await _terminate_chromium(proc)
        if user_data_dir:
            shutil.rmtree(user_data_dir, ignore_errors=True)


async def _run_all(headless: bool, chromium_exe: Path | None) -> None:
    llm = _build_llm()
    for label, w, h in VIEWPORTS:
        await run_device(label, w, h, llm, headless=headless, chromium_exe=chromium_exe)


if __name__ == "__main__":
    _RUN_LOG_PATH = _default_log_path()
    _configure_logging(_RUN_LOG_PATH)
    _install_excepthook(_RUN_LOG_PATH)
    logger.info("--- seguro_test: inicio de ejecución ---")
    logger.info("Log completo de esta ejecución: %s", _RUN_LOG_PATH.resolve())
    _qe, _qp = _qa_credentials()
    if _qe:
        logger.info(
            "Login QA: habilitado para %s (E2E_* o SEGURO_TEST_QA_* en .env)",
            _qe,
        )
    else:
        logger.info(
            "Login QA: sin credenciales; definí E2E_EMAIL y E2E_PASSWORD "
            "o SEGURO_TEST_QA_EMAIL y SEGURO_TEST_QA_PASSWORD (contraseña mín. 6 caracteres)"
        )
    _write_run_marker(_RUN_LOG_PATH, status="running")
    logger.info(
        "Cursor: el asistente puede leer este log desde el repo (%s) sin que pegues el texto "
        "(regla seguro-test-qa-log).",
        _RUN_LOG_PATH.name,
    )

    # Chromium: sync_playwright() solo fuera del event loop (no dentro de async def main).
    _hl = _headless_from_env()
    _exe = resolve_playwright_chromium_executable()
    if _exe:
        logger.info("Usando Chromium de Playwright: %s", _exe)
    else:
        logger.warning(
            "No se detectó Chromium de Playwright. Instálalo en este venv: playwright install chromium"
        )
    try:
        asyncio.run(_run_all(_hl, _exe))
        _append_report_section(_RUN_LOG_PATH, "CIERRE", "Ejecución terminada sin excepción no capturada.")
        _write_run_marker(_RUN_LOG_PATH, status="ok")
    except Exception as e:
        _append_report_section(_RUN_LOG_PATH, "CIERRE CON ERROR", f"{type(e).__name__}: {e}\n\n{traceback.format_exc()}")
        _write_run_marker(_RUN_LOG_PATH, status="error")
        raise
