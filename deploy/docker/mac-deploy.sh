#!/usr/bin/env bash
# ==============================================================================
# kaiwu praxis-neo macOS 一键推包 + 远程部署/迁移总控脚本（兼容 macOS 自带 Bash 3.2）
#
# 用法（把本脚本与镜像包、.sha256、m6-to-m10.sh、legacy-to-m10.sh 放在 U 盘同一目录）：
#   cd /Volumes/DATA
#   bash mac-deploy.sh
#
# 支持命令行预填参数（也可不带参数全程交互输入）：
#   bash mac-deploy.sh --host 10.10.1.61 --user root --port 22 --mode m6
#
# 特性：
#   1. 兼容原生 macOS（无需装 Homebrew / sshpass；优先复用自带 /usr/bin/expect 或 sshpass）；
#   2. 输入一次密码即建立 SSH 复用通道（ControlMaster），密码仅通过环境变量传递且建连后立即销毁；
#   3. 自动跳过远端已存在且 SHA-256 一致的 431 MB 镜像包（先 dry-run 再正式升不重复上传）；
#   4. 上传后在远端强制校验 SHA-256，校验通过后以原生交互终端直接拉起远程豪华升级向导。
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

REMOTE_HOST=""
REMOTE_PORT="22"
REMOTE_USER="root"
REMOTE_DIR="/home/kaiwu-release-m10"
RUN_MODE=""
SKIP_LOCAL_HASH=0

if [ -t 1 ]; then
  C_BOLD=$'\033[1m'
  C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_CYAN=$'\033[36m'
  C_RESET=$'\033[0m'
else
  C_BOLD=""; C_RED=""; C_GREEN=""; C_YELLOW=""; C_CYAN=""; C_RESET=""
fi

hr()   { printf '%s==============================================================================%s\n' "$C_CYAN" "$C_RESET"; }
h1()   { printf '\n'; hr; printf '%s  %s%s\n' "$C_BOLD$C_CYAN" "$*" "$C_RESET"; hr; }
h2()   { printf '\n%s▶ %s%s\n' "$C_BOLD" "$*" "$C_RESET"; }
info() { printf '  %s\n' "$*"; }
ok()   { printf '  %s✔ %s%s\n' "$C_GREEN" "$*" "$C_RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$C_YELLOW" "$*" "$C_RESET"; }
err()  { printf '  %s✘ %s%s\n' "$C_RED" "$*" "$C_RESET" >&2; }
die()  { err "$*"; exit 1; }

usage() {
  cat <<'EOF'
kaiwu praxis-neo macOS 一键推送与远程迁移启动脚本

用法:
  bash mac-deploy.sh [选项]

选项:
  --host <ip>         目标服务器 IP 或主机名
  --port <port>       SSH 端口（默认 22）
  --user <user>       SSH 登录账号（默认 root）
  --remote-dir <dir>  远端文件存放目录（默认 /home/kaiwu-release-m10）
  --mode <mode>       执行模式：m6 | m6-dry | legacy | legacy-dry | fix-ctx | upload-only
  --skip-local-hash   跳过本机 U 盘发送前的 SHA-256 检查（远端仍会强制校验）
  -h, --help          显示帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --host) REMOTE_HOST="$2"; shift 2 ;;
    --port) REMOTE_PORT="$2"; shift 2 ;;
    --user) REMOTE_USER="$2"; shift 2 ;;
    --remote-dir) REMOTE_DIR="$2"; shift 2 ;;
    --mode) RUN_MODE="$2"; shift 2 ;;
    --skip-local-hash) SKIP_LOCAL_HASH=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（使用 --help 查看帮助）" ;;
  esac
done

ask_default() {
  local prompt="$1" def="$2" ans=""
  if [ -n "$def" ]; then
    printf '  %s [%s]: ' "$prompt" "$def" >&2
  else
    printf '  %s: ' "$prompt" >&2
  fi
  IFS= read -r ans || true
  if [ -z "$ans" ]; then printf '%s\n' "$def"; else printf '%s\n' "$ans"; fi
}

