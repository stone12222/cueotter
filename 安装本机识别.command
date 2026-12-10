#!/bin/zsh
cd -- "${0:A:h}"
set -e
if [[ -x /opt/homebrew/bin/python3.12 ]]; then
  /opt/homebrew/bin/python3.12 -m venv .venv
else
  python3 -m venv .venv
fi
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python setup_local.py
echo '安装完成。请关闭旧服务，再双击「启动提词器.command」。'
read -r "reply?按回车关闭此窗口…"
