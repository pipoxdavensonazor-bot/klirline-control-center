#!/usr/bin/env python3
"""Faux centre.klirline.com + faux API Cloudflare (tests locaux de verif-post-deploy.sh, 127.0.0.1 seulement).
Comportement lu dans un fichier JSON (argv[2]) à chaque requête : audit (403|404|500), version, pct, health, poll, open."""
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer

STATE = sys.argv[2]

class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body=None, headers=None):
        self.send_response(code)
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        data = json.dumps(body or {}, separators=(",", ":")).encode()
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        s = json.load(open(STATE))
        p = self.path
        if p.startswith("/client/v4/accounts/"):
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send(401)
            return self.send(200, {"result": {"deployments": [{"id": "dep-test", "created_on": "2026-11-28T00:00:00Z", "versions": [{"version_id": s["version"], "percentage": s.get("pct", 100)}]}]}})
        authed = bool(self.headers.get("CF-Access-Client-Id")) and bool(self.headers.get("CF-Access-Client-Secret"))
        if not authed:
            if s.get("open"):
                return self.send(200, {"ok": True})
            return self.send(302, headers={"Location": "https://equipe.cloudflareaccess.com/cdn-cgi/access/login"})
        if p == "/api/health":
            return self.send(s.get("health", 200), {"ok": True})
        if p.startswith("/api/hq/commands") or p in ("/api/hq/roster", "/api/hq/missions"):
            return self.send(s.get("poll", 200), {"commands": [], "missions": []})
        if p == "/api/hq/audit":
            return self.send(s["audit"], {"error": "x"})
        return self.send(404, {"error": "Introuvable"})

HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
