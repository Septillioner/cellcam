"""Stdlib HTTP server exposing the FANUC TP simulator and workspace file API."""

from __future__ import annotations

import argparse
import base64
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import re
from typing import Any
from urllib.parse import parse_qs, urlparse

import ccm_project
import tool_profiles
import tp_codec

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
APP_DIR = os.path.dirname(BACKEND_DIR)
DEFAULT_DATA_SUBDIR = "data"
DEFAULT_HOST = os.environ.get("TP_HOST", "0.0.0.0")
DEFAULT_PORT = int(os.environ.get("TP_PORT", "8888"))
DEFAULT_DATA_DIR = os.environ.get("TP_DATA_DIR", os.path.join(APP_DIR, DEFAULT_DATA_SUBDIR))
MAX_BODY_BYTES = 50 * 1024 * 1024

SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")
ALLOWED_READ_EXTS = {".tp", ".ls", ".ccm"}
ALLOWED_SAVE_EXTS = {".tp"}
ALLOWED_CCM_EXTS = {".ccm"}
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


def _list_workspace_files(data_dir: str) -> list[dict[str, Any]]:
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


class TpAppServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"

    def __init__(self, server_address: tuple[str, int], app_dir: str, data_dir: str) -> None:
        self.app_dir = os.path.realpath(app_dir)
        self.data_dir = os.path.realpath(data_dir)
        os.makedirs(self.data_dir, exist_ok=True)
        super().__init__(server_address, TpRequestHandler)


