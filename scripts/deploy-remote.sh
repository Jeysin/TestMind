#!/usr/bin/env bash
# Deploy the latest committed code (HEAD) to the intranet machine.
# Usage: TESTMIND_DEPLOY_HOST=user@host bash scripts/deploy-remote.sh
# Required env: TESTMIND_DEPLOY_HOST (e.g. user@your-deploy-host); optional TESTMIND_DEPLOY_DIR (default /opt/testmind)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

HOST="${TESTMIND_DEPLOY_HOST:?please set TESTMIND_DEPLOY_HOST (e.g. user@host)}"
REMOTE_DIR="${TESTMIND_DEPLOY_DIR:-/opt/testmind}"

if [ -n "$(git status --porcelain)" ]; then
  echo "[deploy] warning: working tree has uncommitted changes; only committed HEAD will be deployed"
fi

echo "[deploy] building web..."
pnpm --filter @testmind/web build >/dev/null

STAGE="$(mktemp -d)"
git archive HEAD | tar -x -C "$STAGE"
mkdir -p "$STAGE/apps/web/dist"
cp -r apps/web/dist/. "$STAGE/apps/web/dist/"

echo "[deploy] uploading to ${HOST}:${REMOTE_DIR}/app ..."
tar -czf - -C "$STAGE" . | ssh -o BatchMode=yes "$HOST" 'cat > /tmp/testmind-deploy.tar.gz'

echo "[deploy] installing, building and restarting service..."
ssh -o BatchMode=yes "$HOST" "set -e
  mkdir -p '${REMOTE_DIR}/app'
  # 清理旧版本源码与产物，避免已删除的文件残留在远端导致构建失败
  find '${REMOTE_DIR}/app/apps' '${REMOTE_DIR}/app/packages' -maxdepth 3 -type d \( -name src -o -name dist \) -exec rm -rf {} + 2>/dev/null || true
  tar -xzf /tmp/testmind-deploy.tar.gz -C '${REMOTE_DIR}/app'
  # tar 解包会带上本地目录权限（如 700），需确保 nginx 可遍历并读取静态资源
  chmod 755 '${REMOTE_DIR}/app'
  chmod -R a+rX '${REMOTE_DIR}/app/apps/web/dist'
  cd '${REMOTE_DIR}/app'
  pnpm install --frozen-lockfile --store-dir '${REMOTE_DIR}/.pnpm-store' --cache-dir '${REMOTE_DIR}/.pnpm-cache' >/tmp/testmind-install.log 2>&1 || pnpm install --no-frozen-lockfile --store-dir '${REMOTE_DIR}/.pnpm-store' --cache-dir '${REMOTE_DIR}/.pnpm-cache' >/tmp/testmind-install.log 2>&1
  # 低内存自托管主机并行 tsc 容易被 OOM 杀掉，这里串行构建
  NODE_OPTIONS='--max-old-space-size=1024' pnpm --workspace-concurrency=1 --filter @testmind/server... build >/tmp/testmind-build.log 2>&1
  if [ -f '${REMOTE_DIR}/.env' ]; then
    /opt/node/bin/node --env-file='${REMOTE_DIR}/.env' apps/server/dist/db/migrate-cli.js >/tmp/testmind-migrate.log 2>&1 || { echo '[deploy] migration failed' >&2; cat /tmp/testmind-migrate.log >&2; exit 1; }
  fi
  systemctl restart testmind
  for i in \$(seq 1 30); do
    if systemctl is-active --quiet testmind && curl -fsS -m 5 http://127.0.0.1:3100/api/readyz >/tmp/testmind-readyz.json 2>/dev/null; then
      cat /tmp/testmind-readyz.json
      echo
      exit 0
    fi
    sleep 2
  done
  echo "[deploy] health check failed" >&2
  systemctl status testmind --no-pager -l >&2 || true
  journalctl -u testmind -n 80 --no-pager >&2 || true
  exit 1
"

echo "[deploy] done"
