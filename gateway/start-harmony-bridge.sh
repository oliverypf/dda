#!/usr/bin/env sh
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ACTION="start"
DAEMON=0
PROJECT_ROOT=""

for arg in "$@"; do
  case "$arg" in
    -d|--daemon) DAEMON=1 ;;
    status|stop|start) ACTION="$arg" ;;
    *)
      if [ -z "$PROJECT_ROOT" ]; then
        PROJECT_ROOT="$arg"
      fi
      ;;
  esac
done

if [ -z "$PROJECT_ROOT" ]; then
  PROJECT_ROOT="$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)"
fi

PORT="${DDA_BRIDGE_PORT:-18765}"
STATE_FILE="$PROJECT_ROOT/.dda-bridge.json"
LOG_FILE="$PROJECT_ROOT/.dda-bridge.log"

if [ -d "/data/service/hnp/bin" ]; then
  PATH="/data/service/hnp/bin:$PATH"
fi

NODE_BIN=""
if [ -x "$HOME/deveco-linux/tools/node/bin/node" ]; then
  NODE_BIN="$HOME/deveco-linux/tools/node/bin/node"
  PATH="$HOME/deveco-linux/tools/node/bin:$PATH"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  echo "Error: node binary not found (checked ~/deveco-linux/tools/node/bin/node and PATH)." >&2
  exit 1
fi
export PATH

read_state_pid() {
  if [ -f "$STATE_FILE" ]; then
    "$NODE_BIN" -e "try{const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));if(d.pid)console.log(d.pid);}catch{}" "$STATE_FILE" 2>/dev/null || true
  fi
}

is_running() {
  pid="$(read_state_pid)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "$pid"
    return 0
  fi
  return 1
}

if [ "$ACTION" = "status" ]; then
  if pid="$(is_running)"; then
    echo "dda Local Exec Bridge is running (pid=$pid, state=$STATE_FILE)"
    cat "$STATE_FILE"
    exit 0
  else
    echo "dda Local Exec Bridge is not running."
    exit 1
  fi
fi

if [ "$ACTION" = "stop" ]; then
  if pid="$(is_running)"; then
    if [ -d "/proc" ]; then
      if [ ! -r "/proc/$pid/cmdline" ] || ! tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q "local-exec-bridge"; then
        echo "Refusing to kill pid=$pid: /proc/$pid/cmdline does not match local-exec-bridge." >&2
        rm -f "$STATE_FILE"
        exit 1
      fi
    fi
    kill "$pid" 2>/dev/null || true
    rm -f "$STATE_FILE"
    echo "Stopped dda Local Exec Bridge (pid=$pid)."
  else
    rm -f "$STATE_FILE"
    echo "dda Local Exec Bridge is not running."
  fi
  exit 0
fi

if [ "$DAEMON" = "1" ]; then
  if pid="$(is_running)"; then
    echo "dda Local Exec Bridge is already running (pid=$pid, state=$STATE_FILE)."
    exit 0
  fi
  umask 077
  nohup "$NODE_BIN" "$SCRIPT_DIR/local-exec-bridge.mjs" --host 127.0.0.1 --port "$PORT" --root "$PROJECT_ROOT" >"$LOG_FILE" 2>&1 &
  sleep 1
  if pid="$(is_running)"; then
    echo "Started dda Local Exec Bridge in background (pid=$pid, log=$LOG_FILE)."
    "$NODE_BIN" -e "try{const d=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log('  URL   : ' + (d.url||''));console.log('  Token : ' + (d.token||''));}catch{}" "$STATE_FILE" 2>/dev/null || true
    echo "HarmonyOS dda will auto-discover it via $STATE_FILE."
    exit 0
  else
    echo "Failed to start dda Local Exec Bridge. Recent log:" >&2
    cat "$LOG_FILE" >&2 || true
    exit 1
  fi
fi

exec "$NODE_BIN" "$SCRIPT_DIR/local-exec-bridge.mjs" --host 127.0.0.1 --port "$PORT" --root "$PROJECT_ROOT"
