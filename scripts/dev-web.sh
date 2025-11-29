#!/bin/bash

# 开发服务器启动脚本
# 用法: ./scripts/dev-web.sh [host] [port] [https]
# 默认: host=0.0.0.0, port=8888, https=true
# 示例: ./scripts/dev-web.sh 0.0.0.0 8888 https

HOST=${1:-0.0.0.0}
PORT=${2:-8888}
HTTPS=${3:-true}

echo "🚀 Starting development server..."
echo "Host: $HOST"
echo "Port: $PORT"
echo "HTTPS: $HTTPS"
echo ""

# 设置环境变量
export VITE_HOST=$HOST
export VITE_PORT=$PORT

# 支持额外的 SSL 域名（用于证书）
export VITE_SSL_DOMAINS="103.231.86.148,192.168.100.131"

if [ "$HTTPS" = "https" ] || [ "$HTTPS" = "true" ] || [ "$HTTPS" = "1" ]; then
  export VITE_HTTPS=true
  echo "🔒 HTTPS enabled"
else
  export VITE_HTTPS=false
  echo "⚠️  HTTP mode (no HTTPS)"
fi

# 启动服务器
cd "$(dirname "$0")/.."

# 使用环境变量，确保 Vite 正确读取配置
export VITE_HOST=$HOST
export VITE_PORT=$PORT

# 使用 pnpm 的 -C 选项切换到 stage-web 目录并执行 dev 命令
# 传递 --host 和 --port 参数给 vite
pnpm -C apps/stage-web exec vite --host "$HOST" --port "$PORT"

