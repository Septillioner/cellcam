"""Stdlib HTTP server exposing CellCAM desktop APIs, OS file dialogs, and workspace routes."""

from __future__ import annotations

import argparse
import base64
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
from logging.handlers import RotatingFileHandler
import os
import re
import shutil
import subprocess
import sys
import threading
from typing import Any
from urllib.parse import parse_qs, urlparse
import uuid
import webbrowser

import app_paths
import ccm_project
import desktop_dialogs
import recent_files
import tool_profiles
import tp_codec

IS_FROZEN = app_paths.is_frozen()
PATHS = app_paths.resolve_app_paths()

DEFAULT_HOST = os.environ.get("TP_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("TP_PORT", "8888"))
DEFAULT_WORKSPACE_DIR = PATHS.workspace_dir
MAX_BODY_BYTES = 50 * 1024 * 1024

LOG_FILENAME = "cellcam.log"
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUP_COUNT = 3
BROWSER_OPEN_DELAY_SEC = 0.3
BROWSER_LOCALHOST = "localhost"
WILDCARD_HOSTS = ("0.0.0.0", "::", "")
LOOPBACK_ADDRS = {"127.0.0.1", "::1"}

SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")
ALLOWED_READ_EXTS = {".tp", ".ls", ".ccm"}
ALLOWED_SAVE_EXTS = {".tp"}
ALLOWED_CCM_EXTS = {".ccm"}
ALLOWED_LS_EXTS = {".ls"}
ALLOWED_WORKPIECE_EXTS = {".stl", ".obj"}
FRONTEND_DIST_REL = os.path.join("frontend", "dist")
ASSET_MIME_TYPES: dict[str, str] = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
}


class ValidationError(ValueError):
    """Raised when an HTTP request fails input validation."""


class AccessDeniedError(PermissionError):
    """Raised when a desktop-only endpoint is called outside loopback."""


def _configure_logging(logs_dir: str) -> logging.Logger:
    logger = logging.getLogger("cellcam")
    if logger.handlers:
        return logger

    os.makedirs(logs_dir, exist_ok=True)
    level_name = os.environ.get("CELLCAM_LOG_LEVEL", "INFO").strip().upper()
    level = getattr(logging, level_name, logging.INFO)
    logger.setLevel(level)

    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(message)s")
    file_handler = RotatingFileHandler(
        os.path.join(logs_dir, LOG_FILENAME),
        maxBytes=LOG_MAX_BYTES,
        backupCount=LOG_BACKUP_COUNT,
        encoding="utf-8",
    )
    file_handler.setFormatter(fmt)
    logger.addHandler(file_handler)
    return logger


def _resolve_safe_file(data_dir: str, filename: str, allowed_exts: set[str]) -> str:
    if not filename or not SAFE_FILENAME_RE.match(filename):
        raise ValidationError("Invalid filename.")
    if filename.startswith(".") or ".." in filename:
        raise ValidationError("Invalid filename.")
    _, ext = os.path.splitext(filename)
    if ext.lower() not in allowed_exts:
        raise ValidationError("Unsupported file extension.")

    root_real = os.path.realpath(data_dir)
    target_real = os.path.realpath(os.path.join(root_real, filename))
    if os.path.commonpath([root_real, target_real]) != root_real or target_real == root_real:
        raise ValidationError("Access denied.")
    return target_real


def _validate_selected_disk_path(raw_path: str, allowed_exts: set[str]) -> str:
    real_path = os.path.realpath(raw_path)
    _, ext = os.path.splitext(real_path)
    if ext.lower() not in allowed_exts:
        raise ValidationError("Unsupported file extension.")
    return real_path


def _list_workspace_files(data_dir: str) -> list[dict[str, Any]]:
    if not os.path.isdir(data_dir):
        return []
    entries: list[dict[str, Any]] = []
    for name in sorted(os.listdir(data_dir)):
        if not SAFE_FILENAME_RE.match(name):
            continue
        _, ext = os.path.splitext(name)
        if ext.lower() not in ALLOWED_READ_EXTS:
            continue
        full = os.path.join(data_dir, name)
        if not os.path.isfile(full):
            continue
        stat = os.stat(full)
        entries.append(
            {
                "name": name,
                "format": ext.lower().lstrip("."),
                "size": stat.st_size,
                "modified": datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
            }
        )
    return entries


