"""Isolated static frontend and fixed upstream proxy for an existing n8n chat."""
import http.client
import json
import os
import re
import threading
from contract_review import bounded_extract, review, ContractError
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parent / 'web'
UPSTREAM = os.environ.get('CHAT_UPSTREAM', 'http://n8n:5678/webhook/REPLACE_WITH_IMPORTED_WEBHOOK/chat')
SLOTS = threading.BoundedSemaphore(12)
CONTRACT_SLOTS = threading.BoundedSemaphore(1)

class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'AssistantUI'

    def log_message(self, fmt, *args):
        # Do not put questions, response bodies or session IDs into access logs.
        print('%s %s' % (self.command, self.path.split('?')[0]), flush=True)

    def headers_common(self):
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Referrer-Policy', 'no-referrer')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")

    def error_json(self, code, text):
        body = json.dumps({'error': text}).encode()
        self.send_response(code); self.headers_common()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/health':
            body = b'{"status":"ok"}'
            mime = 'application/json'
        else:
            names = {'/': ('index.html', 'text/html; charset=utf-8'), '/index.html': ('index.html', 'text/html; charset=utf-8'), '/chat-api.js': ('chat-api.js', 'text/javascript; charset=utf-8'), '/markdown.js': ('markdown.js', 'text/javascript; charset=utf-8'), '/vendor/marked.umd.js': ('vendor/marked.umd.js', 'text/javascript; charset=utf-8'), '/vendor/purify.min.js': ('vendor/purify.min.js', 'text/javascript; charset=utf-8'), '/contracts.js': ('contracts.js', 'text/javascript; charset=utf-8'), '/contracts.css': ('contracts.css', 'text/css; charset=utf-8'), '/dkc.png': ('dkc.png', 'image/png')}
            if path not in names:
                return self.error_json(404, 'Not found')
            name, mime = names[path]
            body = (WEB/name).read_bytes()
        self.send_response(200); self.headers_common()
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
            limit = 7200000 if self.path.endswith('/extract') else 140000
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
            if not 0 < length <= 40000:
                return self.error_json(413, 'Invalid request size')
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict) or body.get('action') != 'sendMessage':
                raise ValueError()
            q, sid = body.get('chatInput'), body.get('sessionId')
            if not isinstance(q, str) or not q.strip() or len(q) > 8000:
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