local_sha256() {
  local file="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  else
    return 1
  fi
}

# ── 1. 检查本机 U 盘 / 当前目录交付文件 ────────────────────────────────────────
h1 "kaiwu praxis-neo macOS 一键传包 & 远程升级迁移总控"

command -v ssh >/dev/null 2>&1 || die "未检测到 ssh 命令。"
command -v scp >/dev/null 2>&1 || die "未检测到 scp 命令。"

IMAGE_TAR=""
for cand in \
  "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0-m10-linux-x64.tar.gz \
  "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0*.tar.gz; do
  if [ -f "$cand" ]; then
    IMAGE_TAR="$cand"
    break
  fi
done
[ -n "$IMAGE_TAR" ] || die "脚本同目录未找到镜像压缩包 kaiwu-praxis-web-v1.0.0*.tar.gz（当前目录：${SCRIPT_DIR}）"

IMAGE_NAME="$(basename "$IMAGE_TAR")"
SHA_FILE="${IMAGE_TAR}.sha256"
M6_SCRIPT="${SCRIPT_DIR}/m6-to-m10.sh"
LEGACY_SCRIPT="${SCRIPT_DIR}/legacy-to-m10.sh"
FIX_CTX_SCRIPT="${SCRIPT_DIR}/fix-vllm-context.sh"

[ -f "$SHA_FILE" ]      || die "缺少校验文件：${SHA_FILE}"
[ -f "$M6_SCRIPT" ]     || die "缺少主力升级脚本：${M6_SCRIPT}"
[ -f "$LEGACY_SCRIPT" ] || die "缺少备用升级脚本：${LEGACY_SCRIPT}"

EXPECTED_SHA="$(awk '{print $1; exit}' "$SHA_FILE" | tr '[:upper:]' '[:lower:]')"
[ -n "$EXPECTED_SHA" ] || die "无法从 ${SHA_FILE} 解析 SHA-256。"

h2 "第 1 步：核对本地待推送文件（${SCRIPT_DIR}）"
info "镜像包   : ${IMAGE_NAME} ($(du -h "$IMAGE_TAR" | awk '{print $1}'))"
info "校验文件 : $(basename "$SHA_FILE") (${EXPECTED_SHA:0:16}...)"
info "主力脚本 : m6-to-m10.sh"
info "备用脚本 : legacy-to-m10.sh"
[ -f "$FIX_CTX_SCRIPT" ] && info "配平脚本 : fix-vllm-context.sh"

if [ "$SKIP_LOCAL_HASH" -eq 0 ]; then
  info "正在校验 U 盘本地镜像完整性（几秒钟）..."
  ACTUAL_SHA="$(local_sha256 "$IMAGE_TAR" | tr '[:upper:]' '[:lower:]')"
  if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
    die "本地 U 盘镜像 SHA-256 不匹配！期望 ${EXPECTED_SHA}，实际 ${ACTUAL_SHA}。请勿继续上传。"
  fi
  ok "U 盘镜像本地 SHA-256 校验通过！"
fi

# ── 2. 收集目标服务器连接信息与升级模式 ────────────────────────────────────────
h2 "第 2 步：填写目标服务器信息与本次操作模式"

while [ -z "$REMOTE_HOST" ]; do
  REMOTE_HOST="$(ask_default "目标服务器 IP 或主机名（如 10.10.1.61）" "")"
done
REMOTE_PORT="$(ask_default "SSH 端口" "$REMOTE_PORT")"
REMOTE_USER="$(ask_default "SSH 登录账号" "$REMOTE_USER")"
REMOTE_DIR="$(ask_default "远端存放目录" "$REMOTE_DIR")"

REMOTE_PASS=""
if [ -t 0 ]; then
  printf '  SSH 密码（若本机已配免密公钥可直接回车留空）: '
  stty -echo 2>/dev/null || true
  IFS= read -r REMOTE_PASS || true
  stty echo 2>/dev/null || true
  printf '\n'
