#!/usr/bin/env python3
"""
Local server for the Bulk DB Update UI.

It serves the UI and exposes a local-only /api/run endpoint that streams one
JSON line per batch. Dry-run mode never calls the remote API.
"""

from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse
import datetime
import json
import socket
import time
import urllib.error
import urllib.request
import urllib.parse


ROOT = Path(__file__).resolve().parent
LOG_DIR = ROOT / "run-logs"
CLIENT_EVENT_LOG = ROOT / "client-events.jsonl"
MAX_BATCH_SIZE = 50


def chunked(values, size):
    for index in range(0, len(values), size):
        yield values[index : index + size]


def build_body(payload, ids):
    return {
        "operation": "UPDATE",
        "tableName": payload["tableName"],
        "updates": payload["updates"],
        "whereConditions": [
            {
                "column": payload["idColumn"],
                "operator": "IN",
                "value": ids,
            }
        ],
    }


def post_json(url, headers, body, timeout=30):
    data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        return 0, f"Network error: {reason}"
    except socket.timeout:
        return 0, "Network error: request timed out"
    except Exception as exc:
        return 0, f"Request error: {exc}"


def request_json(url, headers, body, timeout=30):
    data = json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read().decode("utf-8", errors="replace"), dict(response.getheaders())
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace"), dict(exc.headers.items())
    except urllib.error.URLError as exc:
        reason = getattr(exc, "reason", exc)
        return 0, f"Network error: {reason}", {}
    except socket.timeout:
        return 0, "Network error: request timed out", {}
    except Exception as exc:
        return 0, f"Request error: {exc}", {}


def find_nested_value(value, names):
    if isinstance(value, dict):
        lowered = {str(key).lower(): key for key in value}
        for name in names:
            key = lowered.get(name.lower())
            if key is not None and value[key]:
                return value[key]
        for child in value.values():
            found = find_nested_value(child, names)
            if found:
                return found
    elif isinstance(value, list):
        for child in value:
            found = find_nested_value(child, names)
            if found:
                return found
    return ""


def header_lookup(headers, name):
    for key, value in headers.items():
        if key.lower() == name.lower():
            return value
    return ""


def extract_login_auth(status, response_text, response_headers):
    parsed = {}
    try:
        parsed = json.loads(response_text) if response_text else {}
    except json.JSONDecodeError:
        parsed = {}

    token = (
        header_lookup(response_headers, "token")
        or find_nested_value(parsed, ["token", "accessToken", "access_token", "authToken"])
    )
    token_id = (
        header_lookup(response_headers, "tokenId")
        or find_nested_value(parsed, ["tokenId", "token_id", "sessionTokenId"])
    )
    cookie = header_lookup(response_headers, "Set-Cookie")

    return {
        "ok": 200 <= status < 300,
        "httpStatus": status,
        "token": str(token) if token else "",
        "tokenId": str(token_id) if token_id else "",
        "cookie": str(cookie).split(";", 1)[0] if cookie else "",
    }


def validate_payload(payload):
    if "updates" not in payload and "updateColumn" in payload:
        payload["updates"] = {payload["updateColumn"]: payload.get("updateValue", "")}

    required = ["apiUrl", "tableName", "idColumn", "updates", "ids", "batchSize"]
    missing = [key for key in required if key not in payload or payload[key] in ("", None)]
    if missing:
        return f"Missing required fields: {', '.join(missing)}"

    if not isinstance(payload["updates"], dict) or not payload["updates"]:
        return "updates must be a non-empty object."

    if not all(isinstance(key, str) and key.strip() for key in payload["updates"]):
        return "Every update column must be a non-empty string."

    if not isinstance(payload["ids"], list) or not payload["ids"]:
        return "IDs must be a non-empty list."

    if not all(isinstance(value, int) for value in payload["ids"]):
        return "Every ID must be an integer."

    batch_size = int(payload["batchSize"])
    if batch_size < 1 or batch_size > MAX_BATCH_SIZE:
        return "Batch size must be between 1 and 50."

    path = urllib.parse.urlparse(payload["apiUrl"]).path.lower()
    if "/login" in path:
        return "API URL points to login endpoint. Use the DB update mutation URL."

    if payload.get("execute"):
        phrase = f"UPDATE {len(payload['ids'])} IDS"
        if payload.get("confirmation") != phrase:
            return f"Confirmation must match: {phrase}"
        if not payload.get("token") or not payload.get("tokenId"):
            return "token and tokenId are required for execution."

    return None


