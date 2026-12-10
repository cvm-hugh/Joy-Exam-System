#!/bin/zsh
set -u
umask 077
RESOURCES="${0:A:h}"
BUNDLED="$RESOURCES/runtime"
USER_ROOT="${JOY_MERGE_RUNTIME_ROOT:-$HOME/Library/Application Support/佳音考试管理/runtime}"
LOG_DIR="$USER_ROOT/logs"
mkdir -p "$LOG_DIR"
exec >> "$LOG_DIR/unified-server.log" 2>&1
NODE="$BUNDLED/node/bin/node"
SCANNER="$BUNDLED/scanner/joy-scanner"
RESULTS="$BUNDLED/results"
WRANGLER="$RESULTS/node_modules/wrangler/bin/wrangler.js"
export PATH="/usr/bin:/bin:/usr/sbin:/sbin"
unset PYTHONHOME PYTHONPATH NODE_PATH NODE_OPTIONS
export PYTHONDONTWRITEBYTECODE=1
export STREAMLIT_GLOBAL_DEVELOPMENT_MODE=false
export WRANGLER_WRITE_LOGS=false
export WRANGLER_LOG_PATH="$LOG_DIR/wrangler"
export MINIFLARE_REGISTRY_PATH="$USER_ROOT/.registry"
export XDG_CONFIG_HOME="$USER_ROOT/.config"
export XDG_CACHE_HOME="$USER_ROOT/.cache"
export CI=true
SCANNER_PID=""
RESULTS_PID=""
function cleanup() {
  for pid in "$SCANNER_PID" "$RESULTS_PID"; do [[ -n "$pid" ]] && kill -TERM "$pid" 2>/dev/null; done
  for pid in "$SCANNER_PID" "$RESULTS_PID"; do [[ -n "$pid" ]] && wait "$pid" 2>/dev/null; done
}
trap 'cleanup; exit 0' TERM INT
trap cleanup EXIT
for item in "$NODE" "$SCANNER" "$WRANGLER" "$RESULTS/dist/server/wrangler.json"; do
  if [[ ! -f "$item" ]]; then print -r -- "应用内置文件缺失：${item:t}。请重新安装完整App。"; exit 69; fi
done
"$NODE" "$RESOURCES/init-local.mjs" "$USER_ROOT" || exit $?
if [[ ${#${JOY_DESKTOP_BRIDGE_TOKEN:-}} -lt 32 ]]; then print -r -- '桌面会话令牌无效。请重新打开应用。'; exit 69; fi
ENGINE_CONFIG="$("$NODE" "$RESOURCES/prepare-engine.mjs" "$RESULTS" "$USER_ROOT" "$RESOURCES/build-manifest.json")" || exit $?
print -r -- "[$(date '+%Y-%m-%d %H:%M:%S')] 启动独立版内置服务"
env DINGWEICE_DATA_DIR="$USER_ROOT/scanner" RESULTS_BRIDGE_URL="http://127.0.0.1:3010/api/desktop/handoff" RESULTS_BRIDGE_TOKEN="$JOY_DESKTOP_BRIDGE_TOKEN" "$SCANNER" &
SCANNER_PID=$!
(cd "${ENGINE_CONFIG:h}" && "$NODE" "$WRANGLER" dev --local --config "$ENGINE_CONFIG" --persist-to "$USER_ROOT/results" --port 3010 --ip 127.0.0.1 --env-file "$USER_ROOT/.dev.vars" --var "DESKTOP_BRIDGE_TOKEN:$JOY_DESKTOP_BRIDGE_TOKEN") &
RESULTS_PID=$!
while kill -0 "$SCANNER_PID" 2>/dev/null && kill -0 "$RESULTS_PID" 2>/dev/null; do sleep 1; done
if ! kill -0 "$SCANNER_PID" 2>/dev/null; then wait "$SCANNER_PID"; code=$?; SCANNER_PID=""; print -r -- "阅卷服务退出：$code"; else wait "$RESULTS_PID"; code=$?; RESULTS_PID=""; print -r -- "结果服务退出：$code"; fi
exit "$code"
