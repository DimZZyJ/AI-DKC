"""Ручные проверки сервера: python -m unittest test_server -v из AssistantWebUI/.

Тесты поднимают фейковый NDJSON-апстрим и временный каталог dist, подменяя
модульные константы server.UPSTREAM / server.DIST (обработчик читает их в момент запроса).
"""
import http.client
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import contract_review
import server


class FakeUpstream(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def do_POST(self):
        n = int(self.headers.get('Content-Length', '0') or 0)
        self.rfile.read(n)
        body = (
            '{"type":"item","content":"при"}\n{"type":"item","content":"вет"}\n'
            '{"sources":[{"name":"DKC-1a2b3c4d5e6f__akt.pdf","metadata":{"page":2}}]}\n{"type":"end"}\n'
        ).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def start_server(handler):
    srv = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


class ServerTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.upstream = start_server(FakeUpstream)
        cls.original_upstream = server.UPSTREAM
        server.UPSTREAM = 'http://127.0.0.1:%d/webhook/test' % cls.upstream.server_address[1]

        cls.dist_dir = tempfile.TemporaryDirectory()
        root = Path(cls.dist_dir.name)
        (root / 'assets').mkdir()
        (root / 'index.html').write_text('<!doctype html><div id="root"></div>', encoding='utf-8')
        (root / 'assets' / 'app-hash.js').write_text('console.log(1)', encoding='utf-8')
        cls.original_dist = server.DIST
        server.DIST = root

        cls.srv = start_server(server.Handler)
        cls.base = '127.0.0.1'
        cls.port = cls.srv.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        cls.upstream.shutdown()
        cls.upstream.server_close()
        server.UPSTREAM = cls.original_upstream
        server.DIST = cls.original_dist
        cls.dist_dir.cleanup()

    def req(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection(self.base, self.port, timeout=10)
        conn.request(method, path, body=body, headers=headers or {})
        response = conn.getresponse()
        data = response.read()
        result = (response.status, dict(response.getheaders()), data)
        conn.close()
        return result

    def chat_json(self, question='привет', session='ui-test-000123', action='sendMessage'):
        return json.dumps({'action': action, 'sessionId': session, 'chatInput': question}).encode()

    # --- статика ui/dist ---

    def test_health(self):
        status, headers, body = self.req('GET', '/health')
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {'status': 'ok'})
        self.assertEqual(headers.get('Cache-Control'), 'no-store')

    def test_index_strict_csp(self):
        status, headers, body = self.req('GET', '/')
        self.assertEqual(status, 200)
        self.assertIn('text/html', headers['Content-Type'])
        self.assertNotIn('unsafe-inline', headers['Content-Security-Policy'])
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertIn('id="root"', body.decode())

    def test_asset_immutable_and_etag(self):
        status, headers, _ = self.req('GET', '/assets/app-hash.js')
        self.assertEqual(status, 200)
        self.assertIn('immutable', headers['Cache-Control'])
        etag = headers['ETag']
        self.assertTrue(etag.startswith('W/"'))
        status304, _, body304 = self.req('GET', '/assets/app-hash.js', headers={'If-None-Match': etag})
        self.assertEqual(status304, 304)
        self.assertEqual(body304, b'')

    def test_traversal_and_missing(self):
        self.assertEqual(self.req('GET', '/../server.py')[0], 404)
        self.assertEqual(self.req('GET', '/assets/../../server.py')[0], 404)
        self.assertEqual(self.req('GET', '/missing.txt')[0], 404)

    def test_missing_dist_guides_build(self):
        saved = server.DIST
        server.DIST = Path(saved) / '__absent__'
        self.addCleanup(setattr, server, 'DIST', saved)
        status, _, body = self.req('GET', '/')
        self.assertEqual(status, 503)
        self.assertIn('npm run build', json.loads(body)['error'])

    # --- конфиг ---

    def test_config_shape(self):
        status, _, body = self.req('GET', '/api/config')
        self.assertEqual(status, 200)
        config = json.loads(body)
        for key in ('chat', 'contracts', 'samples', 'projects'):
            self.assertIn(key, config)
        self.assertEqual(config['chat']['maxInputChars'], server.CHAT_MAX_CHARS)
        self.assertEqual(config['contracts']['slots'], server.CONTRACT_SLOTS_COUNT)
        self.assertTrue(all(p.get('label') for p in config['projects']))

    def test_ui_config_reads_module_limits(self):
        saved = (server.CHAT_MAX_CHARS, server.CONTRACT_SLOTS_COUNT)
        server.CHAT_MAX_CHARS, server.CONTRACT_SLOTS_COUNT = 123, 7
        self.addCleanup(setattr, server, 'CHAT_MAX_CHARS', saved[0])
        self.addCleanup(setattr, server, 'CONTRACT_SLOTS_COUNT', saved[1])
        config = server.ui_config()
        self.assertEqual(config['chat']['maxInputChars'], 123)
        self.assertEqual(config['contracts']['slots'], 7)

    def test_env_int(self):
        import os
        os.environ['TEST_ENV_INT'] = '42'
        self.addCleanup(os.environ.pop, 'TEST_ENV_INT', None)
        self.assertEqual(contract_review.env_int('TEST_ENV_INT', 5), 42)
        os.environ['TEST_ENV_INT'] = 'не число'
        self.assertEqual(contract_review.env_int('TEST_ENV_INT', 5), 5)
        self.assertEqual(contract_review.env_int('TEST_ENV_INT_MISSING', 5), 5)

    # --- прокси чата ---

    def test_chat_streams_ndjson(self):
        status, headers, body = self.req(
            'POST', '/api/chat', body=self.chat_json(),
            headers={'Content-Type': 'application/json', 'Origin': 'http://%s:%d' % (self.base, self.port)},
        )
        self.assertEqual(status, 200)
        self.assertIn('x-ndjson', headers['Content-Type'])
        self.assertEqual(headers.get('Transfer-Encoding'), 'chunked')
        lines = [json.loads(line) for line in body.decode().splitlines() if line.strip()]
        self.assertEqual([l.get('type') for l in lines][-1], 'end')
        text = ''.join(l['content'] for l in lines if l.get('type') == 'item')
        self.assertEqual(text, 'привет')

    def test_chat_rejects_bad_requests(self):
        json_type = {'Content-Type': 'application/json'}
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(question='  '), headers=json_type)[0], 400)
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(session='short'), headers=json_type)[0], 400)
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(action='other'), headers=json_type)[0], 400)
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(question='x' * (server.CHAT_MAX_CHARS + 1)), headers=json_type)[0], 400)
        self.assertEqual(self.req('POST', '/api/chat', body=b'not json', headers=json_type)[0], 400)
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(), headers={'Content-Type': 'text/plain'})[0], 415)
        self.assertEqual(self.req('POST', '/api/chat', body=self.chat_json(question='x' * 50000), headers=json_type)[0], 413)

    def test_chat_origin_mismatch(self):
        status, _, body = self.req(
            'POST', '/api/chat', body=self.chat_json(),
            headers={'Content-Type': 'application/json', 'Origin': 'http://evil.example'},
        )
        self.assertEqual(status, 403)
        self.assertEqual(json.loads(body)['error'], 'Origin not allowed')

    def test_unknown_post_path(self):
        self.assertEqual(self.req('POST', '/api/other', body=b'{}', headers={'Content-Type': 'application/json'})[0], 404)

    # --- договоры ---

    def test_contract_review_bad_document(self):
        status, _, body = self.req(
            'POST', '/api/contracts/review', body=json.dumps({'document': {}}).encode(),
            headers={'Content-Type': 'application/json'},
        )
        self.assertEqual(status, 422)
        self.assertIn('имя документа', json.loads(body)['error'])

    def test_contract_origin_and_content_type(self):
        self.assertEqual(self.req('POST', '/api/contracts/review', body=b'{}',
                                  headers={'Content-Type': 'application/json', 'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.req('POST', '/api/contracts/extract', body=b'{}',
                                  headers={'Content-Type': 'text/plain'})[0], 415)

    def test_contract_busy_returns_429(self):
        self.assertTrue(server.CONTRACT_SLOTS.acquire(blocking=False))
        self.addCleanup(server.CONTRACT_SLOTS.release)
        status, _, body = self.req(
            'POST', '/api/contracts/review', body=json.dumps({'document': {}}).encode(),
            headers={'Content-Type': 'application/json'},
        )
        self.assertEqual(status, 429)
        self.assertIn('Проверка уже выполняется', json.loads(body)['error'])


if __name__ == '__main__':
    unittest.main()