def make_run_log_path():
    LOG_DIR.mkdir(exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    return LOG_DIR / f"bulk-update-{stamp}.jsonl"


def append_log(path, record):
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, sort_keys=True) + "\n")


def append_client_event(record):
    with CLIENT_EVENT_LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, sort_keys=True) + "\n")


def redact_value(value):
    text = str(value or "")
    if len(text) <= 4:
        return "***"
    return f"{text[:2]}***{text[-2:]}"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format, *args):
        print(f"{self.address_string()} - {format % args}")

    def send_json(self, status, body):
        encoded = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path == "/api/health":
            self.send_json(200, {"ok": True})
            return
        super().do_GET()

    def do_POST(self):
        if self.path == "/api/client-event":
            self.handle_client_event()
            return

        if self.path == "/api/login":
            self.handle_login()
            return

        if self.path != "/api/run":
            self.send_error(404)
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            self.send_json(400, {"error": f"Invalid JSON: {exc}"})
            return

        error = validate_payload(payload)
        if error:
            try:
                log_path = make_run_log_path()
                append_log(
                    log_path,
                    {
                        "type": "validation_error",
                        "error": error,
                        "apiUrl": payload.get("apiUrl"),
                        "tableName": payload.get("tableName"),
                        "idColumn": payload.get("idColumn"),
                        "updates": payload.get("updates"),
                        "idCount": len(payload.get("ids", [])) if isinstance(payload.get("ids"), list) else None,
                    },
                )
            except Exception:
                pass
            self.send_json(400, {"error": error})
            return

        log_path = make_run_log_path()
        log_label = str(log_path.relative_to(ROOT))
        safe_payload = {
            "execute": bool(payload.get("execute")),
            "apiUrl": payload["apiUrl"],
            "tableName": payload["tableName"],
            "idColumn": payload["idColumn"],
            "updates": payload["updates"],
            "idCount": len(payload["ids"]),
            "batchSize": payload["batchSize"],
            "delaySeconds": payload.get("delaySeconds"),
            "stopOnFailure": payload.get("stopOnFailure", True),
            "auth": {
                "tokenPresent": bool(payload.get("token")),
                "tokenIdPresent": bool(payload.get("tokenId")),
                "cookiePresent": bool(payload.get("cookie")),
            },
        }
        append_log(log_path, {"type": "start", "payload": safe_payload})

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        execute = bool(payload.get("execute"))
        stop_on_failure = bool(payload.get("stopOnFailure", True))
        delay_seconds = max(float(payload.get("delaySeconds") or 0), 0)
        batches = list(chunked(payload["ids"], int(payload["batchSize"])))
        print(
            f"Run requested: execute={execute}, table={payload['tableName']}, "
            f"updates={list(payload['updates'].keys())}, ids={len(payload['ids'])}, batches={len(batches)}"
        )
        start_event = {"type": "start", "logFile": log_label}
        self.wfile.write((json.dumps(start_event) + "\n").encode("utf-8"))
        self.wfile.flush()
        headers = {
            "User-Agent": "Yaak/1.0",
            "Accept": "*/*",
            "Cache-Control": "no-cache",
            "Content-Type": "application/json",
        }

        if execute:
            headers["token"] = payload["token"]
            headers["tokenId"] = payload["tokenId"]
            if payload.get("cookie"):
                headers["Cookie"] = payload["cookie"]

        failed = False
        for index, ids in enumerate(batches, start=1):
            body = build_body(payload, ids)
            event = {
                "type": "batch",
                "batch": index,
                "totalBatches": len(batches),
                "idCount": len(ids),
                "firstId": ids[0],
                "lastId": ids[-1],
            }

            if execute:
                status, response_text = post_json(payload["apiUrl"], headers, body)
                ok = 200 <= status < 300
                message = "" if ok else response_text[:300]
                if status == 401 and not message:
                    message = "Unauthorized by mutation API. Paste today's valid token/tokenId, and include Cookie if Yaak sends one."
                elif status == 403 and not message:
                    message = "Forbidden by mutation API. The pasted auth does not have permission for this update."
                print(f"Batch {index}/{len(batches)}: status={status}, ok={ok}, ids={ids[0]}..{ids[-1]}")
                event.update(
                    {
                        "ok": ok,
                        "status": "success" if ok else "failed",
                        "httpStatus": status,
                        "response": response_text[:1000],
                        "message": message,
                    }
                )
                failed = failed or not ok
            else:
                event.update(
                    {
                        "ok": True,
                        "status": "dry_run",
                        "httpStatus": None,
                        "request": body,
                    }
                )

            append_log(log_path, {**event, "request": body})
            self.wfile.write((json.dumps(event) + "\n").encode("utf-8"))
            self.wfile.flush()

            if failed and stop_on_failure:
                break

            if execute and delay_seconds:
                time.sleep(delay_seconds)

        done = {"type": "done", "failed": failed, "executed": execute, "logFile": log_label}
        append_log(log_path, done)
        self.wfile.write((json.dumps(done) + "\n").encode("utf-8"))
        self.wfile.flush()

    def handle_login(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            self.send_json(400, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        login_url = payload.get("loginUrl", "").strip()
        username = payload.get("username", "").strip()
        password = payload.get("password", "")
        device_id = payload.get("deviceId", "").strip()

        if not login_url or not username or not password:
            self.send_json(400, {"ok": False, "error": "loginUrl, username, and password are required."})
            return

        headers = {
            "User-Agent": "Yaak/1.0",
            "Accept": "*/*",
            "Cache-Control": "no-cache",
            "Content-Type": "application/json",
        }
        if device_id:
            headers["deviceId"] = device_id
        if payload.get("token"):
            headers["token"] = payload["token"]
        if payload.get("tokenId"):
            headers["tokenId"] = payload["tokenId"]
        if payload.get("cookie"):
            headers["Cookie"] = payload["cookie"]

        print(f"Login requested: url={login_url}, username={redact_value(username)}, deviceId={redact_value(device_id)}")
        status, response_text, response_headers = request_json(
            login_url,
            headers,
            {"username": username, "password": password},
        )
        auth = extract_login_auth(status, response_text, response_headers)

        if not auth["ok"]:
            self.send_json(
                502,
                {
                    "ok": False,
                    "error": f"Login API returned HTTP {status}: {response_text[:300]}",
                    "httpStatus": status,
                },
            )
            return

        if not auth["token"] or not auth["tokenId"]:
            self.send_json(
                200,
                {
                    **auth,
                    "ok": True,
                    "error": "Login succeeded, but token/tokenId were not found in response.",
                },
            )
            return

        self.send_json(200, auth)

    def handle_client_event(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as exc:
            self.send_json(400, {"ok": False, "error": f"Invalid JSON: {exc}"})
            return

        event = {
            "type": "client_event",
            "timestamp": datetime.datetime.now().isoformat(),
            "client": self.client_address[0],
            "action": payload.get("action"),
            "detail": payload.get("detail", {}),
        }
        append_client_event(event)
        print(f"Client event: action={event['action']}, detail={event['detail']}")
        self.send_json(200, {"ok": True})


def main():
    parser = argparse.ArgumentParser(description="Serve the Bulk DB Update UI locally.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Bulk update UI running at http://{args.host}:{args.port}/")
    server.serve_forever()


if __name__ == "__main__":
    main()
