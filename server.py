#!/usr/bin/env python3
"""Zero-dependency, loopback-only server for the teleprompter."""
import argparse
import functools
import http.server
import importlib.util
import json
import os
import pathlib
import sys
import threading
import urllib.parse
import urllib.request
import webbrowser
import wave

ROOT = pathlib.Path(__file__).resolve().parent
PUBLIC_PATHS = {"/", "/index.html", "/favicon.svg"}
BACKEND = None


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self.json_response({"app": "suisheng", "status": "ok",
                "localASR": BACKEND.state if BACKEND else "unavailable",
                "localError": BACKEND.error if BACKEND else ""})
            return
        # Do not expose source tooling, home files or directory listings.
        if path not in PUBLIC_PATHS and path not in {
            "/src/natural.js", "/src/spoken.js", "/src/app.js", "/src/core.js", "/src/speech.js", "/src/local-speech.js", "/src/style.css"
        }:
            self.send_error(404)
            return
        super().do_GET()

    def json_response(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != "/api/transcribe":
            self.send_error(404)
            return
        port = self.server.server_port
        hosts = {"127.0.0.1:{}".format(port), "localhost:{}".format(port)}
        if self.headers.get("Host") not in hosts or self.headers.get("Origin", "") not in {
            "", "http://127.0.0.1:{}".format(port), "http://localhost:{}".format(port)
        }:
            self.json_response({"error": "只接受来自本机提词器的音频。"}, 403)
            return
        if BACKEND is None or BACKEND.state != "ready":
            self.json_response({"error": "本机模型尚未就绪，请稍后重试或选择浏览器识别。"}, 503)
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 44 < size <= 500_000:
                raise ValueError("音频请求过大或为空。")
            if self.headers.get("Content-Type", "").split(";")[0] != "audio/wav":
                raise ValueError("需要 WAV 音频。")
            query = urllib.parse.parse_qs(parsed.query)
            mode = query.get("mode", ["fast"])[0]
            hotwords = query.get("hotwords", [""])[0][:700]
            if mode not in {"fast", "accurate"}:
                raise ValueError("不支持的识别模式。")
            language = urllib.parse.parse_qs(parsed.query).get("language", ["en"])[0]
            variant = urllib.parse.parse_qs(parsed.query).get("variant", ["s"])[0]
            if language not in {"en", "zh"}:
                raise ValueError("不支持的识别语言。")
            if variant not in {"s", "t"}:
                raise ValueError("不支持的文字格式。")
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError("音频请求不完整。")
            self.json_response(BACKEND.transcribe(body, language, variant, mode, hotwords))
        except BlockingIOError as error:
            self.json_response({"error": str(error)}, 429)
        except (ValueError, EOFError, OSError, wave.Error) as error:
            self.json_response({"error": str(error)}, 400)
        except Exception:
            self.json_response({"error": "本机识别失败，请暂停后重新开始。"}, 500)

    def do_HEAD(self):
        self.send_error(405)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        super().end_headers()


def main():
    global BACKEND
    venv = ROOT / ".venv"
    venv_python = venv / "bin" / "python"
    if venv_python.exists() and pathlib.Path(sys.prefix).resolve() != venv.resolve():
        os.execv(str(venv_python), [str(venv_python), str(ROOT / "server.py")] + sys.argv[1:])
    parser = argparse.ArgumentParser(description="随声 CUE — 智能提词器")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-open", action="store_true", help="不自动打开浏览器")
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=str(ROOT))
    try:
        server = http.server.ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    except OSError as error:
        url = "http://127.0.0.1:{}/".format(args.port)
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(url + "health", timeout=1) as response:
                existing = json.loads(response.read(4096))
            if existing.get("app") == "suisheng":
                print("随声已在运行：{}".format(url), flush=True)
                if not args.no_open:
                    webbrowser.open(url)
                return 0
        except Exception:
            pass
        print("无法启动：{}。可尝试 python3 server.py --port 8766".format(error), file=sys.stderr)
        return 1
    model_path = ROOT / "models" / "whisper-base"
    if (model_path / "model.bin").exists() and importlib.util.find_spec("faster_whisper"):
        from local_asr import LocalTranscriber
        BACKEND = LocalTranscriber(model_path)
        threading.Thread(target=BACKEND.load, daemon=True).start()
    url = "http://127.0.0.1:{}/".format(server.server_port)
    print("\n  随声 CUE 已启动\n  {}\n\n  请使用 Chrome 或 Safari，并允许麦克风。\n  保持此窗口打开；按 Ctrl+C 停止服务。\n".format(url), flush=True)
    if not args.no_open:
        threading.Timer(0.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n随声已停止。")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
