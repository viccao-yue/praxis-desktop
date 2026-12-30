#!/usr/bin/env bash
# ==============================================================================
# kaiwu praxis-neo 豪华一键升级脚本：M6 -> M10（停 M6 -> 冷备 -> 迁移 -> 新实例上 80）
#
# 设计原则：
#   1. 拍板前 100% 只读、不停服：先把 M6 账号/口令/模型/Embedding/插件变化/缺失原件/
#      --dry-run 统计/磁盘余量/SELinux/OCR 状态全部亮明，由你过目确认后再动一字节。
#   2. 老根永不覆写：M6 原实例与 Legacy(/home/kaiwu) 全程只读留底；先停 M6 并做完整冷备，
#      再迁入全新独立目录，同时自动生成一键回滚脚本 ROLLBACK.sh（10 秒回退 M6）。
#   3. 零宿主机 Node 依赖：全部盘点与迁移均复用新镜像内置 Node 与脚本执行。
#
# 常见用法：
#   bash m6-to-m10.sh                          # 零参数全自动侦测 + 交互过目拍板 + 上 80
#   bash m6-to-m10.sh --dry-run                # 仅看全景盘点与预演报告，不停服不改文件
#   bash m6-to-m10.sh --no-start --yes         # 隔离演练：仅做备份与迁移，不启停现网容器
#   bash m6-to-m10.sh --source <m6-inst> --target <m10-inst> --deploy-dir <dir>
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"

IMAGE_TAG="kaiwu-praxis-web:1.0.0"
IMAGE_TAR=""
DEPLOY_DIR=""
M6_SOURCE=""
TARGET_INSTANCE=""
BACKUP_DIR=""
BACKEND_PORT=""
HTTP_PORT=""
DRY_RUN=0
NO_START=0
ASSUME_YES=0
KEEP_EXPERTS=""
KEEP_CQY=""
AUTO_OCR=""

# 颜色输出（非 TTY 自动退化为纯文本）
if [ -t 1 ]; then
  C_BOLD=$'\033[1m'
  C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_CYAN=$'\033[36m'
  C_DIM=$'\033[2m'
  C_RESET=$'\033[0m'
else
  C_BOLD=""; C_RED=""; C_GREEN=""; C_YELLOW=""; C_CYAN=""; C_DIM=""; C_RESET=""
fi

hr()   { printf '%s==============================================================================%s\n' "$C_CYAN" "$C_RESET"; }
h1()   { printf '\n'; hr; printf '%s%s%s\n' "$C_BOLD$C_CYAN" "  $*" "$C_RESET"; hr; }
h2()   { printf '\n%s▶ %s%s\n' "$C_BOLD" "$*" "$C_RESET"; }
info() { printf '  %s\n' "$*"; }
ok()   { printf '  %s✔ %s%s\n' "$C_GREEN" "$*" "$C_RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$C_YELLOW" "$*" "$C_RESET"; }
err()  { printf '  %s✘ %s%s\n' "$C_RED" "$*" "$C_RESET" >&2; }
die()  { err "$*"; exit 1; }

usage() {
  cat <<'EOF'
kaiwu praxis-neo M6 -> M10 豪华一键升级脚本

用法:
  bash m6-to-m10.sh [选项]

选项:
  --deploy-dir <dir>     M6 部署目录（含 compose.yml / .env / nginx.conf，默认自动探测）
  --source <dir>         M6 实例数据目录（默认从运行中容器或 .env 自动探测）
  --target <dir>         新 M10 实例空目录（默认在 M6 实例同级生成 instance-m10-<时间戳>）
  --backup-dir <dir>     M6 完整冷备份目录（默认 <deploy-dir>/backups/pre-m10-<时间戳>）
  --image-tar <file>     M10 镜像压缩包（默认自动匹配脚本同目录 kaiwu-praxis-web-v1.0.0*.tar.gz）
  --image <tag>          目标 Docker 镜像名（默认 kaiwu-praxis-web:1.0.0）
  --port <port>          后端回环端口（默认读取 .env 或 39077）
  --http-port <port>     对外 HTTP 端口（默认读取 nginx.conf 或 80）
  --dry-run              仅执行全景盘点与 --dry-run 预演，不停服不写入
  --no-start             执行备份与迁移，但不启停容器也不改动 .env / 80 端口（用于隔离演练）
  --yes                  非交互自动确认（跳过交互问答；高危生产场景建议手工确认）
  --enable-experts       预置开启「数字员工（workdsh-plugin-experts）」
  --enable-changqingyun  预置开启「常青云内置业务套件（changqingyun-presets）」
  -h, --help             显示帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --deploy-dir) DEPLOY_DIR="$2"; shift 2 ;;
    --source) M6_SOURCE="$2"; shift 2 ;;
    --target) TARGET_INSTANCE="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --image-tar) IMAGE_TAR="$2"; shift 2 ;;
    --image) IMAGE_TAG="$2"; shift 2 ;;
    --port) BACKEND_PORT="$2"; shift 2 ;;
    --http-port) HTTP_PORT="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-start) NO_START=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --enable-experts) KEEP_EXPERTS="y"; shift ;;
    --enable-changqingyun) KEEP_CQY="y"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（使用 --help 查看帮助）" ;;
  esac
done

abs_path() {
  local p="$1"
  if [ -d "$p" ]; then (cd "$p" && pwd)
  elif [ -f "$p" ]; then printf '%s/%s\n' "$(cd "$(dirname "$p")" && pwd)" "$(basename "$p")"
  else
    local d b; d="$(dirname "$p")"; b="$(basename "$p")"
    if [ -d "$d" ]; then printf '%s/%s\n' "$(cd "$d" && pwd)" "$b"
    else printf '%s\n' "$p"
    fi
  fi
}

