#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Local-only console server for webpage-zh-package.

Run:  python3 console_server.py [--port 8765] [--open]
Then visit http://127.0.0.1:8765
It binds to 127.0.0.1 only and never exposes files outside the console page.
"""

import argparse
import json
import os
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import task_manager as tm  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "..", "assets", "console.html")
HOME = os.path.expanduser("~")


def read_body(handler):
    n = int(handler.headers.get("Content-Length") or 0)
    if not n:
        return {}
    try:
        return json.loads(handler.rfile.read(n).decode("utf-8"))
    except Exception:
        return {}


def safe_path(p):
    p = os.path.abspath(os.path.expanduser(p or ""))
    return p if p.startswith(HOME + os.sep) or p == HOME else ""


class Handler(BaseHTTPRequestHandler):
    server_version = "WZPConsole/1.0"

    def log_message(self, fmt, *args):
        print("[%s] %s" % (time.strftime("%H:%M:%S"), fmt % args), flush=True)

    def send_json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_page(self):
        try:
            data = open(PAGE, "rb").read()
        except Exception as e:
            self.send_json({"error": "console.html missing: %s" % e}, 500)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html", "/console.html"):
            self.send_page()
        elif path == "/api/tasks":
            self.send_json(tm.load())
        elif path == "/api/instruction":
            self.send_json({"instruction": tm.instruction()})
        elif path == "/api/ping":
            self.send_json({"ok": True, "data_file": tm.DATA_FILE})
        else:
            self.send_json({"error": "not found"}, 404)

    def do_POST(self):
        path = self.path.split("?")[0]
        body = read_body(self)

        if path == "/api/tasks":
            urls = body.get("urls") or []
            if isinstance(urls, str):
                urls = urls.splitlines()
            dest = body.get("dest") or "~/Desktop"
            name = body.get("name") or ""
            added = tm.add_many(urls, dest, name)
            self.send_json({"added": added,
                            "instruction": tm.instruction()})

        elif path == "/api/check-dir":
            p = safe_path(body.get("path"))
            self.send_json({"path": p, "exists": bool(p) and os.path.isdir(p),
                            "writable": bool(p) and os.path.isdir(p) and os.access(p, os.W_OK)})

        elif path == "/api/clear-done":
            self.send_json(tm.clear_done())

        elif path == "/api/cancel":
            tid = body.get("id") or ""
            d = tm.load()
            before = len(d["tasks"])
            d["tasks"] = [t for t in d["tasks"]
                          if not (t["id"] == tid and t["status"] == "queued")]
            tm.save(d)
            self.send_json({"removed": before - len(d["tasks"])})

        elif path == "/api/open":
            p = safe_path(body.get("path"))
            if not p or not os.path.exists(p):
                self.send_json({"error": "路径不存在或不在用户目录内"}, 400)
                return
            args = ["open", "-R", p] if body.get("reveal") else ["open", p]
            try:
                subprocess.run(args, check=False, timeout=10)
                self.send_json({"ok": True, "path": p})
            except Exception as e:
                self.send_json({"error": str(e)}, 500)

        elif path == "/api/copy":
            text = body.get("text") or ""
            try:
                p = subprocess.Popen(["pbcopy"], stdin=subprocess.PIPE)
                p.communicate(text.encode("utf-8"), timeout=5)
                self.send_json({"ok": p.returncode == 0})
            except Exception as e:
                self.send_json({"ok": False, "error": str(e)})

        else:
            self.send_json({"error": "not found"}, 404)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--open", action="store_true", help="open the browser after start")
    ap.add_argument("--no-browser-check", action="store_true")
    a = ap.parse_args()

    os.makedirs(tm.DATA_DIR, exist_ok=True)
    url = "http://127.0.0.1:%d" % a.port
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    except OSError as e:
        print("端口 %d 已被占用（%s）。可能控制台已经在运行，直接打开 %s 即可。"
              % (a.port, e, url), flush=True)
        if a.open:
            webbrowser.open(url)
        return

    print("=" * 56, flush=True)
    print("  网页图文中文打包 · 控制台", flush=True)
    print("  地址：%s" % url, flush=True)
    print("  任务数据：%s" % tm.DATA_FILE, flush=True)
    print("  保持本窗口开启；关闭窗口即停止服务。", flush=True)
    print("=" * 56, flush=True)
    if a.open:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n控制台已停止。", flush=True)
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
