#!/usr/bin/env python3
"""Local dev server for the NSE Technical Analyst app.

Serves app/ as static files and proxies /api/mcp to the NSE Bhavcopy MCP
so the browser only talks to its own origin (the MCP's CORS headers are invalid).
Usage: python3 scripts/dev_server.py [port]
"""
import sys
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "app"
UPSTREAM = "https://mcp.nseindia.in/bhavcopy/cm/mcp"


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(APP_DIR), **kwargs)

    def do_POST(self):
        if self.path.split("?")[0] != "/api/mcp":
            self.send_error(404, "Not found")
            return
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        req = urllib.request.Request(UPSTREAM, data=body, method="POST", headers={
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": self.headers.get("MCP-Protocol-Version", "2025-06-18"),
            "Origin": "https://mcp.nseindia.in",
            "User-Agent": "nse-technical-analyst-app/1.0",
        })
        try:
            with urllib.request.urlopen(req, timeout=90) as res:
                data = res.read()
                status = res.status
                ctype = res.headers.get("Content-Type", "application/json")
        except urllib.error.HTTPError as e:
            data = e.read()
            status = e.code
            ctype = e.headers.get("Content-Type", "application/json")
        except Exception as e:  # network failure
            data = ('{"error":"NSE MCP upstream unreachable: %s"}' % str(e).replace('"', "'")).encode()
            status = 502
            ctype = "application/json"
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 3000
    server = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Serving {APP_DIR} on http://0.0.0.0:{port} (proxy /api/mcp -> {UPSTREAM})", flush=True)
    server.serve_forever()
