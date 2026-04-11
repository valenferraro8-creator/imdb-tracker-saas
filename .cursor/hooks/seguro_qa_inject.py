"""
Cursor hook: tras ejecutar `tests_ia/seguro_test.py`, inyecta un extracto del log
en `additional_context` (postToolUse / afterShellExecution).

Entrada: JSON por stdin (hook de Cursor). Salida: JSON en stdout.
"""

from __future__ import annotations

import hashlib
import json
import sys
import time
from pathlib import Path

# Tras postToolUse + afterShellExecution del mismo comando, evitar duplicar contexto.
_DEDUP_SEC = 2.5
_MAX_CHARS = 14_000
_MARKER = "seguro_test"
_HOOK_DIR = Path(__file__).resolve().parent
_DEDUP_FILE = _HOOK_DIR / ".seguro_inject_dedup.json"


def _workspace_root(data: dict) -> Path:
    roots = data.get("workspace_roots") or []
    if isinstance(roots, list) and roots:
        return Path(str(roots[0]))
    cwd = data.get("cwd")
    if isinstance(cwd, str) and cwd.strip():
        return Path(cwd)
    return Path.cwd()


def _extract_shell_command(data: dict) -> str:
    cmd = data.get("command")
    if isinstance(cmd, str) and cmd.strip():
        return cmd
    ti = data.get("tool_input")
    if isinstance(ti, dict):
        c = ti.get("command")
        if isinstance(c, str) and c.strip():
            return c
    c2 = data.get("content")
    if isinstance(c2, str) and c2.strip():
        return c2
    return ""


def _is_seguro_run(cmd: str) -> bool:
    return _MARKER in cmd.lower()


def _dedup_should_skip(key: str) -> bool:
    now = time.time()
    try:
        if _DEDUP_FILE.is_file():
            prev = json.loads(_DEDUP_FILE.read_text(encoding="utf-8"))
            if prev.get("key") == key and now - float(prev.get("t", 0)) < _DEDUP_SEC:
                return True
    except (OSError, ValueError, TypeError):
        pass
    try:
        _DEDUP_FILE.parent.mkdir(parents=True, exist_ok=True)
        _DEDUP_FILE.write_text(
            json.dumps({"key": key, "t": now}, indent=0),
            encoding="utf-8",
        )
    except OSError:
        pass
    return False


def _resolve_log_path(root: Path) -> Path:
    marker = root / "tests_ia" / ".last_qa_run.json"
    if marker.is_file():
        try:
            meta = json.loads(marker.read_text(encoding="utf-8"))
            rel = meta.get("log_file_workspace")
            if isinstance(rel, str) and rel.strip():
                p = root / rel.replace("/", "\\")
                if p.is_file():
                    return p
            abs_p = meta.get("log_file_absolute")
            if isinstance(abs_p, str) and abs_p.strip():
                p2 = Path(abs_p)
                if p2.is_file():
                    return p2
        except (OSError, ValueError, TypeError):
            pass
    return root / "tests_ia" / "ultima_ejecucion.log"


def _tail_text(path: Path, max_chars: int) -> str:
    try:
        raw = path.read_text(encoding="utf-8", errors="replace")
    except OSError as e:
        return f"(No se pudo leer el log {path}: {e})"
    if len(raw) <= max_chars:
        return raw
    return "...[truncado]...\n" + raw[-max_chars:]


def main() -> None:
    try:
        data = json.load(sys.stdin)
    except json.JSONDecodeError:
        print("{}", flush=True)
        return

    cmd = _extract_shell_command(data)
    if not _is_seguro_run(cmd):
        print("{}", flush=True)
        return

    gen = data.get("generation_id") or ""
    h = hashlib.sha256(cmd.encode("utf-8", errors="replace")).hexdigest()[:16]
    key = f"{gen}|{h}"
    if _dedup_should_skip(key):
        print("{}", flush=True)
        return

    root = _workspace_root(data)
    log_path = _resolve_log_path(root)
    body = _tail_text(log_path, _MAX_CHARS)

    try:
        log_disp = str(log_path.relative_to(root))
    except ValueError:
        log_disp = str(log_path)

    ctx = (
        "Contexto automático (hook tras `seguro_test`): log "
        f"`{log_disp}`.\n\n"
        f"{body}"
    )
    out = {"additional_context": ctx}
    print(json.dumps(out, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
