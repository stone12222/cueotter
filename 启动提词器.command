#!/bin/zsh
cd -- "${0:A:h}"
if [[ -x .venv/bin/python ]]; then
  .venv/bin/python server.py
else
  python3 server.py
fi
if [ $? -ne 0 ]; then
  echo "启动失败。请检查是否安装 Python 3，或查看上方提示。"
  read -r "reply?按回车关闭此窗口…"
fi
