"""Render gateway for ebot. The Ollama model stays on the user's PC."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue, Empty
from threading import Event, Lock
from urllib.parse import urlsplit
import base64
import json
import os
import secrets
import time
import uuid

ROOT = Path(__file__).parent / 'public'
ACCESS_KEY = os.environ['EBOT_ACCESS_KEY']
BRIDGE_KEY = os.environ['EBOT_BRIDGE_KEY']
JOBS = Queue()
PENDING = {}
LOCK = Lock()
LAST_SEEN = [0.0]
FILES = {'/': ('index.html', 'text/html'), '/style.css': ('style.css', 'text/css'),
         '/app.js': ('app.js', 'text/javascript')}


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, payload, content_type='application/json'):
        if isinstance(payload, dict): payload = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def authorized(self, bridge=False):
        expected = BRIDGE_KEY if bridge else ACCESS_KEY
        supplied = self.headers.get('X-Bridge-Key' if bridge else 'X-Access-Key', '')
        if secrets.compare_digest(supplied, expected): return True
        self.reply(401, {'error': 'Access key required.'})
        return False

    def read_body(self):
        size = int(self.headers.get('Content-Length', '0'))
        if size < 0 or size > 6_000_000: raise ValueError('Request too large')
        return self.rfile.read(size)

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/health': return self.reply(200, {'status': 'ok'})
        if path == '/bridge/next':
            if not self.authorized(True): return
            LAST_SEEN[0] = time.monotonic()
            try: job = JOBS.get(timeout=20)
            except Empty: return self.reply(200, {'job': None})
            return self.reply(200, {'job': job})
        if path == '/api/models': return self.forward('GET', path, b'')
        if path not in FILES: return self.reply(404, {'error': 'Not found.'})
        name, kind = FILES[path]
        return self.reply(200, (ROOT / name).read_bytes(), kind)

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == '/bridge/result':
            if not self.authorized(True): return
            try: result = json.loads(self.read_body())
            except (ValueError, UnicodeDecodeError): return self.reply(400, {'error': 'Invalid result.'})
            with LOCK: pending = PENDING.get(result.get('id'))
            if pending:
                pending['result'] = result
                pending['event'].set()
            return self.reply(200, {'ok': True})
        if path not in ('/api/chat', '/api/tool', '/api/stream'):
            return self.reply(404, {'error': 'Not found.'})
        origin = self.headers.get('Origin', '')
        if origin and urlsplit(origin).netloc != self.headers.get('Host'):
            return self.reply(403, {'error': 'Request origin blocked.'})
        try: body = self.read_body()
        except ValueError: return self.reply(413, {'error': 'Request too large.'})
        return self.forward('POST', path, body)

    def forward(self, method, path, body):
        if not self.authorized(): return
        if time.monotonic() - LAST_SEEN[0] > 40:
            return self.reply(503, {'error': 'PC bridge is offline. Start ebot on your PC.'})
        job_id = uuid.uuid4().hex
        pending = {'event': Event(), 'result': None}
        with LOCK: PENDING[job_id] = pending
        JOBS.put({'id': job_id, 'method': method, 'path': path,
                  'body': base64.b64encode(body).decode()})
        ready = pending['event'].wait(310)
        with LOCK: PENDING.pop(job_id, None)
        if not ready: return self.reply(503, {'error': 'PC bridge is offline or timed out.'})
        result = pending['result']
        try: payload = base64.b64decode(result['body'], validate=True)
        except (KeyError, ValueError): return self.reply(502, {'error': 'Invalid bridge response.'})
        return self.reply(result.get('status', 502), payload,
                          result.get('content_type', 'application/json'))


if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', int(os.environ.get('PORT', 10000))), Handler).serve_forever()

