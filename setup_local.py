#!/usr/bin/env python3
"""Download a multilingual model once; runtime never downloads anything."""
from pathlib import Path
from faster_whisper.utils import download_model

root = Path(__file__).resolve().parent
path = root / "models" / "whisper-base"
print("正在下载本机语音识别模型（共约 225 MB），首次运行需要联网…", flush=True)
download_model("base", output_dir=str(path), cache_dir=str(root / "models" / ".cache"))
download_model("tiny.en", output_dir=str(root / "models" / "whisper-tiny.en"), cache_dir=str(root / "models" / ".cache"))
print("本机模型已准备好。以后使用无需联网。", flush=True)
