"""Isolated static frontend and fixed upstream proxy for an existing n8n chat."""
import http.client
import json
import os
import re
import threading
from contract_review import (
    ContractError,
    EXTRACT_TIMEOUT,
    MAX_FILE,
    MAX_PAGES,
    MAX_TEXT,
    OCR_PAGE_TIMEOUT,
    REVIEW_TIMEOUT,
    bounded_extract,
    env_int,
    review,
)
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parent / 'web'
UPSTREAM = os.environ.get('CHAT_UPSTREAM', 'http://n8n:5678/webhook/dkc-assistant-chat')

# Pilot limits come from the environment so client (via /api/config) and server stay in sync.
CHAT_SLOTS_COUNT = env_int('CHAT_SLOTS', 12)
CONTRACT_SLOTS_COUNT = env_int('CONTRACT_SLOTS', 1)
CHAT_MAX_CHARS = env_int('CHAT_MAX_CHARS', 8000)
CHAT_MAX_BODY = env_int('CHAT_MAX_BODY_BYTES', 40000)
CHAT_STREAM_TIMEOUT = env_int('CHAT_STREAM_TIMEOUT_MS', 300000)
CONTRACT_EXTRACT_MAX_BODY = env_int('CONTRACT_EXTRACT_MAX_BODY_BYTES', 7200000)
CONTRACT_REVIEW_MAX_BODY = env_int('CONTRACT_REVIEW_MAX_BODY_BYTES', 140000)
SLOTS = threading.BoundedSemaphore(CHAT_SLOTS_COUNT)
CONTRACT_SLOTS = threading.BoundedSemaphore(CONTRACT_SLOTS_COUNT)

DEFAULT_SAMPLES = [
    'Как подать заявление на отпуск?',
    'Как создать договор в Directum RX?',
    'С какого этапа продолжится согласование после правок?',
]
DEFAULT_PROJECTS = [
    {'id': 'assistant', 'label': 'ИИ-помощник', 'icon': 'spark', 'mode': 'assistant', 'enabled': True},
    {'id': 'contracts', 'label': 'Проверка договоров', 'icon': 'check', 'mode': 'contracts', 'enabled': True},
    {'id': 'specifications', 'label': 'Генерация ТУ', 'icon': 'generate', 'mode': None, 'enabled': False},
    {'id': 'single-line', 'label': 'Распознавание однолинейных схем', 'icon': 'circuit', 'mode': None, 'enabled': False},
]


def ui_config():
    samples = [s.strip() for s in os.environ.get('UI_SAMPLE_QUESTIONS', '').split('|') if s.strip()] or DEFAULT_SAMPLES
    projects = DEFAULT_PROJECTS
    raw = os.environ.get('UI_PROJECTS_JSON', '')
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list) and parsed and all(isinstance(p, dict) for p in parsed):
                projects = parsed
        except ValueError:
            pass
    return {
        'chat': {
            'maxInputChars': CHAT_MAX_CHARS,
            'maxBodyBytes': CHAT_MAX_BODY,
            'streamTimeoutMs': CHAT_STREAM_TIMEOUT,
            'slots': CHAT_SLOTS_COUNT,
        },
        'contracts': {
            'maxFileMb': MAX_FILE // (1024 * 1024),
            'maxChars': MAX_TEXT,
            'maxPages': MAX_PAGES,
            'extractTimeoutMs': EXTRACT_TIMEOUT * 1000,
            'ocrPageTimeoutMs': OCR_PAGE_TIMEOUT * 1000,
            'reviewTimeoutMs': (REVIEW_TIMEOUT + 10) * 1000,
            'extractRequestMaxBytes': CONTRACT_EXTRACT_MAX_BODY,
            'reviewRequestMaxBytes': CONTRACT_REVIEW_MAX_BODY,
            'slots': CONTRACT_SLOTS_COUNT,
        },
        'samples': samples,
        'projects': projects,
    }


UI_CONFIG = ui_config()