read_env_var() {
  local file="$1" key="$2"
  [ -f "$file" ] || return 0
  awk -F= -v k="$key" '
    $0 ~ "^[[:space:]]*" k "=" {
      v = substr($0, index($0, "=") + 1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", v)
      gsub(/^["'\'']|["'\'']$/, "", v)
      val = v
    }
    END { print val }
  ' "$file"
}

upsert_env_var() {
  local file="$1" key="$2" val="$3"
  local tmp="${file}.tmp.$$"
  if [ -f "$file" ] && grep -qE "^[[:space:]]*${key}=" "$file"; then
    awk -v k="$key" -v v="$val" '
      $0 ~ "^[[:space:]]*" k "=" { print k "=" v; next }
      { print }
    ' "$file" > "$tmp"
  else
    [ -f "$file" ] && cat "$file" > "$tmp" || : > "$tmp"
    printf '%s=%s\n' "$key" "$val" >> "$tmp"
  fi
  mv -f "$tmp" "$file"
}

ask_with_default() {
  local prompt="$1" def="$2" ans=""
  if [ "$ASSUME_YES" -eq 1 ]; then
    printf '%s\n' "$def"
    return 0
  fi
  printf '  %s [%s]: ' "$prompt" "$def" >&2
  IFS= read -r ans || true
  if [ -z "$ans" ]; then printf '%s\n' "$def"; else printf '%s\n' "$ans"; fi
}

ask_yn() {
  local prompt="$1" def="$2" ans=""
  if [ "$ASSUME_YES" -eq 1 ]; then
    [ "$def" = "y" ] && return 0 || return 1
  fi
  local hint="[y/N]"
  [ "$def" = "y" ] && hint="[Y/n]"
  printf '  %s %s: ' "$prompt" "$hint"
  IFS= read -r ans || true
  ans="$(printf '%s' "$ans" | tr '[:upper:]' '[:lower:]')"
  [ -z "$ans" ] && ans="$def"
  [ "$ans" = "y" ] || [ "$ans" = "yes" ]
}

port_listening() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -qE "[:.]${port}[[:space:]]"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | grep -qE "[:.]${port}[[:space:]]"
  else
    (exec 3<>"/dev/tcp/127.0.0.1/${port}") >/dev/null 2>&1
  fi
}

# ── 前置依赖检查 ──────────────────────────────────────────────────────────────
h1 "kaiwu praxis-neo 豪华升级向导：M6 -> M10（停旧 -> 冷备 -> 迁移 -> 上 80）"

command -v docker >/dev/null 2>&1 || die "未检测到 docker 命令，请在客户宿主机上执行。"
docker info >/dev/null 2>&1 || die "无法连接 Docker 守护进程（请用 root 或有 docker 权限的账号执行）。"

COMPOSE_CMD=()
if docker compose version >/dev/null 2>&1; then
  COMPOSE_CMD=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE_CMD=(docker-compose)
else
  die "未检测到 docker compose 或 docker-compose。"
fi

SELINUX_MODE="Disabled"
if command -v getenforce >/dev/null 2>&1; then
  SELINUX_MODE="$(getenforce 2>/dev/null || echo Disabled)"
fi
RO_MOUNT_OPT="ro"
RW_MOUNT_OPT="Z"
if [ "$SELINUX_MODE" = "Enforcing" ]; then
  RO_MOUNT_OPT="ro,z"
fi

# ── 1. 镜像检查与离线加载（不停服）────────────────────────────────────────────
h2 "第 1 步：核验并准备 M10 Docker 镜像"

if [ -z "$IMAGE_TAR" ]; then
  for cand in \
    "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0-m10-linux-x64.tar.gz \
    "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0*.tar.gz \
    "${SCRIPT_DIR}"/kaiwu-praxis-web*.tar.gz; do
    if [ -f "$cand" ]; then
      IMAGE_TAR="$cand"
      break
    fi
  done
fi

if [ -n "$IMAGE_TAR" ]; then
  IMAGE_TAR="$(abs_path "$IMAGE_TAR")"
  [ -f "$IMAGE_TAR" ] || die "指定的镜像包不存在：$IMAGE_TAR"
  info "镜像压缩包：$IMAGE_TAR ($(du -h "$IMAGE_TAR" | awk '{print $1}'))"
  if [ -f "${IMAGE_TAR}.sha256" ]; then
    info "正在校验 SHA-256（${IMAGE_TAR}.sha256）..."
    (cd "$(dirname "$IMAGE_TAR")" && sha256sum -c "$(basename "${IMAGE_TAR}.sha256")") \
      || die "SHA-256 校验失败！镜像包可能损坏或拷丢，已中止。"
    ok "SHA-256 校验通过！"
  else
    warn "未找到同路径 ${IMAGE_TAR}.sha256，跳过校验直接加载。"
  fi
  info "正在加载 Docker 镜像（可能需要 10–30 秒）..."
  docker load -i "$IMAGE_TAR"
fi

docker image inspect "$IMAGE_TAG" >/dev/null 2>&1 \
  || die "本地 Docker 未找到目标镜像 ${IMAGE_TAG}（请把镜像包放同目录或用 --image-tar 指定）。"
NEW_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$IMAGE_TAG" | sed 's/sha256://;s/\(............\).*/\1/')"
NEW_IMAGE_SIZE="$(docker images --format '{{.Size}}' "$IMAGE_TAG" | head -n 1)"
ok "目标镜像就绪：${IMAGE_TAG}（ID: ${NEW_IMAGE_ID}，体积: ${NEW_IMAGE_SIZE}）"

# ── 2. 自动侦测现网 M6 环境 ───────────────────────────────────────────────────
h2 "第 2 步：自动侦测现网 M6 运行状态与目录"

DETECTED_CONTAINER=""
DETECTED_OLD_IMAGE=""
DETECTED_OLD_IMAGE_ID=""
DETECTED_COMPOSE_DIR=""
DETECTED_MOUNT_SRC=""
DETECTED_NGINX_CONTAINER=""

# 优先找名为 kaiwu-praxis 的容器，其次找任意镜像含 kaiwu-praxis-web 的容器
for c in $(docker ps -a --format '{{.Names}}' | grep -E '^kaiwu-praxis$' || true) \
         $(docker ps -a --format '{{.Names}} {{.Image}}' | awk '/kaiwu-praxis-web/{print $1}'); do
  [ -n "$c" ] || continue
  DETECTED_CONTAINER="$c"
  break
done

