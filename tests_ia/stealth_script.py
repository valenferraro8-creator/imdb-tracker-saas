"""
Genera un único bloque JS a partir de playwright-stealth (StealthConfig),
para inyectarlo vía CDP (Page.addScriptToEvaluateOnNewDocument) en browser-use.
"""

from __future__ import annotations


def build_combined_stealth_js(user_agent: str) -> str:
    """
    Concatena los scripts de StealthConfig alineando navigator_user_agent con el UA de Chromium.
    """
    try:
        from playwright_stealth.stealth import StealthConfig
    except ImportError as e:
        raise ImportError(
            "Instala playwright-stealth: pip install playwright-stealth"
        ) from e

    cfg = StealthConfig(nav_user_agent=user_agent)
    return "\n".join(cfg.enabled_scripts)
