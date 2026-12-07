#!/usr/bin/env bash
# Festimo Assistant demo: one command, fresh demo data, browser opens.
#
#   ./demo.sh            Python 3.10+ app + Postgres/Qdrant/Redis in Docker when available,
#                        else local fallbacks (SQLite, embedded Qdrant, in-memory cache)
#   ./demo.sh --local    skip Docker: local fallbacks only
#   ./demo.sh --ml       also install bge-m3 + reranker + NLI (CPU torch, a few GB) for real hybrid search
#   ./demo.sh --docker   everything in Docker (app + stores); no local Python or Node needed
#   PORT=9000 ./demo.sh  another port        NO_BROWSER=1 ./demo.sh   don't open a browser
set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-8000}"
URL="http://localhost:$PORT"
LOCAL=0 ML=0 MODE=auto
for a in "$@"; do
  case "$a" in
    --local) LOCAL=1 ;;
    --ml) ML=1 ;;
    --docker) MODE=docker ;;
    *) echo "Usage: ./demo.sh [--local] [--ml] [--docker]"; exit 1 ;;
  esac
done
COMPOSE=(docker compose -f docker/docker-compose.yml)
LLM_PING='from festimo.llm.structured import complete; complete("say OK", "Reply OK.", max_tokens=5)'

say()  { printf '\033[1;33m▸\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m✗\033[0m %s\n' "$*" >&2; exit 1; }
port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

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
    for _ in $(seq 1 240); do port_open "$PORT" && break; sleep 0.5; done
    if command -v xdg-open >/dev/null; then xdg-open "$URL"
    elif command -v open >/dev/null; then open "$URL"
    fi
  ) >/dev/null 2>&1 &
}

compose() {
  # Public images need no registry login. A broken credential helper in ~/.docker/config.json
  # ("docker-credential-… not found") would still block pulls, so retry with an empty config.
  local log; log=$(mktemp)
  if "${COMPOSE[@]}" "$@" 2>&1 | tee "$log" | grep -E --line-buffered "Pulling|Pulled|Built|Started|Healthy|ERROR|error" >&2
     [ "${PIPESTATUS[0]}" = 0 ]; then rm -f "$log"; return 0; fi
  if grep -q "docker-credential" "$log"; then
    local cfg; cfg=$(mktemp -d); echo '{}' > "$cfg/config.json"
    DOCKER_CONFIG="$cfg" "${COMPOSE[@]}" "$@" && { rm -f "$log"; return 0; }
  fi
  tail -5 "$log" >&2; rm -f "$log"
  return 1
}

start_stores() {
  [ "$LOCAL" = 1 ] && { say "Local mode: SQLite + embedded Qdrant + in-memory cache"; return; }
  if ! command -v docker >/dev/null || ! docker info >/dev/null 2>&1; then
    say "Docker not running: using local fallbacks (SQLite + embedded Qdrant + in-memory cache)"
    return
  fi
  say "Starting Postgres + Qdrant + Redis (docker compose; first run pulls ~600 MB)…"
  if compose up -d --wait qdrant postgres redis; then
    export PG_DSN=postgresql://festimo:festimo@localhost:55432/festimo
    export QDRANT_URL=http://localhost:56333 REDIS_URL=redis://localhost:56379/0
    say "Stores up (stop them later with: docker compose -f docker/docker-compose.yml down)"
  else
    say "Couldn't start the Docker stores: using local fallbacks instead"
  fi
}

find_python() {
  for p in python3.14 python3.13 python3.12 python3.11 python3.10 python3 python; do
    if command -v "$p" >/dev/null && "$p" -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>/dev/null; then
      echo "$p"; return
    fi
  done
}

build_ui() {
  if [ -f frontend/dist/index.html ] && [ -z "$(find frontend/src frontend/index.html frontend/package.json -newer frontend/dist/index.html 2>/dev/null | head -1)" ]; then
    return
  fi
  command -v npm >/dev/null || return 1
  say "Building the UI (React + Vite)…"
  (cd frontend && { [ -d node_modules ] || npm ci --no-audit --no-fund --loglevel=error; } && npm run build --silent) >/dev/null
}

run_local() {
  [ -x .venv/bin/python ] || { say "Creating virtualenv with $1"; "$1" -m venv .venv; }
  say "Installing Python dependencies…"
  .venv/bin/pip install -q --disable-pip-version-check -r requirements.txt
  if [ "$ML" = 1 ]; then
    say "Installing ML models' runtime (torch CPU, FlagEmbedding, sentence-transformers)…"
    .venv/bin/pip install -q --disable-pip-version-check -r requirements-ml.txt
    say "bge-m3, the reranker and the NLI model download on first start (a few GB, once)"
  fi
  build_ui || fail "Node.js 18+ is needed to build the UI (or run ./demo.sh --docker)"
  start_stores
  say "Checking the LLM endpoint…"
  if .venv/bin/python -c "$LLM_PING" >/dev/null 2>&1; then say "LLM reachable"
  else say "LLM not reachable right now. The UI runs, but chat replies show 'Offline' until it's back."; fi
  rm -rf festimo.db festimo.db-wal festimo.db-shm qdrant_data
  export FESTIMO_RESET=1
  say "Festimo demo → $URL   (Ctrl+C to stop)"
  open_browser
  exec .venv/bin/uvicorn festimo.api.main:app --port "$PORT" --log-level warning
}

run_docker() {
  command -v docker >/dev/null || fail "Docker not found. Install Python 3.10+ and Node 18+, or Docker."
  say "Building and starting app + Postgres + Qdrant + Redis in Docker…"
  open_browser
  export PORT
  compose --profile app up --build -d --wait || fail "docker compose failed"
  say "Festimo demo → $URL"
  say "Logs: docker compose -f docker/docker-compose.yml logs -f app   Stop: docker compose -f docker/docker-compose.yml --profile app down"
  wait
  exit 0
}

ensure_env
port_open "$PORT" && fail "Port $PORT is already in use. Stop the other server or run: PORT=8001 ./demo.sh"
if [ "$MODE" = docker ]; then run_docker; fi
py="$(find_python || true)"
if [ -n "$py" ] && { command -v npm >/dev/null || [ -f frontend/dist/index.html ]; }; then
  run_local "$py"
elif command -v docker >/dev/null; then
  say "No Python 3.10+ / Node here: running everything in Docker"; run_docker
else
  fail "Need Python 3.10+ and Node 18+, or Docker."
fi
