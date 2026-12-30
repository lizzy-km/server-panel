#!/usr/bin/env python3
"""Installed by Server Panel: an HTTP API in front of the claude_jobs queue. Listens on 127.0.0.1 only (put HTTPS in front of it).

POST /prompts {"prompt": "...", "skill": "optional-name",
               "images": [{"type": "image/png", "data": "<base64>"}]}   (optional)  -> 202 {"id": 1, "status": "pending"}
GET  /prompts/<id>               -> 200 {"id": 1, "status": "done", "result": "...", "error": null}
Every request needs "Authorization: Bearer <token>". An app sees only the prompts it sent.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKENS = os.environ.get("TOKENS_FILE", "/etc/panel-claude-api.apps")
DB_NAME = os.environ["DB_NAME"]
MAX_IMAGES = 5
MAX_IMAGE = 5 * 1024 * 1024
MAX_BODY = MAX_IMAGES * MAX_IMAGE * 4 // 3 + 200 * 1024  # base64 images plus the prompt
# the file must start the way its type says
MAGIC = {"image/png": lambda b: b[:8] == b"\x89PNG\r\n\x1a\n", "image/jpeg": lambda b: b[:3] == b"\xff\xd8\xff",
         "image/webp": lambda b: b[:4] == b"RIFF" and b[8:12] == b"WEBP"}
MAX_PROMPT = 20000
lock = threading.Lock()  # so two requests cannot both slip under a daily limit


def sql(statements):
    """Run SQL with the mysql client (on stdin, so nothing shows in the process list). Text is always sent as hex."""
    r = subprocess.run(["mysql", "-u", "claude_api", "-D", DB_NAME, "-N", "-B", "--default-character-set=utf8mb4"],
                       input=statements, capture_output=True, text=True, encoding="utf-8", timeout=30)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip())
    return [line.split("\t") for line in r.stdout.splitlines() if line]


def unhex(value):
    return None if value == "NULL" else bytes.fromhex(value).decode("utf-8", "replace")


def check_images(images):
    """[(media type, clean base64)], or ValueError with a message for the app."""
    if not isinstance(images, list) or len(images) > MAX_IMAGES:
        raise ValueError("Send up to %d images, as a list" % MAX_IMAGES)
    out = []
    for image in images:
        try:
            media = image["type"]
            raw = base64.b64decode(image["data"], validate=True)
            fits = MAGIC[media](raw)
        except Exception:  # noqa: BLE001
            raise ValueError('Each image is {"type": "image/png", "image/jpeg" or "image/webp", "data": "<base64>"}')
        if not fits:
            raise ValueError("An image is not really of type %s" % media)
        if len(raw) > MAX_IMAGE:
            raise ValueError("Each image can have up to %d MB" % (MAX_IMAGE // 1024 // 1024))
        out.append((media, base64.b64encode(raw).decode("ascii")))
    return out


def app_for(header):
    """(name, daily limit) for a bearer token, read on every request so that revoking takes effect at once."""
    if not header or not header.startswith("Bearer "):
        return None
    digest = hashlib.sha256(header[7:].strip().encode("utf-8")).hexdigest()
    try:
        with open(TOKENS, encoding="utf-8") as f:
            for line in f:
                parts = line.split()
                if len(parts) == 3 and hmac.compare_digest(parts[1], digest):
                    return parts[0], int(parts[2])
    except FileNotFoundError:
        return None
    return None


class Handler(BaseHTTPRequestHandler):
    server_version = "claude-api"
    sys_version = ""
    timeout = 30

    def reply(self, code, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self.reply(200, {"ok": True})
        app = app_for(self.headers.get("Authorization"))
        if not app:
            return self.reply(401, {"error": "Missing or unknown token"})
        m = re.fullmatch(r"/prompts/([0-9]{1,18})", self.path)
        if not m:
            return self.reply(404, {"error": "Not found"})
        try:
            rows = sql("SELECT j.status, HEX(j.result), HEX(j.error) FROM claude_jobs j JOIN claude_api_jobs a ON a.job_id = j.id "
                       "WHERE j.id = %d AND a.app = '%s';" % (int(m.group(1)), app[0]))
        except Exception as e:  # noqa: BLE001
            self.log_error("database: %s", e)
            return self.reply(503, {"error": "The database is not available"})
        if not rows:
            return self.reply(404, {"error": "Not found"})
        status, result, error = rows[0]
        return self.reply(200, {"id": int(m.group(1)), "status": status, "result": unhex(result), "error": unhex(error)})

    def do_POST(self):
        app = app_for(self.headers.get("Authorization"))
        if not app:
            return self.reply(401, {"error": "Missing or unknown token"})
        if self.path != "/prompts":
            return self.reply(404, {"error": "Not found"})
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.reply(411, {"error": "Content-Length is required"})
        if length < 0 or length > MAX_BODY:
            return self.reply(413, {"error": "The request is too large"})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            prompt = body["prompt"]
            skill = body.get("skill") or ""
            images = body.get("images") or []
            data = prompt.replace("\0", "").strip().encode("utf-8")
        except Exception:  # noqa: BLE001
            return self.reply(400, {"error": 'Send JSON like {"prompt": "..."}'})
        if not data or len(prompt) > MAX_PROMPT:
            return self.reply(400, {"error": "The prompt must have 1 to %d characters" % MAX_PROMPT})
        name, limit = app
        try:
            images = check_images(images)
        except ValueError as e:
            return self.reply(400, {"error": str(e)})
        if not isinstance(skill, str) or not re.fullmatch(r"[A-Za-z0-9_-]{0,45}", skill):
            return self.reply(400, {"error": "Unknown skill"})
        try:
            with lock:
                used = int(sql("SELECT COUNT(*) FROM claude_api_jobs WHERE app = '%s' AND created_at > NOW() - INTERVAL 1 DAY;" % name)[0][0])
                if used >= limit:
                    return self.reply(429, {"error": "Daily limit of %d prompts reached" % limit})
                if skill:
                    rows = sql("SELECT apps FROM claude_skills WHERE name = '%s';" % skill)
                    apps = rows[0][0] if rows else ""
                    if apps != "*" and name not in apps.split(","):
                        return self.reply(403, {"error": "This app cannot use that skill"})
                # learning is switched on for an app by the panel, never by the request
                learn = "auto-" + name
                if not sql("SELECT 1 FROM claude_skills WHERE name = '%s' AND auto = 1;" % learn):
                    learn = ""
                extra = [(column, value) for column, value in (("skill", skill), ("learn", learn)) if value]
                pictures = "".join("INSERT INTO claude_job_images (job_id, n, media, data) VALUES (LAST_INSERT_ID(), %d, '%s', '%s'); "
                                   % (n, media, encoded) for n, (media, encoded) in enumerate(images))
                job = sql("START TRANSACTION; INSERT INTO claude_jobs (prompt%s) VALUES (CONVERT(X'%s' USING utf8mb4)%s); "
                          "INSERT INTO claude_api_jobs (job_id, app) VALUES (LAST_INSERT_ID(), '%s'); %sSELECT LAST_INSERT_ID(); COMMIT;"
                          % ("".join(", " + c for c, _ in extra), data.hex(), "".join(", '%s'" % v for _, v in extra), name, pictures))[0][0]
        except Exception as e:  # noqa: BLE001
            self.log_error("database: %s", e)
            return self.reply(503, {"error": "The database is not available"})
        return self.reply(202, {"id": int(job), "status": "pending"})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "8790"))), Handler).serve_forever()
