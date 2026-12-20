#!/usr/bin/env bash
# 通过 SSH 隧道访问生产 PostgreSQL（服务器 5432 端口不对公网开放）
#
# 用法：
#   bash bin/db-tunnel.sh       前台运行，保持窗口打开，Ctrl+C 断开
#   bash bin/db-tunnel.sh -d    后台运行
#   bash bin/db-tunnel.sh stop  关闭后台隧道
#
# 本地 .env 中改为：
#   DATABASE_URL=postgresql://postgres:<密码>@127.0.0.1:15432/postgres
#
# 可选环境变量：GTB_SSH_HOST / GTB_SSH_USER / GTB_SSH_KEY / GTB_DB_LOCAL_PORT
set -euo pipefail

HOST="${GTB_SSH_HOST:-124.222.201.143}"
SSH_USER="${GTB_SSH_USER:-ubuntu}"
KEY="${GTB_SSH_KEY:-$HOME/.ssh/id_ed25519}"
LPORT="${GTB_DB_LOCAL_PORT:-15432}"
FWD="127.0.0.1:${LPORT}:127.0.0.1:5432"

if [[ "${1:-}" == "stop" ]]; then
  pkill -f "ssh .*-L ${FWD}" && echo "隧道已关闭" || echo "没有运行中的隧道"
  exit 0
fi

if lsof -nP -iTCP:"${LPORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "本地端口 ${LPORT} 已在监听（隧道可能已在运行），无需重复启动"
  exit 0
fi

OPTS=(-N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -i "${KEY}" -L "${FWD}")

if [[ "${1:-}" == "-d" ]]; then
  ssh -f "${OPTS[@]}" "${SSH_USER}@${HOST}"
  echo "隧道已在后台建立：127.0.0.1:${LPORT} → ${HOST}:5432（关闭：bash bin/db-tunnel.sh stop）"
else
  echo "建立隧道：127.0.0.1:${LPORT} → ${HOST}:5432（Ctrl+C 断开）"
  exec ssh "${OPTS[@]}" "${SSH_USER}@${HOST}"
fi