def _load_program_payload(target_path: str) -> dict[str, Any]:
    filename = os.path.basename(target_path)
    folder = os.path.basename(os.path.dirname(target_path))
    _, ext = os.path.splitext(filename)
    ext_lower = ext.lower()

    if ext_lower == ".ccm":
        project = ccm_project.load_project_file(target_path)
        return {"filename": filename, "folder": folder, "format": "ccm", "project": project}

    with open(target_path, "rb") as fh:
        raw = fh.read()
    if ext_lower == ".tp":
        program = tp_codec.parse_tp(raw)
        raw_b64 = base64.b64encode(raw).decode("ascii")
        return {
            "filename": filename,
            "folder": folder,
            "format": "tp",
            "program": program,
            "rawBase64": raw_b64,
        }

    text = raw.decode("utf-8", errors="replace")
    return {"filename": filename, "folder": folder, "format": "ls", "text": text}


def _atomic_write_bytes(target_path: str, payload: bytes) -> None:
    real_path = os.path.realpath(target_path)
    os.makedirs(os.path.dirname(real_path), exist_ok=True)
    tmp_path = real_path + ".tmp"
    with open(tmp_path, "wb") as fh:
        fh.write(payload)
    os.replace(tmp_path, real_path)


def _find_chromium_app_exe() -> str | None:
    """Finds Edge or Chrome executable for frameless --app desktop window mode."""
    if os.name != "nt":
        for name in ("microsoft-edge", "google-chrome", "chromium"):
            found = shutil.which(name)
            if found:
                return found
        return None

    for name in ("msedge.exe", "chrome.exe"):
        found = shutil.which(name)
        if found:
            return found

    roots = [
        os.environ.get("PROGRAMFILES", ""),
        os.environ.get("PROGRAMFILES(X86)", ""),
        os.environ.get("LOCALAPPDATA", ""),
    ]
    rel_candidates = (
        os.path.join("Microsoft", "Edge", "Application", "msedge.exe"),
        os.path.join("Google", "Chrome", "Application", "chrome.exe"),
    )
    for root in roots:
        if not root:
            continue
        for rel in rel_candidates:
            candidate = os.path.join(root, rel)
            if os.path.isfile(candidate):
                return candidate
    return None


def _launch_desktop_window(url: str) -> None:
    browser_exe = _find_chromium_app_exe()
    if browser_exe:
        try:
            subprocess.Popen([browser_exe, f"--app={url}"])
            return
        except OSError:
            pass
    webbrowser.open_new_tab(url)


def _schedule_desktop_launch(host: str, port: int) -> None:
    browser_host = BROWSER_LOCALHOST if host in WILDCARD_HOSTS else host
    url = f"http://{browser_host}:{port}"
    timer = threading.Timer(BROWSER_OPEN_DELAY_SEC, _launch_desktop_window, args=(url,))
    timer.daemon = True
    timer.start()


class TpAppServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, server_address: tuple[str, int], paths: app_paths.AppPaths, logger: logging.Logger) -> None:
        self.paths = paths
        self.app_dir = paths.bundle_dir
        self.data_dir = paths.workspace_dir
        self.config_dir = paths.config_dir
        self.logger = logger
        self._auth_lock = threading.Lock()
        self._authorized_files: dict[str, str] = {}
        app_paths.ensure_standard_dirs(paths)
        super().__init__(server_address, TpRequestHandler)

    def register_file_handle(self, file_path: str) -> str:
        real_path = os.path.realpath(file_path)
        with self._auth_lock:
            for fid, existing in self._authorized_files.items():
                if existing == real_path:
                    return fid
            fid = uuid.uuid4().hex[:16]
            self._authorized_files[fid] = real_path
            return fid

    def resolve_file_handle(self, file_id: str, allowed_exts: set[str]) -> str:
        clean_id = str(file_id or "").strip().lower()
        if not clean_id:
            raise ValidationError("Missing file handle.")
        with self._auth_lock:
            target = self._authorized_files.get(clean_id)
        if not target:
            raise ValidationError("File session handle expired or invalid.")
        return _validate_selected_disk_path(target, allowed_exts)


