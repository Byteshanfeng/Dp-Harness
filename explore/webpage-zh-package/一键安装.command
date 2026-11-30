#!/bin/bash
# 把技能安装到当前用户的 WorkBuddy 技能目录。已存在时不覆盖。
cd "$(dirname "$0")" || exit 1
SRC="$PWD/webpage-zh-package"
DST="$HOME/.workbuddy/skills/webpage-zh-package"

echo "网页图文中文打包 · 安装"
echo "--------------------------------"

if [ ! -f "$SRC/SKILL.md" ]; then
  echo "错误：找不到 $SRC/SKILL.md"
  echo "请确认本脚本与 webpage-zh-package 文件夹在同一目录。"
  exit 1
fi

mkdir -p "$HOME/.workbuddy/skills"

if [ -L "$DST" ]; then
  echo "已存在链接（无需安装）：$DST"
  echo "指向：$(readlink "$DST")"
elif [ -e "$DST" ]; then
  echo "已存在同名技能，未覆盖：$DST"
  echo "如需替换，请先手动把该文件夹改名或移走，再运行本脚本。"
else
  cp -R "$SRC" "$DST" && echo "已安装：$DST"
fi

echo "--------------------------------"
echo "双击「启动控制台.command」即可批量导入链接、选保存位置、看进度。"
echo "（本窗口可以关闭）"