if [ -n "$DETECTED_CONTAINER" ]; then
  DETECTED_OLD_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  DETECTED_OLD_IMAGE_ID="$(docker inspect --format '{{.Image}}' "$DETECTED_CONTAINER" 2>/dev/null | sed 's/sha256://;s/\(............\).*/\1/' || true)"
  DETECTED_COMPOSE_DIR="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  DETECTED_MOUNT_SRC="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/kaiwu-instance"}}{{.Source}}{{end}}{{end}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  C_STATUS="$(docker inspect --format '{{.State.Status}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  info "侦测到现网容器：${DETECTED_CONTAINER}（状态: ${C_STATUS}，镜像: ${DETECTED_OLD_IMAGE} / ${DETECTED_OLD_IMAGE_ID}）"
  [ -n "$DETECTED_COMPOSE_DIR" ] && info "容器编排目录：${DETECTED_COMPOSE_DIR}"
  [ -n "$DETECTED_MOUNT_SRC" ]   && info "容器挂载实例：${DETECTED_MOUNT_SRC}"
fi

for nc in $(docker ps -a --format '{{.Names}}' | grep -E '^kaiwu-nginx' || true); do
  DETECTED_NGINX_CONTAINER="$nc"
  break
done

# 推导默认部署目录与 M6 实例目录
if [ -z "$DEPLOY_DIR" ]; then
  if [ -n "$DETECTED_COMPOSE_DIR" ] && [ -d "$DETECTED_COMPOSE_DIR" ]; then
    DEPLOY_DIR="$DETECTED_COMPOSE_DIR"
  elif [ -f "/home/kaiwu-neo/compose.yml" ]; then
    DEPLOY_DIR="/home/kaiwu-neo"
  elif [ -f "${SCRIPT_DIR}/compose.yml" ]; then
    DEPLOY_DIR="$SCRIPT_DIR"
  else
    DEPLOY_DIR="/home/kaiwu-neo"
  fi
fi

if [ -z "$M6_SOURCE" ]; then
  if [ -n "$DETECTED_MOUNT_SRC" ] && [ -d "$DETECTED_MOUNT_SRC" ]; then
    M6_SOURCE="$DETECTED_MOUNT_SRC"
  else
    env_inst="$(read_env_var "${DEPLOY_DIR}/.env" "KAIWU_INSTANCE_DIR")"
    if [ -n "$env_inst" ] && [ -d "$env_inst" ]; then
      M6_SOURCE="$env_inst"
    elif [ -d "${DEPLOY_DIR}/instance" ]; then
      M6_SOURCE="${DEPLOY_DIR}/instance"
    elif [ -d "${DEPLOY_DIR}/data/instance" ]; then
      M6_SOURCE="${DEPLOY_DIR}/data/instance"
    elif [ -d "/home/kaiwu-neo/instance" ]; then
      M6_SOURCE="/home/kaiwu-neo/instance"
    fi
  fi
fi

# 允许人工核对/微调路径
if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  info "请核对关键路径（直接回车采用自动侦测值）："
  DEPLOY_DIR="$(ask_with_default "M6 部署目录（含 compose.yml / nginx.conf）" "$DEPLOY_DIR")"
  M6_SOURCE="$(ask_with_default "M6 实例源目录（全程只读不动）" "$M6_SOURCE")"
fi

DEPLOY_DIR="$(abs_path "$DEPLOY_DIR")"
M6_SOURCE="$(abs_path "$M6_SOURCE")"
[ -d "$M6_SOURCE" ] || die "M6 实例源目录不存在：$M6_SOURCE"
[ -f "${M6_SOURCE}/instance.json" ] || die "源目录中未找到 instance.json，不像有效的 M6 实例：$M6_SOURCE"

# 防止误把已经是 M7/M10 的实例再当 M6 迁移一遍
if [ -f "${M6_SOURCE}/.m6-to-m7-manifest.json" ] || { [ -d "${M6_SOURCE}/shared/assets" ] && [ ! -d "${M6_SOURCE}/shared/knowledge" ]; }; then
  die "检测到 ${M6_SOURCE} 已经是 M7+ 统一资产空间结构（无需再跑 M6->M7 离线迁移！直接改镜像标签滚动重启即可）。"
fi

if [ -z "$TARGET_INSTANCE" ]; then
  TARGET_INSTANCE="$(dirname "$M6_SOURCE")/instance-m10-${TS}"
fi
if [ -z "$BACKUP_DIR" ]; then
  BACKUP_DIR="${DEPLOY_DIR}/backups/pre-m10-${TS}"
fi
if [ -z "$BACKEND_PORT" ]; then
  BACKEND_PORT="$(read_env_var "${DEPLOY_DIR}/.env" "KAIWU_PORT")"
  [ -n "$BACKEND_PORT" ] || BACKEND_PORT="39077"
fi

NGINX_CONF="${DEPLOY_DIR}/nginx.conf"
ENV_NGINX_CONF="$(read_env_var "${DEPLOY_DIR}/.env" "KAIWU_NGINX_CONF")"
if [ -n "$ENV_NGINX_CONF" ]; then
  case "$ENV_NGINX_CONF" in
    /*) NGINX_CONF="$ENV_NGINX_CONF" ;;
    *)  NGINX_CONF="${DEPLOY_DIR}/${ENV_NGINX_CONF#./}" ;;
  esac
fi

if [ -z "$HTTP_PORT" ]; then
  if [ -f "$NGINX_CONF" ]; then
    HTTP_PORT="$(awk '/listen[[:space:]]+[0-9]+/ { for (i=1;i<=NF;i++) if ($i=="listen") { gsub(/[^0-9]/,"",$(i+1)); print $(i+1); exit } }' "$NGINX_CONF")"
  fi
  [ -n "$HTTP_PORT" ] || HTTP_PORT="80"
fi

if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  TARGET_INSTANCE="$(ask_with_default "新 M10 实例目录（必须为空/新建，绝不覆盖 M6）" "$TARGET_INSTANCE")"
  BACKUP_DIR="$(ask_with_default "M6 完整冷备份目录" "$BACKUP_DIR")"
fi

TARGET_INSTANCE="$(abs_path "$TARGET_INSTANCE")"
BACKUP_DIR="$(abs_path "$BACKUP_DIR")"
[ "$TARGET_INSTANCE" != "$M6_SOURCE" ] || die "新 M10 实例目录不能与 M6 源目录相同！"
if [ -d "$TARGET_INSTANCE" ] && [ -n "$(ls -A "$TARGET_INSTANCE" 2>/dev/null || true)" ]; then
  die "目标目录非空：$TARGET_INSTANCE（为防误覆写已拒绝，请指定全新目录）"
fi

# 磁盘空间检查（冷备 1 份 + 迁移目标 1 份 ≈ 2.2x M6 实例）
SRC_MB="$(du -sm "$M6_SOURCE" | awk '{print $1}')"
NEED_MB="$((SRC_MB * 2 + 512))"
TARGET_PARENT="$(dirname "$TARGET_INSTANCE")"
mkdir -p "$TARGET_PARENT" 2>/dev/null || true
AVAIL_MB="$(df -Pm "$TARGET_PARENT" | awk 'NR==2 {print $4}')"
info "M6 实例体积：${SRC_MB} MB | 预计总需空间（冷备 + 新实例）：约 ${NEED_MB} MB | 目标分区可用：${AVAIL_MB} MB"
if [ "$AVAIL_MB" -lt "$NEED_MB" ]; then
  die "目标分区可用空间不足（需要约 ${NEED_MB} MB，仅剩 ${AVAIL_MB} MB）！"
fi
ok "磁盘空间充裕（SELinux: ${SELINUX_MODE}）"

# 宿主机伴生服务侦测
OCR_ONLINE=0; EMB_ONLINE=0; LLM_ONLINE=0
port_listening 8118 && OCR_ONLINE=1 || true
port_listening 8082 && EMB_ONLINE=1 || true
port_listening 6069 && LLM_ONLINE=1 || true
info "宿主机伴生服务探测：vLLM(:6069)=$([ $LLM_ONLINE -eq 1 ] && echo '在线' || echo '未监听') | Embedding(:8082)=$([ $EMB_ONLINE -eq 1 ] && echo '在线' || echo '未监听') | PaddleOCR-VL(:8118)=$([ $OCR_ONLINE -eq 1 ] && echo '在线' || echo '未监听')"

# ── 3. 全景只读盘点 + 真实 --dry-run 预演（不停服、0 写入）────────────────────
h1 "全景过目核对单（以下信息均为只读扫描，M6 尚未停服也未改动任何文件）"

DRY_JSON="$(mktemp /tmp/kaiwu-m6-dryrun.XXXXXX.json)"
trap 'rm -f "$DRY_JSON"' EXIT

# 3a. 在新镜像内读取 M6 账号 / 模型 / 凭据 / 插件组合 / Embedding 配置
docker run --rm --user 0:0 \
  -v "${M6_SOURCE}:/src-m6:${RO_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");

const root = "/src-m6";
const readJson = p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null;

const roster = readJson(path.join(root, "instance.json")) || {};
const members = Array.isArray(roster.members) ? roster.members : [];
const comp = readJson("/opt/kaiwu/app/profiles/shared/composition.json") || {};
const pkg = readJson(path.join(root, "profile/package.json")) || {};
const curBundles = pkg?.dsh?.profile?.bundles || [];

// 1. 账号与口令
const legacyPwd = members.filter(m => typeof m.secretHash === "string" && m.secretHash.startsWith("scrypt-legacy$")).length;
const newPwd = members.filter(m => typeof m.secretHash === "string" && m.secretHash.startsWith("scrypt$")).length;
const pending = members.filter(m => !m.secretHash && m.otp);
const disabled = members.filter(m => m.disabled);

console.log("\n[1] 组织与账号口令（共 " + members.length + " 人，组织 ID: " + (roster.id || "未知") + "）");
console.log("    - 角色分布：owner=" + members.filter(m => m.role === "owner").length
  + ", admin=" + members.filter(m => m.role === "admin").length
  + ", member=" + members.filter(m => m.role === "member").length
  + (disabled.length ? ", 已停用=" + disabled.length : ""));
console.log("    - 密码状态：已激活 " + (legacyPwd + newPwd) + " 人（含 Legacy 老哈希 " + legacyPwd + " 人、新版哈希 " + newPwd + " 人）| 待激活 " + pending.length + " 人");
console.log("    - 口令影响：✔ 全部已激活账号原密码直接兼容沿用，无需重设口令！");
console.log("                ⚠ 切换容器后旧登录 Cookie 会失效，在线成员需重新输入原账号密码登录一次。");
for (const m of members) {
  const st = m.disabled ? "已停用" : (!m.secretHash ? "待激活(一次性口令)" : (m.secretHash.startsWith("scrypt-legacy$") ? "正常(Legacy密码兼容)" : "正常"));
  console.log("      * " + m.id + " (" + m.role + ") - " + st);
}

// 2. 模型与凭据与 Embedding
console.log("\n[2] 大模型路由、凭据与检索端点");
const modelsPath = path.join(root, "models.yml");
if (fs.existsSync(modelsPath)) {
  const models = YAML.parse(fs.readFileSync(modelsPath, "utf8")) || {};
  const providers = models.providers || {};
  const defModel = models.defaultModel || models.default || {};
  console.log("    - 默认模型：" + (defModel.provider || "(未设)") + " / " + (defModel.model || "(未设)"));
  for (const [k, v] of Object.entries(providers)) {
    const ms = (v.models || []).map(x => typeof x === "string" ? x : x.id).join(", ");
    const hasCompat = (v.models || []).some(x => x && typeof x === "object" && x.compat);
    console.log("      * " + k + " -> " + (v.baseURL || "(内置)") + " [" + (v.api || "default") + "] 模型: " + (ms || "-") + (hasCompat ? " (含 vLLM compat 完整保留)" : ""));
  }
} else {
  console.log("    - ⚠ 未找到 models.yml");
}
const credsPath = path.join(root, "credentials.yaml");
if (fs.existsSync(credsPath)) {
  const creds = YAML.parse(fs.readFileSync(credsPath, "utf8")) || {};
  const refs = Object.keys(creds.refs || {});
  console.log("    - 组织凭据引用名（密钥值原样保留不打印）：" + (refs.length ? refs.join(", ") : "(无)"));
}
const patchPath = path.join(root, "profile/cordis.patch.yml");
if (fs.existsSync(patchPath)) {
  const rows = YAML.parse(fs.readFileSync(patchPath, "utf8"));
  const kbRow = Array.isArray(rows) ? rows.find(r => r && r.id === "workdsh-knowledge") : null;
  if (kbRow?.config?.embeddingEndpoint) {
    console.log("    - M6 Embedding 端点（将自动提取至 M10 retrieval-config.json）："
      + kbRow.config.embeddingEndpoint + " | 模型=" + (kbRow.config.embeddingModel || "-"));
  } else {
    console.log("    - M6 未配置外部 Embedding（迁移后默认走本地 BM25 检索，可随时在界面配置）");
  }
  if (kbRow?.config?.rerankEndpoint) {
    console.log("    - M6 Rerank 端点（自动保留）：" + kbRow.config.rerankEndpoint + " | 模型=" + (kbRow.config.rerankModel || "-"));
  }
}

// 3. 插件组合 Before -> After 变化
const retiredSet = new Set(comp.retiredBundles || []);
const defaultOffSet = new Set(comp.defaultDisabledBundles || []);
const legacyDisabled = new Set(roster.disabledBundles || []);
const explicitOverrides = roster.bundleOverrides || {};

const catalogNames = Object.keys(comp.catalogPackages || {});
const hitRetired = curBundles.filter(b => retiredSet.has(b));
const thirdParty = curBundles.filter(b =>
  !(comp.officialBundles || []).includes(b) &&
  !(comp.productBundles || []).includes(b) &&
  !catalogNames.includes(b) &&
  !(comp.extraBundles || []).includes(b) &&
  !retiredSet.has(b)
);
const memberBundles = [
  ...(comp.officialBundles || []),
  ...(comp.productBundles || []),
  ...catalogNames,
  ...(comp.extraBundles || []),
];
const switchable = new Set(comp.optionalBundles || []);
const activeAfter = memberBundles.filter(b => {
  if (!switchable.has(b)) return true;
  if (explicitOverrides[b] === "enabled") return true;
  if (explicitOverrides[b] === "disabled" || legacyDisabled.has(b)) return false;
  return !defaultOffSet.has(b);
});

console.log("\n[3] 插件与能力变化（M6 当前 " + curBundles.length + " 个 -> M10 默认生效 " + activeAfter.length + " 个）");
console.log("    - 将彻底移除的已退役包（" + hitRetired.length + " 个）：" + (hitRetired.length ? hitRetired.join(", ") : "(无)"));
console.log("    - 将转为「出厂默认长关」的可选包（" + (comp.defaultDisabledBundles || []).length + " 个，随包保留、管理员可在 /admin 随时启用）：");
console.log("      " + (comp.defaultDisabledBundles || []).join(", "));
console.log("    - 将转为「默认关闭」的可选内置技能/模板套件（2 套）：libtv-video（LibLib.tv 生图/生视频）、changqingyun-presets（常青云 4 技能 + 3 顾问模板）");
if (legacyDisabled.size > 0) {
  const keptOff = [...legacyDisabled].filter(b => switchable.has(b));
  console.log("    - 继承 M6 既有禁用配置（不覆盖）：" + (keptOff.length ? keptOff.join(", ") : "(仅含已退役项)"));
}
if (thirdParty.length > 0) {
  console.log("    - 保留成员自装第三方插件（不动）：" + thirdParty.join(", "));
}
console.log("    - M10 升级后默认活跃组合（" + activeAfter.length + " 个）：" + activeAfter.join(", "));
'

# 3b. 执行真实 migrate-m6-to-m7 --dry-run
info ""
info "正在执行迁移脚本 --dry-run 演练（全只读，不落盘）..."
docker run --rm --user 0:0 \
  -v "${M6_SOURCE}:/src-m6:${RO_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node scripts/migrate-m6-to-m7.mjs \
  --source /src-m6 --target /tmp/dry-target --runtime-root /var/lib/kaiwu-instance --dry-run \
  > "$DRY_JSON"

docker run --rm -i "$IMAGE_TAG" node -e '
const r = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const mb = (r.originalBytes / 1024 / 1024).toFixed(1);
console.log("[4] 数据迁移预演结果（migrate-m6-to-m7 --dry-run）");
console.log("    - 拷贝核心实例文件：" + r.instanceFilesCopied + " 个");
console.log("    - 团队共享资产（原 shared/knowledge -> shared/assets）：" + r.teamAssets + " 篇 | 已索引文档：" + r.indexedDocuments + " 篇");
console.log("    - 成员个人资产（原 workdsh_library -> home/assets）：" + r.myAssets + " 个 | 文本草稿：" + r.draftsMigrated + " 份");
console.log("    - 目录迁移：" + r.foldersMigrated + " 个 | 原件总计：" + mb + " MB | 向量保留：" + r.vectorsMigrated + " 条");
console.log("    - Embedding/Rerank 检索配置自动迁移：" + (r.retrievalConfigMigrated ? "是" : "否（M6 未配置）"));
const wp = r.workspacePathsRepaired || {};
console.log("    - 会话与工作区路径规范化（-> /var/lib/kaiwu-instance）：成员 " + (wp.membersChanged || 0)
  + " 人 | workspace.json " + (wp.workspaceFilesRewritten || 0)
  + " 份 | 会话 " + (wp.sessionsRewritten || 0)
  + " 条 | 异常 " + ((wp.errors || []).length) + " 条");
if ((wp.errors || []).length > 0) {
  console.log("    - ✘ 路径修复告警：");
  for (const e of wp.errors) console.log("      * " + e);
}
const miss = r.missingOriginals || [];
if (miss.length > 0) {
  console.log("    - ⚠ 检测到 " + miss.length + " 篇文档在 M6 中已缺失原件（迁移不报错，会保留元信息与已有分块，原件需后续重传）：");
  for (const m of miss.slice(0, 15)) {
    console.log("      * [" + m.space + "] " + m.name + " (" + m.legacyId + ")");
  }
  if (miss.length > 15) console.log("      ... 其余 " + (miss.length - 15) + " 条见迁移报告");
} else {
  console.log("    - ✔ 原件完整性：0 缺失！");
}
' < "$DRY_JSON"

# 3c. Nginx 与 Legacy 旁路提示
printf '\n'
info "[5] Nginx 80 端口与 Legacy 旁路状态"
if [ -f "$NGINX_CONF" ]; then
  info "    - 检测到现有 nginx.conf：${NGINX_CONF}（对外 HTTP 端口：${HTTP_PORT}）"
  if grep -q "8518" "$NGINX_CONF" 2>/dev/null; then
    ok "    - 检测到其中包含 Legacy 旁路反代（8518），升级会完整保留原 nginx.conf，不动 Legacy！"
  fi
  if grep -qE "^[[:space:]]*listen[[:space:]]+443" "$NGINX_CONF" 2>/dev/null; then
    ok "    - 检测到其中包含 443 HTTPS 配置，升级会完整保留原 nginx.conf！"
  fi
else
  warn "    - 未在 ${DEPLOY_DIR} 检测到 nginx.conf，切流时将自动生成标准 80 端口配置（反代 127.0.0.1:${BACKEND_PORT}）。"
fi
if [ -d "/home/kaiwu" ]; then
  info "    - 检测到 Legacy 老目录 /home/kaiwu：本脚本全程绝不触碰 /home/kaiwu。"
fi

# 3d. 重点风险与形态变化总表
printf '\n%s[6] ⚠️  请重点过目：本次 M6 -> M10 的形态变化与可能感知的影响%s\n' "$C_YELLOW$C_BOLD" "$C_RESET"
info "  1. 【数据零破坏】M6 原目录与 Legacy 目录绝不改动；停掉 M6 后先冷备整份实例与配置到："
info "     ${BACKUP_DIR}"
info "  2. 【新旧形态合并】原侧栏「资料库」+「知识库」合并为统一「资料与知识库（我的 / 团队共享）」，"
info "     表格计算全面升级为隔离 JS + 只读 SQLite，引用编号升级为严格 [1]..[m]。"
info "  3. 【口令与会话】已激活账号原密码全部保留不重签；重启切流后旧登录态失效，大家需重新登录一次；"
info "     停服瞬间正在生成的对话流会中断。"
info "  4. 【下线与默认收起】dsh-mineru / dsh-vision-plugin / dsh-ui-appearance / dsh-playwright-browser /"
info "     auto-review 彻底移除；「数字员工」「应用工作台」「常青云套件」「LibLib.tv」及 8 个社区插件默认收起"
info "     （如客户正在用数字员工或常青云套件，下方可直接选择保持开启，或上线后在 /admin「能力」随时开关）。"
info "  5. 【离线 OCR（M9 新增）】未配置 PaddleOCR-VL 时故障开放不报错；若本机 8118 在线，下方可一键自动接入。"
info "  6. 【秒级回滚】备份目录会自动生成 ROLLBACK.sh，现场如遇任何异常执行一条命令即可 10 秒退回 M6。"

if [ "$DRY_RUN" -eq 1 ]; then
  h1 "--dry-run 预演完成（零写入、未停服）"
  exit 0
fi

# ── 4. 升级前便捷勾选与最终拍板 ───────────────────────────────────────────────
h2 "第 3 步：升级可选项与最终拍板"

if [ -z "$KEEP_EXPERTS" ]; then
  if ask_yn "升级后是否立即保持开启「数字员工（workdsh-plugin-experts）」？（选 N 则按 M10 默认长关）" "n"; then
    KEEP_EXPERTS="y"
  else
    KEEP_EXPERTS="n"
  fi
fi

if [ -z "$KEEP_CQY" ]; then
  if ask_yn "升级后是否立即保持开启「常青云内置业务套件（4 技能 + 3 顾问模板）」？（选 N 则按 M10 默认长关）" "n"; then
    KEEP_CQY="y"
  else
    KEEP_CQY="n"
  fi
fi

if [ "$OCR_ONLINE" -eq 1 ] && [ ! -f "${M6_SOURCE}/ocr.yml" ]; then
  if ask_yn "探测到本机 127.0.0.1:8118（PaddleOCR-VL）在线，是否自动写入 ocr.yml 启用离线 OCR？" "y"; then
    AUTO_OCR="y"
  else
    AUTO_OCR="n"
  fi
else
  AUTO_OCR="n"
fi

printf '\n'
hr
printf '%s  最终执行方案确认（过目无误后输入 YES 开始执行）%s\n' "$C_BOLD" "$C_RESET"
hr
info "  现网部署目录 : ${DEPLOY_DIR}"
info "  M6 只读源    : ${M6_SOURCE}（原目录不动）"
info "  完整冷备目录 : ${BACKUP_DIR}"
info "  新 M10 实例  : ${TARGET_INSTANCE}"
info "  目标镜像     : ${IMAGE_TAG} (${NEW_IMAGE_ID})"
info "  对外入口     : http://127.0.0.1:${HTTP_PORT} -> 127.0.0.1:${BACKEND_PORT}"
info "  预置开启项   : 数字员工=${KEEP_EXPERTS} | 常青云套件=${KEEP_CQY} | 自动接入8118 OCR=${AUTO_OCR}"
[ "$NO_START" -eq 1 ] && warn "  运行模式     : --no-start（仅执行冷备与迁移，不启停现网容器）"
hr

if [ "$ASSUME_YES" -eq 0 ]; then
  printf '\n  %s确认停掉 M6、冷备、迁移并将新实例切上 %s 端口吗？请输入大写 YES 继续（其余任意键取消）: %s' "$C_BOLD$C_YELLOW" "$HTTP_PORT" "$C_RESET"
  IFS= read -r CONFIRM || true
  if [ "$CONFIRM" != "YES" ]; then
    warn "已取消操作，系统未做任何改动。"
    exit 1
  fi
fi

# ── 5. 停掉 M6 并完整冷备份 ───────────────────────────────────────────────────
h2 "第 4 步：停掉 M6 并创建完整冷备与一键回滚脚本"

if [ "$NO_START" -eq 0 ]; then
  if [ -f "${DEPLOY_DIR}/compose.yml" ]; then
    info "正在停止 M6 容器栈（${DEPLOY_DIR}）..."
    (cd "$DEPLOY_DIR" && "${COMPOSE_CMD[@]}" down) || true
  fi
  # 兜底确保旧容器均已停掉
  for cname in "$DETECTED_CONTAINER" "$DETECTED_NGINX_CONTAINER"; do
    [ -n "$cname" ] || continue
    if docker ps --format '{{.Names}}' | grep -qx "$cname"; then
      info "停止残留容器：${cname}"
      docker stop "$cname" >/dev/null || true
    fi
  done
  ok "M6 容器已停止（确保数据落盘静止无写入）。"
else
  info "[--no-start] 跳过停止现网容器。"
fi

mkdir -p "$BACKUP_DIR"
info "正在冷备 M6 配置与完整实例数据到 ${BACKUP_DIR}（约 ${SRC_MB} MB）..."
for f in compose.yml .env nginx.conf; do
  [ -f "${DEPLOY_DIR}/${f}" ] && cp -a "${DEPLOY_DIR}/${f}" "${BACKUP_DIR}/"
done
cp -a "$M6_SOURCE" "${BACKUP_DIR}/m6-instance-snapshot"

# 生成 10 秒一键回滚脚本
cat > "${BACKUP_DIR}/ROLLBACK.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "正在回滚到升级前 M6 状态..."
cd "${DEPLOY_DIR}"
if docker compose version >/dev/null 2>&1; then CMD=(docker compose); else CMD=(docker-compose); fi
"\${CMD[@]}" down || true
[ -f "${BACKUP_DIR}/compose.yml" ] && cp -a "${BACKUP_DIR}/compose.yml" "${DEPLOY_DIR}/compose.yml"
[ -f "${BACKUP_DIR}/.env" ] && cp -a "${BACKUP_DIR}/.env" "${DEPLOY_DIR}/.env"
[ -f "${BACKUP_DIR}/nginx.conf" ] && cp -a "${BACKUP_DIR}/nginx.conf" "${DEPLOY_DIR}/nginx.conf"
"\${CMD[@]}" up -d --force-recreate
echo "✔ 已回滚回原 M6 实例：${M6_SOURCE}（镜像 ${DETECTED_OLD_IMAGE:-kaiwu-praxis-web:0.2.2}）"
docker ps --filter name=kaiwu-
EOF
chmod +x "${BACKUP_DIR}/ROLLBACK.sh"
ok "冷备完成，一键回滚脚本已生成：${BACKUP_DIR}/ROLLBACK.sh"

# ── 6. 执行 M6 -> M10 离线迁移 ────────────────────────────────────────────────
h2 "第 5 步：执行 M6 -> M10 离线迁移"

mkdir -p "$TARGET_INSTANCE"
chown 1000:1000 "$TARGET_INSTANCE"

docker run --rm --user 0:0 \
  -v "${M6_SOURCE}:/src-m6:${RO_MOUNT_OPT}" \
  -v "${TARGET_INSTANCE}:/dst-m10:${RW_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node scripts/migrate-m6-to-m7.mjs \
  --source /src-m6 --target /dst-m10 --runtime-root /var/lib/kaiwu-instance \
  > "${BACKUP_DIR}/migration-m10-stdout.json"

ok "M6 -> M10 数据迁移完成（报告：${TARGET_INSTANCE}/migration-report.json）"

# 应用勾选的可选能力覆写与 OCR 配置
if [ "$KEEP_EXPERTS" = "y" ] || [ "$KEEP_CQY" = "y" ] || [ "$AUTO_OCR" = "y" ]; then
  docker run --rm --user 0:0 \
    -v "${TARGET_INSTANCE}:/dst-m10:${RW_MOUNT_OPT}" \
    -e "KEEP_EXPERTS=${KEEP_EXPERTS}" \
    -e "KEEP_CQY=${KEEP_CQY}" \
    -e "AUTO_OCR=${AUTO_OCR}" \
    "$IMAGE_TAG" \
    node -e '
const fs = require("node:fs");
const path = require("node:path");
const root = "/dst-m10";
const instPath = path.join(root, "instance.json");
const inst = JSON.parse(fs.readFileSync(instPath, "utf8"));
if (process.env.KEEP_EXPERTS === "y") {
  inst.bundleOverrides = { ...(inst.bundleOverrides || {}), "workdsh-plugin-experts": "enabled" };
}
if (process.env.KEEP_CQY === "y") {
  inst.featureOverrides = { ...(inst.featureOverrides || {}), "changqingyun-presets": "enabled" };
}
fs.writeFileSync(instPath, JSON.stringify(inst, null, 2) + "\n");
if (process.env.AUTO_OCR === "y" && !fs.existsSync(path.join(root, "ocr.yml"))) {
  const ocrYaml = [
    "enabled: true",
    "provider: paddleocr-vl",
    "endpoint: http://127.0.0.1:8118",
    "credentialRef: OCR_API_KEY",
    "maxConcurrency: 2",
    "pdfBatchPages: 10",
    "timeoutMs: 180000",
    "allowSelfSignedTls: false",
    "",
  ].join("\n");
  fs.writeFileSync(path.join(root, "ocr.yml"), ocrYaml);
}
console.log("applied_overrides_ok");
'
  ok "已应用你选择的能力开关 / OCR 初始配置。"
fi

# 统一权限给容器 UID/GID 1000
chown -R 1000:1000 "$TARGET_INSTANCE"
chmod 600 "${TARGET_INSTANCE}/credentials.yaml" 2>/dev/null || true
chmod 600 "${TARGET_INSTANCE}/initial-otps.txt" 2>/dev/null || true
ok "目标实例目录属主已统一为 1000:1000。"

if [ "$NO_START" -eq 1 ]; then
  h1 "[--no-start] 演练完成：冷备与迁移均成功，未启停现网服务"
  info "冷备目录：${BACKUP_DIR}"
  info "迁移结果：${TARGET_INSTANCE}"
  exit 0
fi

# ── 7. 切流上 80 端口并自动健康检查 ──────────────────────────────────────────
h2 "第 6 步：更新编排配置并启动 M10 上 ${HTTP_PORT} 端口"

mkdir -p "$DEPLOY_DIR"
if [ ! -f "${DEPLOY_DIR}/compose.yml" ]; then
  cat > "${DEPLOY_DIR}/compose.yml" <<'EOF'
services:
  kaiwu-praxis:
    image: ${KAIWU_WEB_IMAGE:-kaiwu-praxis-web:1.0.0}
    container_name: kaiwu-praxis
    restart: unless-stopped
    network_mode: host
    pids_limit: 1024
    shm_size: 1gb
    ulimits:
      nofile:
        soft: 65535
        hard: 65535
    environment:
      DSH_TELEMETRY_DISABLED: "1"
      KAIWU_BIND: ${KAIWU_BIND:-127.0.0.1}
      KAIWU_PORT: ${KAIWU_PORT:-39077}
      KAIWU_INSTANCE: /var/lib/kaiwu-instance
      KAIWU_EXTRA_ARGS: ${KAIWU_EXTRA_ARGS:-}
    volumes:
      - ${KAIWU_INSTANCE_DIR:-./instance}:/var/lib/kaiwu-instance:Z

  kaiwu-nginx:
    image: ${KAIWU_NGINX_IMAGE:-nginx:stable}
    container_name: kaiwu-nginx
    restart: unless-stopped
    network_mode: host
    depends_on:
      kaiwu-praxis:
        condition: service_healthy
    volumes:
      - ${KAIWU_NGINX_CONF:-./nginx.conf}:/etc/nginx/conf.d/default.conf:ro,Z
EOF
  ok "已生成标准 compose.yml。"
fi

if [ ! -f "$NGINX_CONF" ]; then
  cat > "$NGINX_CONF" <<EOF
map \$http_upgrade \$connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen ${HTTP_PORT};
    server_name _;
    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:${BACKEND_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_request_buffering off;
        proxy_connect_timeout 60s;
        proxy_send_timeout 3600s;
        proxy_read_timeout 3600s;
    }
}
EOF
  ok "已生成标准 ${HTTP_PORT} 端口 nginx.conf。"
fi

# 检查 compose.yml 是否使用了变量；若写死了旧路径或旧镜像则提醒并自动变量化
if ! grep -q 'KAIWU_WEB_IMAGE' "${DEPLOY_DIR}/compose.yml" || ! grep -q 'KAIWU_INSTANCE_DIR' "${DEPLOY_DIR}/compose.yml"; then
  warn "检测到 ${DEPLOY_DIR}/compose.yml 未通过 \${KAIWU_WEB_IMAGE}/\${KAIWU_INSTANCE_DIR} 注入，请确认已指向 ${IMAGE_TAG} 与 ${TARGET_INSTANCE}！"
fi

ENV_FILE="${DEPLOY_DIR}/.env"
upsert_env_var "$ENV_FILE" "KAIWU_WEB_IMAGE" "$IMAGE_TAG"
upsert_env_var "$ENV_FILE" "KAIWU_INSTANCE_DIR" "$TARGET_INSTANCE"
upsert_env_var "$ENV_FILE" "KAIWU_BIND" "127.0.0.1"
upsert_env_var "$ENV_FILE" "KAIWU_PORT" "$BACKEND_PORT"
[ -n "$(read_env_var "$ENV_FILE" "KAIWU_NGINX_IMAGE")" ] || upsert_env_var "$ENV_FILE" "KAIWU_NGINX_IMAGE" "nginx:stable"
[ -n "$(read_env_var "$ENV_FILE" "KAIWU_NGINX_CONF")" ]  || upsert_env_var "$ENV_FILE" "KAIWU_NGINX_CONF" "$NGINX_CONF"

info "正在启动 M10 应用与 Nginx 容器..."
(cd "$DEPLOY_DIR" && "${COMPOSE_CMD[@]}" up -d --force-recreate)

# 轮询健康检查
HEALTHY=0
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/health" >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 2
done
[ "$HEALTHY" -eq 1 ] || die "等待后端 http://127.0.0.1:${BACKEND_PORT}/health 超时！请查 docker logs，如需立即恢复请跑：bash ${BACKUP_DIR}/ROLLBACK.sh"

# 等待 Nginx 反代上 80
NGINX_OK=0
for i in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${HTTP_PORT}/health" >/dev/null 2>&1; then
    NGINX_OK=1
    break
  fi
  sleep 1
done

h1 "✔ M6 -> M10 升级完成并已上线！"
docker ps --filter name=kaiwu- --format 'table {{.Names}}\t{{.ID}}\t{{.Image}}\t{{.Status}}'
printf '\n'

HEALTH_PAYLOAD="$(curl -fsS "http://127.0.0.1:${BACKEND_PORT}/health")"
docker run --rm -e "HEALTH_JSON=${HEALTH_PAYLOAD}" "$IMAGE_TAG" node -e '
const h = JSON.parse(process.env.HEALTH_JSON);
console.log("  ✔ 后端 /health: ok=" + h.ok
  + " | 组织=" + h.organization
  + " | 有效插件=" + h.capabilities.effective.bundles.length + "/" + h.capabilities.totalShippedBundles
  + " | 退役残留=" + (h.capabilities.ignored || []).length);
console.log("  ✔ 当前生效组合：" + h.capabilities.effective.bundles.join(", "));
'

if [ "$NGINX_OK" -eq 1 ]; then
  LOGIN_CODE="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${HTTP_PORT}/login" || true)"
  ok "Nginx ${HTTP_PORT} 端口反代就绪（/health 200，/login ${LOGIN_CODE}）。"
else
  warn "后端 39077 已就绪，但 http://127.0.0.1:${HTTP_PORT}/health 未返 200（若现场为纯 HTTPS 443，请直接用浏览器测 443）。"
fi

printf '\n'
info "  迁移报告 : ${TARGET_INSTANCE}/migration-report.json"
info "  M6 冷备  : ${BACKUP_DIR}"
info "  一键回滚 : bash ${BACKUP_DIR}/ROLLBACK.sh"
info "  后续建议 : 用原管理员密码登录 -> 打开 /admin 核对「能力」「模型」「文档解析 / OCR」页签。"
