"""Native OS file open/save dialogs using Python stdlib tkinter."""

from __future__ import annotations

import os
import threading
from typing import Sequence

try:
    import tkinter as tk
    from tkinter import filedialog
    HAS_TKINTER = True
except Exception:
    tk = None  # type: ignore[assignment]
    filedialog = None  # type: ignore[assignment]
    HAS_TKINTER = False

_DIALOG_LOCK = threading.Lock()


def is_supported() -> bool:
    return HAS_TKINTER


def _run_dialog(fn):  # type: ignore[no-untyped-def]
    if not HAS_TKINTER or tk is None or filedialog is None:
        raise RuntimeError("Native file dialogs are unavailable on this host.")

    with _DIALOG_LOCK:
        root = tk.Tk()
        try:
            root.withdraw()
            root.attributes("-topmost", True)
            root.update()
            selected = fn(root)
        finally:
            try:
                root.destroy()
            except Exception:
                pass
    return str(selected).strip() if selected else None


def _normalize_initial_dir(initial_dir: str | None, fallback_dir: str) -> str:
    if initial_dir and os.path.isdir(initial_dir):
        return os.path.realpath(initial_dir)
    if fallback_dir and os.path.isdir(fallback_dir):
        return os.path.realpath(fallback_dir)
    return os.path.expanduser("~")


def ask_open_file(
    *,
    title: str,
    filetypes: Sequence[tuple[str, str]],
    initial_dir: str | None,
    fallback_dir: str,
) -> str | None:
    init_dir = _normalize_initial_dir(initial_dir, fallback_dir)
    return _run_dialog(
        lambda parent: filedialog.askopenfilename(
            parent=parent,
            title=title,
            initialdir=init_dir,
            filetypes=list(filetypes),
        )
    )


def ask_save_file(
    *,
    title: str,
    default_ext: str,
    initial_name: str,
    filetypes: Sequence[tuple[str, str]],
    initial_dir: str | None,
    fallback_dir: str,
) -> str | None:
    init_dir = _normalize_initial_dir(initial_dir, fallback_dir)
    return _run_dialog(
        lambda parent: filedialog.asksaveasfilename(
            parent=parent,
            title=title,
            initialdir=init_dir,
            initialfile=initial_name,
            defaultextension=default_ext,
            filetypes=list(filetypes),
        )
    )
