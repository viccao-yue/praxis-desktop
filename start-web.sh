#!/usr/bin/env bash
# ============================================================
#  praxis neo launcher (macOS / Linux). ASCII only.
#
#    ./start-web.sh           ensure env (pnpm install) + start the Web front door
#    ./start-web.sh check     environment check only
#    ./start-web.sh build     rebuild workdsh-bundle first, then start
#    ./start-web.sh desktop   ensure env + build and launch the Electron shell
#
#  Requires Node.js >= 24.9.0, pnpm 11.28.5, and the member-host
#  installation at apps/desktop/build/workdsh-runtime/profiles/kaiwu.
#
#  Status: written, NOT yet validated on a macOS host. The Windows launcher
#  (start-web.bat) is the one that has been exercised; treat this as the port
#  that still needs a real run on macOS before anyone relies on it.
# ============================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

PORT="${PRAXIS_PORT:-39077}"
BIND="${PRAXIS_BIND:-127.0.0.1}"
URL="http://${BIND}:${PORT}/"
HEALTH="${URL}health"
INSTALLATION="$ROOT/apps/desktop/build/workdsh-runtime/profiles/kaiwu"
MODE="${1:-}"

say() { printf '%s\n' "$*"; }
fail() { printf '\n[error] %s\n' "$*" >&2; exit 1; }

healthy() {
  HEALTH_URL="$HEALTH" node -e 'fetch(process.env.HEALTH_URL).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' >/dev/null 2>&1
}

port_open() {
  PROBE_PORT="$PORT" PROBE_HOST="$BIND" node -e 'const s=require("node:net").connect({port:Number(process.env.PROBE_PORT),host:process.env.PROBE_HOST});s.on("connect",()=>{s.destroy();process.exit(0)});s.on("error",()=>process.exit(1))' >/dev/null 2>&1
}

open_url() {
  [ "${PRAXIS_NO_OPEN:-}" = "1" ] && return 0
  if command -v open >/dev/null 2>&1; then open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"
  fi
}

# Wait for the front door to answer, then open the browser. Backgrounded so the
# launcher's own output stays in the foreground.
open_when_ready() {
  [ "${PRAXIS_NO_OPEN:-}" = "1" ] && return 0
  (
    for _ in $(seq 1 120); do
      if healthy; then open_url; exit 0; fi
      sleep 0.5
    done
  ) &
}

no_installation() {
  printf '\n[error] the member-host installation does not exist yet:\n' >&2
  printf '        %s\n\n' "$INSTALLATION" >&2
  printf 'Desktop builds it once and every Web start reuses it. First run, in order\n' >&2
  printf '(takes a while):\n' >&2
  printf '        pnpm run build:packages\n' >&2
  printf '        node apps/desktop/scripts/pack-workdsh-profile.mjs packages\n' >&2
  printf '        pnpm --filter dsh-plugin-desktop run prepare:workdsh-runtime\n' >&2
  printf 'Full packaging including the installer: pnpm release:pack\n' >&2
  exit 1
}

ensure_deps() {
  say ""
  say "[2/3] ensuring dependencies (pnpm install --frozen-lockfile) ..."
  "$PNPM" install --frozen-lockfile \
    || fail "pnpm install --frozen-lockfile failed; the output above says why. If you just edited a package.json, run pnpm install without it at the repository root first."
  [ -f "$INSTALLATION/profile-installation.json" ] || no_installation
}

start_front_door() {
  say ""
  say "[3/3] starting the Web front door at $URL"
  say ""
  if healthy; then
    say "the front door is already running at $URL - opening the browser."
    open_url
    exit 0
  fi
  if port_open; then
    fail "port $PORT is taken by something that is not the praxis front door. Set PRAXIS_PORT, or stop that process first."
  fi
  open_when_ready
  say "Ctrl+C is a normal stop; member hosts end with it."
  exec "$PNPM" --filter workdsh-web run start --port "$PORT" --bind "$BIND"
}

# ---------- 1. environment ----------
say ""
say "=== praxis neo ==="
say "repo: $ROOT"
say ""
say "[1/3] checking node and pnpm ..."
command -v node >/dev/null 2>&1 \
  || fail "node not found. Install Node.js 24 (>= 24.9.0) and put it on PATH."
if ! node -e 'const v=process.versions.node.split(".").map(Number);process.exit(v[0]>24||(v[0]===24&&v[1]>=9)?0:1)'; then
  fail "Node.js is too old ($(node -v)). This repository needs >= 24.9.0."
fi
say "        node $(node -v)"

PNPM=""
if command -v pnpm >/dev/null 2>&1; then
  PNPM="$(command -v pnpm)"
elif [ -x "$ROOT/node_modules/.bin/pnpm" ]; then
  PNPM="$ROOT/node_modules/.bin/pnpm"
else
  fail "pnpm not found. Install 11.28.5 with: npm i -g pnpm@11.28.5  (do not wrap it in corepack: it re-enters corepack in lifecycle scripts and trips the packageManager version gate)."
fi
PNPM_VERSION="$("$PNPM" -v 2>/dev/null || printf '?')"
say "        pnpm ${PNPM_VERSION}"

case "$MODE" in
  check)
    say ""
    say "environment OK. run ./start-web.sh to launch the Web front door."
    exit 0
    ;;
  desktop)
    ensure_deps
    say ""
    say "[3/3] building and launching the Electron shell (pnpm dev) ..."
    exec "$PNPM" dev
    ;;
  build)
    say ""
    say "[2/3] rebuilding workdsh-bundle (tsc + client bundle) ..."
    "$PNPM" --filter workdsh-bundle build || fail "rebuilding workdsh-bundle failed; see the tsc / bundle output above."
    ensure_deps
    start_front_door
    ;;
  "")
    ensure_deps
    start_front_door
    ;;
  *)
    say "unknown mode: $MODE"
    say "usage: ./start-web.sh [check|build|desktop]"
    exit 2
    ;;
esac
