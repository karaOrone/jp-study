#!/bin/zsh
# 启动高速 HTTP/1.1 本地服务（支持 Keep-Alive 与 Range），供同一 Wi-Fi 下的 iPhone Safari 秒速预览
cd "$(dirname "$0")"
PORT="${1:-8080}"
IP=$(ifconfig en0 2>/dev/null | awk '/inet /{print $2; exit}')
[ -z "$IP" ] && IP="localhost"
echo "=========================================="
echo " 标日随身学 · 本地高速预览已启动"
echo " 电脑访问：http://localhost:${PORT}"
echo " 手机访问：http://${IP}:${PORT}"
echo " (请确保 iPhone 与 Mac 连在同一个 Wi-Fi)"
echo " iPhone 打开后：点底部分享 -> 添加到主屏幕"
echo " 按 Ctrl+C 停止服务"
echo "=========================================="
node ./scripts/serve.mjs "${PORT}"
