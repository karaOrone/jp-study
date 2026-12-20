#!/bin/zsh
# 启动本地服务，供同一 Wi-Fi 下的 iPhone Safari 访问并“添加到主屏幕”
cd "$(dirname "$0")"
PORT="${1:-8080}"
IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "localhost")
echo "=========================================="
echo " 标日随身学 · 本地预览已启动"
echo " 电脑访问：http://localhost:${PORT}"
echo " 手机访问：http://${IP}:${PORT}"
echo " (请确保 iPhone 与 Mac 连在同一个 Wi-Fi)"
echo " iPhone 打开后：点底部分享 -> 添加到主屏幕"
echo " 按 Ctrl+C 停止服务"
echo "=========================================="
python3 -m http.server "${PORT}" --bind 0.0.0.0
