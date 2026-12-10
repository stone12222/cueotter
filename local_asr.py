"""In-memory WAV transcription. Audio is never written to disk or sent off-device."""
import io
import threading
import time
import wave


class LocalTranscriber:
    def __init__(self, model_path):
        self.path = model_path
        self.state = "loading"
        self.error = ""
        self.model = None
        self.lock = threading.Lock()

    def load(self):
        try:
            import onnxruntime
            onnxruntime.disable_telemetry_events()
            from opencc import OpenCC
            self.converters = {"s": OpenCC("t2s"), "t": OpenCC("s2t")}
            from faster_whisper import WhisperModel
            self.model = WhisperModel(str(self.path), device="cpu", compute_type="int8",
                                      cpu_threads=4, num_workers=1, local_files_only=True)
            fast_path = self.path.parent / "whisper-tiny.en"
            self.fast_model = self.model
            if (fast_path / "model.bin").exists():
                self.fast_model = WhisperModel(str(fast_path), device="cpu", compute_type="int8",
                    cpu_threads=4, num_workers=1, local_files_only=True)
            self.state = "ready"
            print("  本机 Whisper 识别已就绪（音频不离开本机）。", flush=True)
        except Exception as error:
            self.state = "error"
            self.error = "本机模型无法加载，请运行安装本机识别.command。"
            print("  本机识别加载失败：{}".format(error), flush=True)

    def transcribe(self, body, language, variant="s", mode="fast", hotwords=""):
        import numpy as np
        if self.state != "ready":
            raise RuntimeError("本机模型尚未就绪，请稍后重试。")
        with wave.open(io.BytesIO(body), "rb") as wav:
            if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != 16000:
                raise ValueError("需要 16 kHz、单声道、16-bit PCM WAV。")
            if not 1000 <= wav.getnframes() <= 240_000:
                raise ValueError("音频长度必须在 0.0625 至 15 秒之间。")
            samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
        if not self.lock.acquire(blocking=False):
            raise BlockingIOError("正在识别另一段音频，请稍后重试。")
        try:
            started = time.monotonic()
            # No script prompt: silent audio must never turn into hallucinated script text.
            if float(np.sqrt(np.mean(samples ** 2))) < 0.002:
                return {"text": "", "seconds": 0}
            model = self.fast_model if language == "en" and mode == "fast" else self.model
            segments, _ = model.transcribe(samples, language=language, beam_size=1,
                temperature=0, condition_on_previous_text=False, vad_filter=True, hotwords=hotwords or None,
                vad_parameters={"min_silence_duration_ms": 300},
                no_speech_threshold=0.6, compression_ratio_threshold=2.4, max_new_tokens=96)
            text = " ".join(segment.text.strip() for segment in segments).strip()
            if language == "zh":
                text = self.converters[variant].convert(text)
            return {"text": text, "seconds": round(time.monotonic() - started, 3)}
        finally:
            self.lock.release()