fi

if [ -z "$RUN_MODE" ]; then
  printf '\n'
  info "请选择上传完成后的远程动作："
  info "  [1] M6 -> M10 正式升级向导（默认推荐：先全只读过目拍板，再停 M6 -> 冷备 -> 迁移 -> 上 80）"
  info "  [2] M6 -> M10 只读预演（--dry-run，不停服只看全景账单）"
  info "  [3] Legacy (/home/kaiwu) -> M10 备用两段迁移向导"
  info "  [4] Legacy (/home/kaiwu) -> M10 只读扫描（--dry-run）"
  info "  [5] 仅上传全部文件并做远端 SHA-256 校验，暂不执行脚本"
  info "  [6] vLLM 与开物上下文/自动压缩配平向导（fix-vllm-context.sh：备份 / 提高+修复 / 只修复）"
  MODE_CHOICE="$(ask_default "请输入序号 1-6" "1")"
  case "$MODE_CHOICE" in
    1) RUN_MODE="m6" ;;
    2) RUN_MODE="m6-dry" ;;
    3) RUN_MODE="legacy" ;;
    4) RUN_MODE="legacy-dry" ;;
    5) RUN_MODE="upload-only" ;;
    6) RUN_MODE="fix-ctx" ;;
    *) die "无效序号：${MODE_CHOICE}" ;;
  esac
fi

SSH_TARGET="${REMOTE_USER}@${REMOTE_HOST}"

# ── 3. 建立单次认证 SSH 复用通道（ControlMaster）──────────────────────────────
h2 "第 3 步：建立 SSH 复用通道（${SSH_TARGET}:${REMOTE_PORT}）"

CTL_DIR="$(mktemp -d /tmp/kaiwu-mac-ssh.XXXXXX)"
CTL_SOCK="${CTL_DIR}/ctl.sock"

