"""Run against the running loopback server: python3 -m unittest discover -s tests -p '*_test.py'."""
import io
import json
import os
import unittest
import urllib.error
import urllib.request
import wave

BASE = os.environ.get("TEST_BASE_URL", "http://127.0.0.1:8765/").rstrip("/")


class ServerTests(unittest.TestCase):
    def request(self, path, body=None, headers=None):
        request = urllib.request.Request(BASE + path, data=body, headers=headers or {})
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(request, timeout=20) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_health_and_private_files(self):
        status, data = self.request("/health")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["localASR"], "ready")
        for path in ["/server.py", "/models/whisper-base/model.bin", "/.venv/pyvenv.cfg"]:
            self.assertEqual(self.request(path)[0], 404)

    def test_cross_origin_audio_rejected(self):
        status, _ = self.request("/api/transcribe", b"invalid", {"Origin": "https://example.com", "Content-Type": "audio/wav"})
        self.assertEqual(status, 403)

    def test_invalid_audio_rejected(self):
        self.assertEqual(self.request("/api/transcribe", b"x" * 100, {"Content-Type": "audio/wav"})[0], 400)
        self.assertEqual(self.request("/api/transcribe", b"x" * 500001, {"Content-Type": "audio/wav"})[0], 400)

    def test_silence_never_becomes_script(self):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as wav:
            wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(16000)
            wav.writeframes(b"\0" * 32000)
        status, data = self.request("/api/transcribe?language=en", buffer.getvalue(), {"Content-Type": "audio/wav"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(data)["text"], "")


if __name__ == "__main__":
    unittest.main()