class TpRequestHandler(BaseHTTPRequestHandler):
    server: TpAppServer

    def log_message(self, fmt: str, *args: Any) -> None:
        return

    def _is_loopback(self) -> bool:
        return self.client_address[0] in LOOPBACK_ADDRS

    def _require_loopback(self) -> None:
        if not self._is_loopback():
            raise AccessDeniedError("Desktop file access is restricted to local connections.")

    def _send_json(self, status: int, payload: Any) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, status: int, content_type: str, data: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _read_json_body(self, allow_empty: bool = False) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            if allow_empty:
                return {}
            raise ValidationError("Missing Content-Length header.")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValidationError("Invalid Content-Length header.") from exc
        if length == 0 and allow_empty:
            return {}
        if length <= 0 or length > MAX_BODY_BYTES:
            raise ValidationError("Request payload size out of bounds.")

        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("Invalid JSON payload.") from exc
        if not isinstance(parsed, dict):
            raise ValidationError("JSON body must be an object.")
        return parsed

    def _resolve_dialog_initial_dir(self, body: dict[str, Any], create_docs: bool = False) -> str:
        ref_id = str(body.get("currentFileId", "")).strip()
        if ref_id:
            try:
                existing = self.server.resolve_file_handle(ref_id, ALLOWED_READ_EXTS)
                parent = os.path.dirname(existing)
                if os.path.isdir(parent):
                    return parent
            except ValidationError:
                pass

        last_dir = recent_files.get_last_dir(self.server.config_dir)
        if last_dir:
            return last_dir

        if create_docs:
            os.makedirs(self.server.paths.default_docs_dir, exist_ok=True)
            return self.server.paths.default_docs_dir

        if os.path.isdir(self.server.paths.default_docs_dir):
            return self.server.paths.default_docs_dir
        if os.path.isdir(self.server.data_dir) and _list_workspace_files(self.server.data_dir):
            return self.server.data_dir
        return os.path.expanduser("~")

    def _resolve_tp_source_bytes(self, body: dict[str, Any]) -> bytes | None:
        source_b64 = body.get("sourceBase64")
        if source_b64 is not None:
            if not isinstance(source_b64, str) or not source_b64:
                raise ValidationError("Invalid sourceBase64 payload.")
            try:
                return base64.b64decode(source_b64, validate=True)
            except ValueError as exc:
                raise ValidationError("Malformed base64 source.") from exc

        source_file_id = str(body.get("sourceFileId", "")).strip()
        if source_file_id:
            self._require_loopback()
            source_path = self.server.resolve_file_handle(source_file_id, ALLOWED_SAVE_EXTS)
            if not os.path.isfile(source_path):
                raise FileNotFoundError("Source .TP file not found.")
            with open(source_path, "rb") as fh:
                return fh.read()

        source_name = str(body.get("sourceName", "")).strip()
        if not source_name:
            return None
        source_path = _resolve_safe_file(self.server.data_dir, source_name, ALLOWED_SAVE_EXTS)
        if not os.path.isfile(source_path):
            raise FileNotFoundError("Source .TP file not found.")
        with open(source_path, "rb") as fh:
            return fh.read()

    def _ensure_ccm_tp_source(self, project_payload: dict[str, Any], body: dict[str, Any]) -> None:
        source_meta = project_payload.get("source")
        if not isinstance(source_meta, dict) or source_meta.get("format") != "tp" or source_meta.get("tpBase64"):
            return

        src_file_id = str(body.get("sourceFileId", "")).strip()
        if src_file_id and self._is_loopback():
            try:
                src_path = self.server.resolve_file_handle(src_file_id, ALLOWED_SAVE_EXTS)
                if os.path.isfile(src_path):
                    with open(src_path, "rb") as sfh:
                        source_meta["tpBase64"] = base64.b64encode(sfh.read()).decode("ascii")
                    return
            except ValidationError:
                pass

        src_name = str(source_meta.get("filename", "")).strip()
        if src_name:
            try:
                src_path = _resolve_safe_file(self.server.data_dir, src_name, ALLOWED_SAVE_EXTS)
                if os.path.isfile(src_path):
                    with open(src_path, "rb") as sfh:
                        source_meta["tpBase64"] = base64.b64encode(sfh.read()).decode("ascii")
            except ValidationError:
                pass

    def _encode_tp_from_body(self, body: dict[str, Any], target_name: str) -> bytes:
        edits = body.get("edits")
        if not isinstance(edits, dict):
            raise ValidationError("edits must be an object.")
        source_bytes = self._resolve_tp_source_bytes(body)
        prog_name, _ = os.path.splitext(target_name)
        if source_bytes is not None:
            return tp_codec.apply_edits_and_encode(source_bytes, edits, new_prog_name=prog_name)
        return tp_codec.encode_new_tp(edits, new_prog_name=prog_name)

    def _write_tp_to_path(self, target_path: str, body: dict[str, Any]) -> dict[str, Any]:
        target_name = os.path.basename(target_path)
        encoded = self._encode_tp_from_body(body, target_name)
        _atomic_write_bytes(target_path, encoded)
        updated_program = tp_codec.parse_tp(encoded)
        file_id = self.server.register_file_handle(target_path) if self._is_loopback() else ""
        if self._is_loopback():
            recent_files.record_recent_file(self.server.config_dir, target_path)
        result: dict[str, Any] = {
            "filename": target_name,
            "folder": os.path.basename(os.path.dirname(target_path)),
            "size": len(encoded),
            "program": updated_program,
        }
        if file_id:
            result["fileId"] = file_id
        return result

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path

        dist_dir = os.path.realpath(os.path.join(self.server.app_dir, FRONTEND_DIST_REL))
        if path in ("/", "/index.html"):
            index_path = os.path.realpath(os.path.join(dist_dir, "index.html"))
            if not os.path.isfile(index_path):
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Frontend build not found."})
                return
            with open(index_path, "rb") as fh:
                self._send_bytes(HTTPStatus.OK, "text/html; charset=utf-8", fh.read())
            return

        if path.startswith("/assets/"):
            asset_name = path[len("/assets/") :]
            try:
                assets_dir = os.path.join(dist_dir, "assets")
                asset_path = _resolve_safe_file(assets_dir, asset_name, set(ASSET_MIME_TYPES.keys()))
                if not os.path.isfile(asset_path):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Asset not found."})
                    return
                _, ext = os.path.splitext(asset_path)
                with open(asset_path, "rb") as fh:
                    self._send_bytes(HTTPStatus.OK, ASSET_MIME_TYPES[ext.lower()], fh.read())
            except ValidationError:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Asset not found."})
            return

        if path == "/api/health":
            self._send_json(HTTPStatus.OK, {"status": "ok"})
            return

        if path == "/api/capabilities":
            is_local = self._is_loopback()
            self._send_json(
                HTTPStatus.OK,
                {
                    "desktopMode": is_local and desktop_dialogs.is_supported(),
                    "recentFilesSupported": is_local,
                    "configStore": "appdata",
                },
            )
            return

        if path == "/api/recent-files":
            try:
                self._require_loopback()
                items = recent_files.list_recent_entries(self.server.config_dir)
                self._send_json(HTTPStatus.OK, {"items": items})
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to read recent files."})
            return

        if path == "/api/files":
            try:
                files = _list_workspace_files(self.server.data_dir)
                self._send_json(HTTPStatus.OK, {"files": files})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to list files."})
            return

        if path == "/api/tool-profiles":
            try:
                profiles = tool_profiles.load_profiles(self.server.config_dir)
                self._send_json(HTTPStatus.OK, {"profiles": profiles})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to load tool profiles."})
            return

        if path == "/api/file":
            query = parse_qs(parsed.query)
            file_id = (query.get("fileId") or [""])[0]
            name = (query.get("name") or [""])[0]
            try:
                if file_id:
                    self._require_loopback()
                    target = self.server.resolve_file_handle(file_id, ALLOWED_READ_EXTS)
                else:
                    target = _resolve_safe_file(self.server.data_dir, name, ALLOWED_READ_EXTS)

                if not os.path.isfile(target):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found."})
                    return

                payload = _load_program_payload(target)
                if self._is_loopback():
                    payload["fileId"] = self.server.register_file_handle(target)
                self._send_json(HTTPStatus.OK, payload)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except ValidationError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (tp_codec.TpCodecError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to read file."})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        route = parsed.path

        if route == "/api/tool-profiles":
            try:
                body = self._read_json_body()
                profiles = tool_profiles.upsert_profile(self.server.config_dir, body)
                self._send_json(HTTPStatus.OK, {"profiles": profiles})
            except (ValidationError, tool_profiles.ProfileStoreError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to save tool profile."})
            return

        if route == "/api/parse-tp":
            try:
                body = self._read_json_body()
                filename = str(body.get("filename", "program.TP")).strip() or "program.TP"
                raw_b64 = body.get("base64")
                if not isinstance(raw_b64, str) or not raw_b64:
                    raise ValidationError("Missing base64 payload.")
                try:
                    raw_bytes = base64.b64decode(raw_b64, validate=True)
                except ValueError as exc:
                    raise ValidationError("Malformed base64 payload.") from exc
                program = tp_codec.parse_tp(raw_bytes)
                self._send_json(HTTPStatus.OK, {"filename": filename, "format": "tp", "program": program})
            except (ValidationError, tp_codec.TpCodecError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if route == "/api/dialog/open-program":
            try:
                self._require_loopback()
                body = self._read_json_body(allow_empty=True)
                init_dir = self._resolve_dialog_initial_dir(body)
                selected = desktop_dialogs.ask_open_file(
                    title="Open Robot Program / Project",
                    filetypes=(
                        ("CellCAM / FANUC Files", "*.tp *.TP *.ls *.LS *.ccm *.CCM"),
                        ("FANUC Binary (.TP)", "*.tp *.TP"),
                        ("CellCAM Project (.ccm)", "*.ccm *.CCM"),
                        ("FANUC ASCII (.LS)", "*.ls *.LS"),
                    ),
                    initial_dir=init_dir,
                    fallback_dir=self.server.data_dir,
                )
                if not selected:
                    self._send_json(HTTPStatus.OK, {"cancelled": True})
                    return
                target = _validate_selected_disk_path(selected, ALLOWED_READ_EXTS)
                if not os.path.isfile(target):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Selected file not found."})
                    return
                payload = _load_program_payload(target)
                payload["cancelled"] = False
                payload["fileId"] = self.server.register_file_handle(target)
                recent_files.record_recent_file(self.server.config_dir, target)
                self._send_json(HTTPStatus.OK, payload)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except (ValidationError, tp_codec.TpCodecError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to open selected file."})
            return

        if route == "/api/dialog/open-workpiece":
            try:
                self._require_loopback()
                body = self._read_json_body(allow_empty=True)
                init_dir = self._resolve_dialog_initial_dir(body)
                selected = desktop_dialogs.ask_open_file(
                    title="Load CAD Workpiece",
                    filetypes=(("3D Mesh Files", "*.stl *.STL *.obj *.OBJ"), ("STL", "*.stl *.STL"), ("OBJ", "*.obj *.OBJ")),
                    initial_dir=init_dir,
                    fallback_dir=self.server.data_dir,
                )
                if not selected:
                    self._send_json(HTTPStatus.OK, {"cancelled": True})
                    return
                target = _validate_selected_disk_path(selected, ALLOWED_WORKPIECE_EXTS)
                if not os.path.isfile(target):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Workpiece file not found."})
                    return
                with open(target, "rb") as fh:
                    raw = fh.read()
                if len(raw) > MAX_BODY_BYTES:
                    raise ValidationError("Workpiece file exceeds size limit.")
                recent_files.set_last_dir(self.server.config_dir, os.path.dirname(target))
                _, ext = os.path.splitext(target)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "cancelled": False,
                        "filename": os.path.basename(target),
                        "format": ext.lower().lstrip("."),
                        "base64": base64.b64encode(raw).decode("ascii"),
                    },
                )
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except ValidationError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to load workpiece."})
            return

        if route == "/api/open-recent":
            try:
                self._require_loopback()
                body = self._read_json_body()
                recent_id = str(body.get("id", "")).strip()
                target = recent_files.resolve_recent_path(self.server.config_dir, recent_id)
                if not target or not os.path.isfile(target):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Recent file no longer exists on disk."})
                    return
                payload = _load_program_payload(target)
                payload["fileId"] = self.server.register_file_handle(target)
                recent_files.record_recent_file(self.server.config_dir, target)
                self._send_json(HTTPStatus.OK, payload)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except (ValidationError, tp_codec.TpCodecError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to open recent file."})
            return

        if route == "/api/dialog/save-tp":
            try:
                self._require_loopback()
                body = self._read_json_body()
                init_name = str(body.get("suggestedName", "program.TP")).strip() or "program.TP"
                init_dir = self._resolve_dialog_initial_dir(body, create_docs=True)
                selected = desktop_dialogs.ask_save_file(
                    title="Save FANUC Program (.TP)",
                    default_ext=".TP",
                    initial_name=init_name,
                    filetypes=(("FANUC Binary (.TP)", "*.tp *.TP"),),
                    initial_dir=init_dir,
                    fallback_dir=self.server.paths.default_docs_dir,
                )
                if not selected:
                    self._send_json(HTTPStatus.OK, {"cancelled": True})
                    return
                target_path = _validate_selected_disk_path(selected, ALLOWED_SAVE_EXTS)
                result = self._write_tp_to_path(target_path, body)
                result["cancelled"] = False
                self._send_json(HTTPStatus.OK, result)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except FileNotFoundError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except (ValidationError, tp_codec.TpCodecError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to save .TP file."})
            return

        if route == "/api/dialog/save-ccm":
            try:
                self._require_loopback()
                body = self._read_json_body()
                project_payload = body.get("project")
                if not isinstance(project_payload, dict):
                    raise ValidationError("project must be an object.")
                self._ensure_ccm_tp_source(project_payload, body)

                init_name = str(body.get("suggestedName", "project.ccm")).strip() or "project.ccm"
                init_dir = self._resolve_dialog_initial_dir(body, create_docs=True)
                selected = desktop_dialogs.ask_save_file(
                    title="Save CellCAM Project (.ccm)",
                    default_ext=".ccm",
                    initial_name=init_name,
                    filetypes=(("CellCAM Project (.ccm)", "*.ccm"),),
                    initial_dir=init_dir,
                    fallback_dir=self.server.paths.default_docs_dir,
                )
                if not selected:
                    self._send_json(HTTPStatus.OK, {"cancelled": True})
                    return
                target_path = _validate_selected_disk_path(selected, ALLOWED_CCM_EXTS)
                validated, size = ccm_project.save_project_file(target_path, project_payload)
                file_id = self.server.register_file_handle(target_path)
                recent_files.record_recent_file(self.server.config_dir, target_path)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "cancelled": False,
                        "fileId": file_id,
                        "filename": os.path.basename(target_path),
                        "folder": os.path.basename(os.path.dirname(target_path)),
                        "size": size,
                        "project": validated,
                    },
                )
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except (ValidationError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to save .ccm project."})
            return

        if route == "/api/dialog/export-ls":
            try:
                self._require_loopback()
                body = self._read_json_body()
                ls_text = body.get("lsText")
                if not isinstance(ls_text, str):
                    raise ValidationError("lsText must be a string.")
                init_name = str(body.get("suggestedName", "PROGRAM.LS")).strip() or "PROGRAM.LS"
                init_dir = self._resolve_dialog_initial_dir(body, create_docs=True)
                selected = desktop_dialogs.ask_save_file(
                    title="Export FANUC ASCII (.LS)",
                    default_ext=".LS",
                    initial_name=init_name,
                    filetypes=(("FANUC ASCII (.LS)", "*.ls *.LS"),),
                    initial_dir=init_dir,
                    fallback_dir=self.server.paths.default_docs_dir,
                )
                if not selected:
                    self._send_json(HTTPStatus.OK, {"cancelled": True})
                    return
                target_path = _validate_selected_disk_path(selected, ALLOWED_LS_EXTS)
                data = ls_text.encode("utf-8")
                _atomic_write_bytes(target_path, data)
                recent_files.set_last_dir(self.server.config_dir, os.path.dirname(target_path))
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "cancelled": False,
                        "filename": os.path.basename(target_path),
                        "folder": os.path.basename(os.path.dirname(target_path)),
                        "size": len(data),
                    },
                )
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except ValidationError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except (OSError, RuntimeError):
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to export .LS file."})
            return

        if route == "/api/export-tp":
            try:
                body = self._read_json_body()
                raw_name = str(body.get("targetName", "PROGRAM.TP")).strip() or "PROGRAM.TP"
                base_name = os.path.basename(raw_name)
                if not base_name.lower().endswith(".tp"):
                    base_name += ".TP"
                encoded = self._encode_tp_from_body(body, base_name)
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "filename": base_name,
                        "size": len(encoded),
                        "base64": base64.b64encode(encoded).decode("ascii"),
                    },
                )
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except FileNotFoundError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except (ValidationError, tp_codec.TpCodecError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if route == "/api/save-ccm":
            try:
                body = self._read_json_body()
                target_file_id = str(body.get("targetFileId", "")).strip()
                overwrite = bool(body.get("overwrite", False))
                if target_file_id:
                    self._require_loopback()
                    target_path = self.server.resolve_file_handle(target_file_id, ALLOWED_CCM_EXTS)
                else:
                    target_name = str(body.get("targetName", "")).strip()
                    target_path = _resolve_safe_file(self.server.data_dir, target_name, ALLOWED_CCM_EXTS)
                    if os.path.exists(target_path) and not overwrite:
                        self._send_json(HTTPStatus.CONFLICT, {"error": "Target .ccm file already exists."})
                        return

                project_payload = body.get("project")
                if not isinstance(project_payload, dict):
                    raise ValidationError("project must be an object.")
                self._ensure_ccm_tp_source(project_payload, body)

                validated, size = ccm_project.save_project_file(target_path, project_payload)
                resp: dict[str, Any] = {
                    "filename": os.path.basename(target_path),
                    "folder": os.path.basename(os.path.dirname(target_path)),
                    "size": size,
                    "project": validated,
                }
                if self._is_loopback():
                    resp["fileId"] = self.server.register_file_handle(target_path)
                    recent_files.record_recent_file(self.server.config_dir, target_path)
                self._send_json(HTTPStatus.OK, resp)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except (ValidationError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to write .ccm file."})
            return

        if route == "/api/save-tp":
            try:
                body = self._read_json_body()
                target_file_id = str(body.get("targetFileId", "")).strip()
                overwrite = bool(body.get("overwrite", False))
                if target_file_id:
                    self._require_loopback()
                    target_path = self.server.resolve_file_handle(target_file_id, ALLOWED_SAVE_EXTS)
                else:
                    target_name = str(body.get("targetName", "")).strip()
                    target_path = _resolve_safe_file(self.server.data_dir, target_name, ALLOWED_SAVE_EXTS)
                    if os.path.exists(target_path) and not overwrite:
                        self._send_json(HTTPStatus.CONFLICT, {"error": "Target file already exists."})
                        return

                result = self._write_tp_to_path(target_path, body)
                if not self._is_loopback():
                    result.pop("fileId", None)
                self._send_json(HTTPStatus.OK, result)
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except FileNotFoundError as exc:
                self._send_json(HTTPStatus.NOT_FOUND, {"error": str(exc)})
            except (ValidationError, tp_codec.TpCodecError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to write file."})
            return

        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/recent-files":
            try:
                self._require_loopback()
                recent_files.clear_recent_files(self.server.config_dir)
                self._send_json(HTTPStatus.OK, {"items": []})
            except AccessDeniedError as exc:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to clear recent files."})
            return

        if parsed.path != "/api/tool-profiles":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return

        query = parse_qs(parsed.query)
        profile_id = (query.get("id") or [""])[0]
        try:
            profiles = tool_profiles.delete_profile(self.server.config_dir, profile_id)
            self._send_json(HTTPStatus.OK, {"profiles": profiles})
        except tool_profiles.ProfileStoreError as exc:
            status = HTTPStatus.NOT_FOUND if "not found" in str(exc).lower() else HTTPStatus.BAD_REQUEST
            self._send_json(status, {"error": str(exc)})
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to delete tool profile."})


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="CellCAM Desktop & HTTP Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind address (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Bind port (default: 8888)")
    parser.add_argument(
        "--dir",
        default=DEFAULT_WORKSPACE_DIR,
        help="Optional sample/workspace directory for .TP/.LS/.ccm files",
    )
    parser.add_argument(
        "--open-browser",
        action="store_true",
        help="Launch desktop app window / browser after starting the server",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Disable automatic desktop window launch in packaged executable mode",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    paths = app_paths.resolve_app_paths(workspace_override=args.dir)
    logger = _configure_logging(paths.logs_dir)

    try:
        server = TpAppServer((args.host, args.port), paths=paths, logger=logger)
    except OSError as exc:
        logger.error("Server bind failed on %s:%s (%s)", args.host, args.port, exc)
        print(f"Failed to start CellCAM on {args.host}:{args.port}: {exc}", file=sys.stderr)
        sys.exit(1)

    logger.info("CellCAM listening on http://%s:%s (config=%s)", args.host, args.port, paths.config_dir)
    print(f"CellCAM listening on http://{args.host}:{args.port} (config={paths.config_dir}, data={server.data_dir})")
    if not args.no_browser and (IS_FROZEN or args.open_browser):
        _schedule_desktop_launch(args.host, args.port)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
