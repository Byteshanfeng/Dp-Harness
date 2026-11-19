#!/bin/bash
# 启动本地控制台：导入链接、选保存位置、跟踪进度。保持本窗口开启。
cd "$(dirname "$0")" || exit 1

SKILL="$HOME/.workbuddy/skills/webpage-zh-package"
if [ ! -f "$SKILL/scripts/console_server.py" ]; then
  SKILL="$PWD/webpage-zh-package"
fi

if [ ! -f "$SKILL/scripts/console_server.py" ]; then
  echo "找不到技能脚本 console_server.py。"
  echo "请先双击「一键安装.command」把技能装到 ~/.workbuddy/skills/。"
  echo "按回车键关闭。"
  read -r _
  exit 1
fi

echo "正在启动控制台…（关闭本窗口即停止服务）"
python3 "$SKILL/scripts/console_server.py" --port 8765 --open