DIST = Path(os.environ.get('UI_DIST', str(Path(__file__).resolve().parent / 'ui' / 'dist')))
STRICT_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
# Legacy web/ uses inline styles/scripts, so it can only be served with the old CSP.
LEGACY_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
}

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'AssistantUI'

    def log_message(self, fmt, *args):
        # Do not put questions, response bodies or session IDs into access logs.
        print('%s %s' % (self.command, self.path.split('?')[0]), flush=True)

    def headers_common(self, csp=STRICT_CSP, cache='no-store'):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cache-Control', cache)
        self.send_header('Content-Security-Policy', csp)

    def error_json(self, code, text):
        body = json.dumps({'error': text}).encode()
        self.send_response(code); self.headers_common()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def serve_dist(self):
        # Single-page build from ui/dist: hashed assets under /assets/ are cached for a year,
        # everything else (index.html, logos) is revalidated via weak ETag.
        path = urlsplit(self.path).path
        rel = 'index.html' if path in ('/', '/index.html') else path.lstrip('/')
        root = DIST.resolve()
        try:
            target = (root / rel).resolve()
            target.relative_to(root)
        except (ValueError, OSError):
            return self.error_json(404, 'Not found')
        if not target.is_file():
            return self.error_json(404, 'Not found')
        stat = target.stat()
        etag = 'W/"%x-%x"' % (stat.st_mtime_ns, stat.st_size)
        cache = 'public, max-age=31536000, immutable' if rel.startswith('assets/') else 'no-store'
        if self.headers.get('If-None-Match') == etag:
            self.send_response(304)
            self.headers_common(cache=cache)
            self.send_header('ETag', etag)
            self.end_headers()
            return
        body = target.read_bytes()
        self.send_response(200)
        self.headers_common(cache=cache)
        self.send_header('ETag', etag)
        self.send_header('Content-Type', MIME_TYPES.get(target.suffix.lower(), 'application/octet-stream'))
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        csp = STRICT_CSP
        if path == '/health':
            body = b'{"status":"ok"}'
            mime = 'application/json'
        elif path == '/api/config':
            body = json.dumps(UI_CONFIG, ensure_ascii=False).encode()
            mime = 'application/json; charset=utf-8'
        elif (DIST / 'index.html').is_file():
            return self.serve_dist()
        else:
            # Fallback to the legacy static UI until ui/dist is built and web/ is removed.
            names = {'/': ('index.html', 'text/html; charset=utf-8'), '/index.html': ('index.html', 'text/html; charset=utf-8'), '/chat-api.js': ('chat-api.js', 'text/javascript; charset=utf-8'), '/markdown.js': ('markdown.js', 'text/javascript; charset=utf-8'), '/vendor/marked.umd.js': ('vendor/marked.umd.js', 'text/javascript; charset=utf-8'), '/vendor/purify.min.js': ('vendor/purify.min.js', 'text/javascript; charset=utf-8'), '/contracts.js': ('contracts.js', 'text/javascript; charset=utf-8'), '/contracts.css': ('contracts.css', 'text/css; charset=utf-8'), '/dkc.png': ('dkc.png', 'image/png')}
            if path not in names:
                return self.error_json(404, 'Not found')
            name, mime = names[path]
            body = (WEB/name).read_bytes()
            csp = LEGACY_CSP
        self.send_response(200); self.headers_common(csp)
        self.send_header('Content-Type', mime); self.send_header('Content-Length', str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def contract_request(self):
        origin = self.headers.get('Origin')
        if origin and urlsplit(origin).netloc != self.headers.get('Host'):
            return self.error_json(403, 'Origin not allowed')
        if self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
            return self.error_json(415, 'JSON required')
        if not CONTRACT_SLOTS.acquire(blocking=False):
            return self.error_json(429, 'Проверка уже выполняется. Повторите после её завершения')
        try:
            length = int(self.headers.get('Content-Length', '0'))
            limit = CONTRACT_EXTRACT_MAX_BODY if self.path.endswith('/extract') else CONTRACT_REVIEW_MAX_BODY
            if not 0 < length <= limit:
                return self.error_json(413, 'Файл или текст слишком большой')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                raise ContractError('Некорректный запрос')
            result = bounded_extract(payload) if self.path.endswith('/extract') else review(payload)
            body = json.dumps(result, ensure_ascii=False).encode()
            self.send_response(200); self.headers_common()
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers(); self.wfile.write(body)
        except ContractError as e:
            self.error_json(422, str(e))
        except (ValueError, TypeError):
            self.error_json(400, 'Некорректный запрос')
        except (OSError, http.client.HTTPException):
            self.error_json(502, 'Соединение с процессом проверки прервалось. Повторите позже')
        finally:
            CONTRACT_SLOTS.release()

    def do_POST(self):
        if self.path in ('/api/contracts/extract', '/api/contracts/review'):
            return self.contract_request()
        if self.path != '/api/chat':
            return self.error_json(404, 'Not found')
        origin = self.headers.get('Origin')
        if origin and urlsplit(origin).netloc != self.headers.get('Host'):
            return self.error_json(403, 'Origin not allowed')
        if self.headers.get('Content-Type', '').split(';')[0].strip() != 'application/json':
            return self.error_json(415, 'JSON required')
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= CHAT_MAX_BODY:
                return self.error_json(413, 'Invalid request size')
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict) or body.get('action') != 'sendMessage':
                raise ValueError()
            q, sid = body.get('chatInput'), body.get('sessionId')
            if not isinstance(q, str) or not q.strip() or len(q) > CHAT_MAX_CHARS:
                raise ValueError()
            if not isinstance(sid, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{8,120}', sid):
                raise ValueError()
        except (ValueError, TypeError, json.JSONDecodeError):
            return self.error_json(400, 'Invalid chat request')
        if not SLOTS.acquire(blocking=False):
            return self.error_json(429, 'Busy')
        upstream = None
        started = False
        try:
            u = urlsplit(UPSTREAM)
            cls = http.client.HTTPSConnection if u.scheme == 'https' else http.client.HTTPConnection
            upstream = cls(u.hostname, u.port, timeout=300)
            payload = json.dumps({'action': 'sendMessage', 'sessionId': sid, 'chatInput': q}).encode()
            upstream.request('POST', u.path, body=payload, headers={'Content-Type': 'application/json'})
            response = upstream.getresponse()
            if response.status != 200:
                return self.error_json(502, 'Upstream unavailable')
            self.send_response(200); self.headers_common()
            self.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
            self.send_header('Transfer-Encoding', 'chunked'); self.end_headers(); started = True
            while True:
                chunk = response.read1(4096)
                if not chunk:
                    break
                self.wfile.write(('%x\r\n' % len(chunk)).encode() + chunk + b'\r\n'); self.wfile.flush()
            self.wfile.write(b'0\r\n\r\n'); self.wfile.flush()
        except (OSError, http.client.HTTPException):
            if not started:
                self.error_json(502, 'Upstream unavailable')
            else:
                self.close_connection = True
        finally:
            if upstream:
                upstream.close()
            SLOTS.release()

if __name__ == '__main__':
    server = ThreadingHTTPServer((os.environ.get('UI_BIND', '127.0.0.1'), int(os.environ.get('UI_PORT', '8081'))), Handler)
    server.serve_forever()