class TpRequestHandler(BaseHTTPRequestHandler):
    server: TpAppServer

    def log_message(self, fmt: str, *args: Any) -> None:
        # Suppress default stderr chatter unless debugging.
        return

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

    def _read_json_body(self) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            raise ValidationError("Missing Content-Length header.")
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValidationError("Invalid Content-Length header.") from exc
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

        if path == "/api/files":
            try:
                files = _list_workspace_files(self.server.data_dir)
                self._send_json(HTTPStatus.OK, {"files": files})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to list files."})
            return

        if path == "/api/tool-profiles":
            try:
                profiles = tool_profiles.load_profiles(self.server.data_dir)
                self._send_json(HTTPStatus.OK, {"profiles": profiles})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to load tool profiles."})
            return

        if path == "/api/file":
            query = parse_qs(parsed.query)
            name = (query.get("name") or [""])[0]
            try:
                target = _resolve_safe_file(self.server.data_dir, name, ALLOWED_READ_EXTS)
                if not os.path.isfile(target):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "File not found."})
                    return
                _, ext = os.path.splitext(target)
                ext_lower = ext.lower()
                if ext_lower == ".ccm":
                    project = ccm_project.load_project_file(target)
                    self._send_json(HTTPStatus.OK, {"filename": name, "format": "ccm", "project": project})
                    return

                with open(target, "rb") as fh:
                    raw = fh.read()
                if ext_lower == ".tp":
                    program = tp_codec.parse_tp(raw)
                    raw_b64 = base64.b64encode(raw).decode("ascii")
                    self._send_json(
                        HTTPStatus.OK,
                        {"filename": name, "format": "tp", "program": program, "rawBase64": raw_b64},
                    )
                else:
                    text = raw.decode("utf-8", errors="replace")
                    self._send_json(HTTPStatus.OK, {"filename": name, "format": "ls", "text": text})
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
        if parsed.path == "/api/tool-profiles":
            try:
                body = self._read_json_body()
                profiles = tool_profiles.upsert_profile(self.server.data_dir, body)
                self._send_json(HTTPStatus.OK, {"profiles": profiles})
            except (ValidationError, tool_profiles.ProfileStoreError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to save tool profile."})
            return

        if parsed.path == "/api/parse-tp":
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

        if parsed.path == "/api/save-ccm":
            try:
                body = self._read_json_body()
                target_name = str(body.get("targetName", "")).strip()
                target_path = _resolve_safe_file(self.server.data_dir, target_name, ALLOWED_CCM_EXTS)
                overwrite = bool(body.get("overwrite", False))
                if os.path.exists(target_path) and not overwrite:
                    self._send_json(HTTPStatus.CONFLICT, {"error": "Target .ccm file already exists."})
                    return

                project_payload = body.get("project")
                if not isinstance(project_payload, dict):
                    raise ValidationError("project must be an object.")

                source_meta = project_payload.get("source")
                if (
                    isinstance(source_meta, dict)
                    and source_meta.get("format") == "tp"
                    and not source_meta.get("tpBase64")
                ):
                    src_name = str(source_meta.get("filename", "")).strip()
                    if src_name:
                        try:
                            src_path = _resolve_safe_file(self.server.data_dir, src_name, ALLOWED_SAVE_EXTS)
                            if os.path.isfile(src_path):
                                with open(src_path, "rb") as sfh:
                                    source_meta["tpBase64"] = base64.b64encode(sfh.read()).decode("ascii")
                        except ValidationError:
                            pass

                validated, size = ccm_project.save_project_file(target_path, project_payload)
                self._send_json(
                    HTTPStatus.OK,
                    {"filename": target_name, "size": size, "project": validated},
                )
            except (ValidationError, ccm_project.CcmProjectError) as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            except OSError:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to write .ccm file."})
            return

        if parsed.path != "/api/save-tp":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return

        try:
            body = self._read_json_body()
            target_name = str(body.get("targetName", "")).strip()
            target_path = _resolve_safe_file(self.server.data_dir, target_name, ALLOWED_SAVE_EXTS)
            overwrite = bool(body.get("overwrite", False))
            if os.path.exists(target_path) and not overwrite:
                self._send_json(HTTPStatus.CONFLICT, {"error": "Target file already exists."})
                return

            source_b64 = body.get("sourceBase64")
            if source_b64 is not None:
                if not isinstance(source_b64, str):
                    raise ValidationError("Invalid sourceBase64 payload.")
                try:
                    source_bytes = base64.b64decode(source_b64, validate=True)
                except ValueError as exc:
                    raise ValidationError("Malformed base64 source.") from exc
            else:
                source_name = str(body.get("sourceName", "")).strip()
                source_path = _resolve_safe_file(self.server.data_dir, source_name, ALLOWED_SAVE_EXTS)
                if not os.path.isfile(source_path):
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "Source .TP file not found."})
                    return
                with open(source_path, "rb") as fh:
                    source_bytes = fh.read()

            edits = body.get("edits")
            if not isinstance(edits, dict):
                raise ValidationError("edits must be an object.")

            prog_name, _ = os.path.splitext(target_name)
            encoded = tp_codec.apply_edits_and_encode(source_bytes, edits, new_prog_name=prog_name)
            tmp_path = target_path + ".tmp"
            with open(tmp_path, "wb") as fh:
                fh.write(encoded)
            os.replace(tmp_path, target_path)

            updated_program = tp_codec.parse_tp(encoded)
            self._send_json(
                HTTPStatus.OK,
                {
                    "filename": target_name,
                    "size": len(encoded),
                    "program": updated_program,
                },
            )
        except ValidationError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except tp_codec.TpCodecError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to write file."})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/tool-profiles":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found."})
            return

        query = parse_qs(parsed.query)
        profile_id = (query.get("id") or [""])[0]
        try:
            profiles = tool_profiles.delete_profile(self.server.data_dir, profile_id)
            self._send_json(HTTPStatus.OK, {"profiles": profiles})
        except tool_profiles.ProfileStoreError as exc:
            status = HTTPStatus.NOT_FOUND if "not found" in str(exc).lower() else HTTPStatus.BAD_REQUEST
            self._send_json(status, {"error": str(exc)})
        except OSError:
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Failed to delete tool profile."})


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="CellCAM HTTP Server")
    parser.add_argument("--host", default=DEFAULT_HOST, help="Bind address (default: 0.0.0.0)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="Bind port (default: 8888)")
    parser.add_argument(
        "--dir",
        default=DEFAULT_DATA_DIR,
        help="Workspace data directory for .TP/.LS/.ccm files and profiles",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    server = TpAppServer((args.host, args.port), app_dir=APP_DIR, data_dir=args.dir)
    print(f"CellCAM listening on http://{args.host}:{args.port} (dir={server.data_dir})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
