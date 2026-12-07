#!/usr/bin/env bash
# Festimo Assistant demo: one command, fresh demo data, browser opens.
#
#   ./demo.sh             run with local Python 3.10+ (falls back to Docker if none)
#   ./demo.sh --docker    run in Docker
#   PORT=9000 ./demo.sh   use another port        NO_BROWSER=1 ./demo.sh   don't open a browser
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8000}"
URL="http://localhost:$PORT"
MODE="${1:-auto}"
LLM_PING='from app import llm; llm.chat([{"role": "user", "content": "say OK"}], max_tokens=5)'

say()  { printf '\033[1;33m▸\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; }

ensure_env() {
  [ -f .env ] || cp .env.example .env
  grep -Eq '^LLM_API_KEY=.+' .env && return
  local key="${LLM_API_KEY:-}"
  if [ -z "$key" ] && [ -t 0 ]; then
    read -rsp "LLM API key (for $(grep -E '^LLM_BASE_URL=' .env | cut -d= -f2-)): " key
    echo
  fi
  [ -n "$key" ] || fail "No LLM key. Put LLM_API_KEY=... in .env, or run: LLM_API_KEY=... ./demo.sh"
  awk -v k="$key" '/^LLM_API_KEY=/ {print "LLM_API_KEY=" k; next} {print}' .env > .env.tmp && mv .env.tmp .env
  say "Saved key to .env (git-ignored)"
}

open_browser() {
  [ -n "${NO_BROWSER:-}" ] && return
  (
    for _ in $(seq 1 120); do port_open && break; sleep 0.5; done
    if command -v xdg-open >/dev/null; then xdg-open "$URL"
    elif command -v open >/dev/null; then open "$URL"
    fi
  ) >/dev/null 2>&1 &
}

llm_check() {  # $@ = command that runs python
  say "Checking the LLM endpoint…"
  if "$@" -c "$LLM_PING" >/dev/null 2>&1; then
    say "LLM reachable"
  else
    say "LLM not reachable right now. The UI runs, but chat replies show 'Offline' until it's back."
  fi
}

find_python() {
  for p in python3.14 python3.13 python3.12 python3.11 python3.10 python3 python; do
    if command -v "$p" >/dev/null && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
      echo "$p"
      return
    fi
  done
}

run_local() {
  [ -x .venv/bin/python ] || { say "Creating virtualenv with $1"; "$1" -m venv .venv; }
  say "Installing dependencies…"
  .venv/bin/pip install -q --disable-pip-version-check -r requirements.txt
  llm_check .venv/bin/python
  rm -f festimo.db festimo.db-wal festimo.db-shm
  say "Festimo demo → $URL   (Ctrl+C to stop)"
  open_browser
  exec .venv/bin/uvicorn app.main:app --port "$PORT" --log-level warning
}

run_docker() {
  command -v docker >/dev/null || fail "Docker not found. Install Python 3.10+ or Docker."
  say "Building Docker image…"
  docker build -q -t festimo-demo . >/dev/null
  llm_check docker run --rm --env-file .env festimo-demo python
  say "Festimo demo → $URL   (Ctrl+C to stop)"
  open_browser
  exec docker run --rm --init -p "$PORT:8000" --env-file .env -e PUBLIC_URL="$URL" festimo-demo \
    uvicorn app.main:app --host 0.0.0.0 --port 8000 --log-level warning
}

ensure_env
port_open && fail "Port $PORT is already in use. Stop the other server or run: PORT=8001 ./demo.sh"
case "$MODE" in
  --docker) run_docker ;;
  auto)
    py="$(find_python || true)"
    if [ -n "$py" ]; then run_local "$py"
    elif command -v docker >/dev/null; then say "No Python 3.10+, using Docker"; run_docker
    else fail "Need Python 3.10+ or Docker."
    fi ;;
  *) fail "Usage: ./demo.sh [--docker]" ;;
esac
