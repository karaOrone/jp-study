#!/bin/zsh
# 一键提交并推送到 GitHub Pages
set -e
cd "$(dirname "$0")"
MSG="${1:-Update lessons and audio}"
git add .
git commit -m "$MSG" || echo "No new changes to commit."
git push -u origin main
echo "✅ 已推送！等约 1 分钟刷新手机即可看到更新：https://karaorone.github.io/jp-study/"
