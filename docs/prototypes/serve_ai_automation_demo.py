"""Serve only demo documents and tracked frontend assets; no board API or personal JSON.

Run from the repository root: python3 docs/prototypes/serve_ai_automation_demo.py
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse

ROOT = Path(__file__).resolve().parents[2]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def allowed_path(self, path):
        target = (ROOT / path.lstrip("/")).resolve()
        return target.is_file() and ((target.is_relative_to(ROOT / "static") and target.suffix in {".mjs", ".css", ".html", ".png", ".svg"})
                   or (target.parent == ROOT / "docs/prototypes" and target.name in {
                       "ai-automation-demo.html", "ai-automation-demo.mjs", "ai-automation-overview.html"}))

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            self.send_response(302)
            self.send_header("Location", "/docs/prototypes/ai-automation-demo.html")
            self.end_headers()
            return
        if not self.allowed_path(path):
            self.send_error(404, "Only demo documents and frontend assets are served")
            return
        super().do_GET()

    def do_HEAD(self):
        if not self.allowed_path(self.path.split("?", 1)[0]):
            self.send_error(404, "Only demo documents and frontend assets are served")
            return
        super().do_HEAD()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=12357)
    args = parser.parse_args()
    print(f"AI automation demo: http://127.0.0.1:{args.port}/", flush=True)
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