cleanup() {
  stty echo 2>/dev/null || true
  unset SSHPASS KAIWU_SSH_PASS 2>/dev/null || true
  if [ -S "$CTL_SOCK" ]; then
    ssh -S "$CTL_SOCK" -O exit "$SSH_TARGET" >/dev/null 2>&1 || true
  fi
  rm -rf "$CTL_DIR" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

SSH_BASE_OPTS=(
  -p "$REMOTE_PORT"
  -o "StrictHostKeyChecking=no"
  -o "UserKnownHostsFile=/dev/null"
  -o "LogLevel=ERROR"
  -o "ServerAliveInterval=30"
  -o "ServerAliveCountMax=6"
)

if [ -z "$REMOTE_PASS" ]; then
  info "使用本机 SSH 公钥 / 交互认证建立通道..."
  ssh "${SSH_BASE_OPTS[@]}" -M -S "$CTL_SOCK" -o "ControlPersist=600" -fN "$SSH_TARGET"
elif command -v sshpass >/dev/null 2>&1; then
  info "检测到 sshpass，正在建立复用通道..."
  SSHPASS="$REMOTE_PASS" sshpass -e \
    ssh "${SSH_BASE_OPTS[@]}" -M -S "$CTL_SOCK" -o "ControlPersist=600" -fN "$SSH_TARGET"
elif command -v expect >/dev/null 2>&1; then
  info "使用 macOS 内置 expect 建立复用通道（密码不落命令行参数）..."
  KAIWU_SSH_PASS="$REMOTE_PASS" \
  KAIWU_CTL_SOCK="$CTL_SOCK" \
  KAIWU_SSH_PORT="$REMOTE_PORT" \
  KAIWU_SSH_TARGET="$SSH_TARGET" \
  expect -f - <<'EXPECT_EOF'
    log_user 0
    set timeout 45
    set tried 0
    set sock $env(KAIWU_CTL_SOCK)
    set port $env(KAIWU_SSH_PORT)
    set target $env(KAIWU_SSH_TARGET)
    spawn -ignore HUP ssh -p $port \
      -o StrictHostKeyChecking=no \
      -o UserKnownHostsFile=/dev/null \
      -o LogLevel=ERROR \
      -o PreferredAuthentications=password,keyboard-interactive,publickey \
      -o NumberOfPasswordPrompts=1 \
      -o ServerAliveInterval=30 \
      -o ServerAliveCountMax=6 \
      -o ControlMaster=yes \
      -o ControlPath=$sock \
      -o ControlPersist=600 \
      -fN $target
    expect {
      -nocase -re "yes/no" {
        send "yes\r"
        exp_continue
      }
      -nocase -re "(password|passphrase).*:" {
        if {$tried >= 1} {
          puts stderr "SSH 密码认证被拒绝，请检查账号或密码。"
          exit 2
        }
        incr tried
        send -- "$env(KAIWU_SSH_PASS)\r"
        exp_continue
      }
      -nocase -re "permission denied|authentication failed" {
        puts stderr "SSH 认证失败（Permission denied），请检查账号和密码。"
        exit 2
      }
      timeout {
        puts stderr "连接目标服务器超时，请检查 IP、端口或网络连通性。"
        exit 3
      }
      eof {
        set res [wait]
        exit [lindex $res 3]
      }
    }
EXPECT_EOF
else
  warn "未检测到 sshpass 或 expect，将退回标准 SSH 交互输入密码..."
  ssh "${SSH_BASE_OPTS[@]}" -M -S "$CTL_SOCK" -o "ControlPersist=600" -fN "$SSH_TARGET"
fi

# 建连后立刻清除内存中的明文密码变量
REMOTE_PASS=""
unset SSHPASS KAIWU_SSH_PASS 2>/dev/null || true

ssh -S "$CTL_SOCK" -O check "$SSH_TARGET" >/dev/null 2>&1 \
  || die "SSH 复用通道建立失败，请检查账号、密码与网络后重试。"
ok "SSH 复用通道已建立（后续上传与远程向导均复用此通道，无需重复输密码）！"

rssh() {
  ssh -S "$CTL_SOCK" -p "$REMOTE_PORT" -o "LogLevel=ERROR" "$SSH_TARGET" "$@"
}

rscp() {
  scp -o "ControlPath=${CTL_SOCK}" -P "$REMOTE_PORT" -o "LogLevel=ERROR" "$@"
}

# ── 4. 检查远端环境并智能推送文件 ──────────────────────────────────────────────
h2 "第 4 步：准备远端目录并推送交付文件 -> ${REMOTE_DIR}"

REMOTE_INFO="$(rssh "uname -srm; id -u; mkdir -p '${REMOTE_DIR}' && df -Pm '${REMOTE_DIR}' | awk 'NR==2{print \$4}'")"
REMOTE_OS="$(printf '%s\n' "$REMOTE_INFO" | sed -n '1p')"
REMOTE_UID="$(printf '%s\n' "$REMOTE_INFO" | sed -n '2p')"
REMOTE_AVAIL_MB="$(printf '%s\n' "$REMOTE_INFO" | sed -n '3p')"
info "远端系统：${REMOTE_OS} | 登录 UID：${REMOTE_UID} | ${REMOTE_DIR} 分区可用：${REMOTE_AVAIL_MB} MB"

if [ "${REMOTE_AVAIL_MB:-0}" -lt 600 ]; then
  die "远端目录 ${REMOTE_DIR} 所在分区剩余空间不足 600 MB（仅剩 ${REMOTE_AVAIL_MB} MB），无法上传镜像包！"
fi

# 检查远端是否已存在完全一致的镜像包（避免 dry-run 后再次重传 431 MB）
NEED_UPLOAD_TAR=1
REMOTE_EXISTING_SHA="$(rssh "if [ -f '${REMOTE_DIR}/${IMAGE_NAME}' ]; then sha256sum '${REMOTE_DIR}/${IMAGE_NAME}' 2>/dev/null | awk '{print \$1}'; fi" | tr '[:upper:]' '[:lower:]' || true)"
if [ -n "$REMOTE_EXISTING_SHA" ] && [ "$REMOTE_EXISTING_SHA" = "$EXPECTED_SHA" ]; then
  ok "远端已存在 SHA-256 完全一致的 ${IMAGE_NAME}，自动跳过 431 MB 重复上传！"
  NEED_UPLOAD_TAR=0
fi

if [ "$NEED_UPLOAD_TAR" -eq 1 ]; then
  info "正在上传镜像包 ${IMAGE_NAME}（约 431 MB，请稍候）..."
  rscp "$IMAGE_TAR" "${SSH_TARGET}:${REMOTE_DIR}/${IMAGE_NAME}"
fi

info "正在上传校验文件与升级脚本..."
if [ -f "$FIX_CTX_SCRIPT" ]; then
  rscp "$SHA_FILE" "$M6_SCRIPT" "$LEGACY_SCRIPT" "$FIX_CTX_SCRIPT" "${SSH_TARGET}:${REMOTE_DIR}/"
else
  rscp "$SHA_FILE" "$M6_SCRIPT" "$LEGACY_SCRIPT" "${SSH_TARGET}:${REMOTE_DIR}/"
fi

info "正在远端执行 SHA-256 完整性校验并赋权..."
rssh "cd '${REMOTE_DIR}' && sha256sum -c '$(basename "$SHA_FILE")' && chmod +x m6-to-m10.sh legacy-to-m10.sh && ( [ -f fix-vllm-context.sh ] && chmod +x fix-vllm-context.sh || true )" \
  || die "远端 SHA-256 校验失败！传输可能损坏，请重试。"
ok "全部交付文件已安全就位并通过远端 SHA-256 校验！"

if [ "$RUN_MODE" = "upload-only" ]; then
  h1 "✔ 文件推送与远端校验已完成！"
  info "远端目录：${REMOTE_DIR}"
  info "手动登录执行主力升级：ssh -p ${REMOTE_PORT} ${SSH_TARGET} 'cd ${REMOTE_DIR} && bash m6-to-m10.sh'"
  exit 0
fi

# ── 5. 接管原生交互 TTY 拉起远端部署与迁移向导 ─────────────────────────────────
REMOTE_CMD=""
case "$RUN_MODE" in
  m6)         REMOTE_CMD="bash m6-to-m10.sh" ;;
  m6-dry)     REMOTE_CMD="bash m6-to-m10.sh --dry-run" ;;
  legacy)     REMOTE_CMD="bash legacy-to-m10.sh" ;;
  legacy-dry) REMOTE_CMD="bash legacy-to-m10.sh --dry-run" ;;
  fix-ctx)    REMOTE_CMD="bash fix-vllm-context.sh" ;;
  *) die "未知模式：${RUN_MODE}" ;;
esac

SUDO_PREFIX=""
if [ "$REMOTE_UID" != "0" ]; then
  if ! rssh "docker info >/dev/null 2>&1"; then
    warn "当前 SSH 账号（${REMOTE_USER}）非 root 且无直接 docker 权限，将通过 sudo 执行远程升级脚本（可能需要再输一次 sudo 密码）。"
    SUDO_PREFIX="sudo "
  fi
fi

h2 "第 5 步：启动远端交互向导（${SUDO_PREFIX}${REMOTE_CMD}）"
info "接下来直接由服务器上的豪华升级向导接管终端，过目核对单后再决定是否拍板执行。"
printf '\n'

RC=0
ssh -t -S "$CTL_SOCK" -p "$REMOTE_PORT" -o "LogLevel=ERROR" "$SSH_TARGET" \
  "cd '${REMOTE_DIR}' && ${SUDO_PREFIX}${REMOTE_CMD}" || RC=$?

printf '\n'
if [ "$RC" -eq 0 ]; then
  ok "远端任务已正常结束（exit 0）。"
else
  warn "远端任务退出码为 ${RC}（如为你主动取消拍板则属正常，服务器未做破坏性改动）。"
fi
exit "$RC"
