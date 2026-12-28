#!/usr/bin/env bash
# ==============================================================================
# kaiwu praxis-neo 备用豪华迁移脚本：Legacy (/home/kaiwu) -> M10 两段直通上 80
#
# 适用场景：
#   现场需要跳过/弃用 M6 数据，直接以最老版 praxis_web（/home/kaiwu/dsh-home + .agents）
#   为准，通过两段确定性串联（Legacy -> M6 中转 -> M10 统一资产空间）直接生成干净可启动的
#   M10 实例并切上 80 端口。
#
# 安全红线：
#   1. 老根 /home/kaiwu 全程只读不动；若现网有 M6 在跑，停服前先完整冷备 M6 并生成 ROLLBACK.sh。
#   2. 拍板前先跑全量 --scan 盘点，把所有会丢失/降级/改口令的项逐条亮明。
#   3. 零宿主机 Node 依赖：全部扫描与两段迁移均在 M10 镜像容器内完成。
#
# 常见用法：
#   bash legacy-to-m10.sh                      # 自动探测 /home/kaiwu + 过目拍板 + 两段直通上 80
#   bash legacy-to-m10.sh --dry-run            # 仅看 Legacy 全景扫描与损益风险清单，不写任何文件
#   bash legacy-to-m10.sh --no-start --yes     # 隔离演练：走默认计划两段迁移到临时目录，不动现网
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"

IMAGE_TAG="kaiwu-praxis-web:1.0.0"
IMAGE_TAR=""
LEGACY_SOURCE=""
LEGACY_AGENTS=""
DEPLOY_DIR=""
TARGET_INSTANCE=""
BACKUP_DIR=""
BACKEND_PORT="39077"
HTTP_PORT="80"
DRY_RUN=0
NO_START=0
ASSUME_YES=0
KEEP_EXPERTS=""
KEEP_CQY=""
AUTO_OCR=""
OFFICIAL_TEMPLATE="gb9704"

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
h1()   { printf '\n'; hr; printf '%s%s%s\n' "$C_BOLD$C_CYAN" "  $*" "$C_RESET"; hr; }
h2()   { printf '\n%s▶ %s%s\n' "$C_BOLD" "$*" "$C_RESET"; }
info() { printf '  %s\n' "$*"; }
ok()   { printf '  %s✔ %s%s\n' "$C_GREEN" "$*" "$C_RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$C_YELLOW" "$*" "$C_RESET"; }
err()  { printf '  %s✘ %s%s\n' "$C_RED" "$*" "$C_RESET" >&2; }
die()  { err "$*"; exit 1; }

usage() {
  cat <<'EOF'
kaiwu praxis-neo 备用豪华迁移脚本：Legacy -> M10 两段直通

用法:
  bash legacy-to-m10.sh [选项]

选项:
  --source <dir>         老版 Legacy DSH_HOME（默认自动探测 /home/kaiwu/dsh-home）
  --agents-home <dir>    老版 ~/.agents 目录（默认自动探测 /home/kaiwu/.agents）
  --deploy-dir <dir>     Docker 编排目录（默认自动探测现网或 /home/kaiwu-neo）
  --target <dir>         新 M10 实例空目录（默认 /home/kaiwu-neo/instance-from-legacy-<时间戳>）
  --backup-dir <dir>     冷备份目录（同时保存 Legacy 冷备与现网 M6 备份）
  --image-tar <file>     M10 镜像压缩包（默认同目录 kaiwu-praxis-web-v1.0.0*.tar.gz）
  --image <tag>          目标 Docker 镜像（默认 kaiwu-praxis-web:1.0.0）
  --port <port>          后端回环端口（默认 39077）
  --http-port <port>     对外 HTTP 端口（默认 80）
  --template <id>        老公文转新版默认模板：gb9704（默认）| gddf-internal
  --dry-run              仅做 Legacy 全景扫描与损益风险提示，不写入不停服
  --no-start             仅执行两段迁移（含冷备），不启停容器也不改 80 端口（用于隔离演练）
  --yes                  非交互自动执行（Legacy 第一段使用默认计划 --yes）
  --enable-experts       预置开启「数字员工（workdsh-plugin-experts）」
  --enable-changqingyun  预置开启「常青云内置业务套件（changqingyun-presets）」
  -h, --help             显示帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --source) LEGACY_SOURCE="$2"; shift 2 ;;
    --agents-home) LEGACY_AGENTS="$2"; shift 2 ;;
    --deploy-dir) DEPLOY_DIR="$2"; shift 2 ;;
    --target) TARGET_INSTANCE="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --image-tar) IMAGE_TAR="$2"; shift 2 ;;
    --image) IMAGE_TAG="$2"; shift 2 ;;
    --port) BACKEND_PORT="$2"; shift 2 ;;
    --http-port) HTTP_PORT="$2"; shift 2 ;;
    --template) OFFICIAL_TEMPLATE="$2"; shift 2 ;;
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
  if [ "$ASSUME_YES" -eq 1 ]; then printf '%s\n' "$def"; return 0; fi
  printf '  %s [%s]: ' "$prompt" "$def" >&2
  IFS= read -r ans || true
  if [ -z "$ans" ]; then printf '%s\n' "$def"; else printf '%s\n' "$ans"; fi
}

ask_yn() {
  local prompt="$1" def="$2" ans=""
  if [ "$ASSUME_YES" -eq 1 ]; then [ "$def" = "y" ] && return 0 || return 1; fi
  local hint="[y/N]"; [ "$def" = "y" ] && hint="[Y/n]"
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

# ── 前置检查 ──────────────────────────────────────────────────────────────────
h1 "kaiwu praxis-neo 备用豪华向导：Legacy -> M10 两段直通（冷备 -> 交互迁移 -> 合并 -> 上 80）"

command -v docker >/dev/null 2>&1 || die "未检测到 docker 命令。"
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
command -v getenforce >/dev/null 2>&1 && SELINUX_MODE="$(getenforce 2>/dev/null || echo Disabled)"
RO_MOUNT_OPT="ro"
RW_MOUNT_OPT="Z"
[ "$SELINUX_MODE" = "Enforcing" ] && RO_MOUNT_OPT="ro,z"

# ── 1. 校验与加载 M10 镜像 ────────────────────────────────────────────────────
h2 "第 1 步：核验并准备 M10 Docker 镜像"

if [ -z "$IMAGE_TAR" ]; then
  for cand in \
    "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0-m10-linux-x64.tar.gz \
    "${SCRIPT_DIR}"/kaiwu-praxis-web-v1.0.0*.tar.gz \
    "${SCRIPT_DIR}"/kaiwu-praxis-web*.tar.gz; do
    if [ -f "$cand" ]; then IMAGE_TAR="$cand"; break; fi
  done
fi

if [ -n "$IMAGE_TAR" ]; then
  IMAGE_TAR="$(abs_path "$IMAGE_TAR")"
  [ -f "$IMAGE_TAR" ] || die "镜像包不存在：$IMAGE_TAR"
  info "镜像压缩包：$IMAGE_TAR ($(du -h "$IMAGE_TAR" | awk '{print $1}'))"
  if [ -f "${IMAGE_TAR}.sha256" ]; then
    (cd "$(dirname "$IMAGE_TAR")" && sha256sum -c "$(basename "${IMAGE_TAR}.sha256")") \
      || die "SHA-256 校验失败，已中止。"
    ok "SHA-256 校验通过！"
  fi
  info "正在加载 Docker 镜像..."
  docker load -i "$IMAGE_TAR"
fi

docker image inspect "$IMAGE_TAG" >/dev/null 2>&1 || die "本地 Docker 缺少镜像 ${IMAGE_TAG}。"
NEW_IMAGE_ID="$(docker image inspect --format '{{.Id}}' "$IMAGE_TAG" | sed 's/sha256://;s/\(............\).*/\1/')"
ok "目标镜像就绪：${IMAGE_TAG}（ID: ${NEW_IMAGE_ID}）"

# ── 2. 自动侦测 Legacy 与现网 M6 状态 ─────────────────────────────────────────
h2 "第 2 步：自动侦测 Legacy 老目录与现网容器"

[ -n "$LEGACY_SOURCE" ] || LEGACY_SOURCE="/home/kaiwu/dsh-home"
if [ -z "$LEGACY_AGENTS" ]; then
  if [ -d "/home/kaiwu/.agents" ]; then LEGACY_AGENTS="/home/kaiwu/.agents"
  elif [ -d "/root/.agents" ]; then LEGACY_AGENTS="/root/.agents"
  fi
fi

DETECTED_CONTAINER=""
DETECTED_OLD_IMAGE=""
DETECTED_COMPOSE_DIR=""
DETECTED_MOUNT_SRC=""
DETECTED_NGINX_CONTAINER=""

for c in $(docker ps -a --format '{{.Names}}' | grep -E '^kaiwu-praxis$' || true) \
         $(docker ps -a --format '{{.Names}} {{.Image}}' | awk '/kaiwu-praxis-web/{print $1}'); do
  [ -n "$c" ] || continue
  DETECTED_CONTAINER="$c"
  break
done

if [ -n "$DETECTED_CONTAINER" ]; then
  DETECTED_OLD_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  DETECTED_COMPOSE_DIR="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  DETECTED_MOUNT_SRC="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/kaiwu-instance"}}{{.Source}}{{end}}{{end}}' "$DETECTED_CONTAINER" 2>/dev/null || true)"
  warn "检测到本机已有运行/存在的容器：${DETECTED_CONTAINER}（${DETECTED_OLD_IMAGE}，挂载 ${DETECTED_MOUNT_SRC:-未知}）"
  warn "⚠ 请特别注意：从 Legacy 重迁不会包含现网 M6 上线后新产生的会话/文件！（停服前会完整冷备现网 M6）"
fi

for nc in $(docker ps -a --format '{{.Names}}' | grep -E '^kaiwu-nginx' || true); do
  DETECTED_NGINX_CONTAINER="$nc"
  break
done

if [ -z "$DEPLOY_DIR" ]; then
  if [ -n "$DETECTED_COMPOSE_DIR" ] && [ -d "$DETECTED_COMPOSE_DIR" ]; then DEPLOY_DIR="$DETECTED_COMPOSE_DIR"
  elif [ -f "/home/kaiwu-neo/compose.yml" ]; then DEPLOY_DIR="/home/kaiwu-neo"
  else DEPLOY_DIR="/home/kaiwu-neo"
  fi
fi

if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  info "请核对路径（回车采用自动侦测值）："
  LEGACY_SOURCE="$(ask_with_default "Legacy 老版 DSH_HOME（全程只读不动）" "$LEGACY_SOURCE")"
  LEGACY_AGENTS="$(ask_with_default "Legacy 老版 .agents 目录（无则留空）" "${LEGACY_AGENTS:-}")"
  DEPLOY_DIR="$(ask_with_default "Docker 编排目录（上 80 端口用）" "$DEPLOY_DIR")"
fi

LEGACY_SOURCE="$(abs_path "$LEGACY_SOURCE")"
[ -d "$LEGACY_SOURCE" ] || die "Legacy DSH_HOME 目录不存在：$LEGACY_SOURCE"
if [ -n "$LEGACY_AGENTS" ] && [ ! -d "$LEGACY_AGENTS" ]; then
  warn "指定的 .agents 目录不存在（${LEGACY_AGENTS}），将忽略。"
  LEGACY_AGENTS=""
fi
[ -n "$LEGACY_AGENTS" ] && LEGACY_AGENTS="$(abs_path "$LEGACY_AGENTS")"
DEPLOY_DIR="$(abs_path "$DEPLOY_DIR")"

[ -n "$TARGET_INSTANCE" ] || TARGET_INSTANCE="${DEPLOY_DIR}/instance-from-legacy-${TS}"
[ -n "$BACKUP_DIR" ]      || BACKUP_DIR="${DEPLOY_DIR}/backups/legacy-to-m10-${TS}"

if [ "$DRY_RUN" -eq 0 ] && [ "$ASSUME_YES" -eq 0 ]; then
  TARGET_INSTANCE="$(ask_with_default "新 M10 实例目录（必须为空/新建）" "$TARGET_INSTANCE")"
  BACKUP_DIR="$(ask_with_default "冷备份目录（存放 Legacy 与现网冷备）" "$BACKUP_DIR")"
fi

TARGET_INSTANCE="$(abs_path "$TARGET_INSTANCE")"
BACKUP_DIR="$(abs_path "$BACKUP_DIR")"
if [ -d "$TARGET_INSTANCE" ] && [ -n "$(ls -A "$TARGET_INSTANCE" 2>/dev/null || true)" ]; then
  die "目标目录非空：$TARGET_INSTANCE（为防误覆写已拒绝）"
fi

# 磁盘空间检查（Legacy 冷备 + 中转 + 最终 M10 ≈ 3x）
LEG_MB="$(du -sm "$LEGACY_SOURCE" | awk '{print $1}')"
NEED_MB="$((LEG_MB * 3 + 512))"
mkdir -p "$(dirname "$TARGET_INSTANCE")" 2>/dev/null || true
AVAIL_MB="$(df -Pm "$(dirname "$TARGET_INSTANCE")" | awk 'NR==2 {print $4}')"
info "Legacy DSH_HOME 体积：${LEG_MB} MB | 预计峰值所需空间（冷备 + 中转 + 目标）：约 ${NEED_MB} MB | 可用：${AVAIL_MB} MB"
[ "$AVAIL_MB" -ge "$NEED_MB" ] || die "可用磁盘空间不足（需要约 ${NEED_MB} MB，仅剩 ${AVAIL_MB} MB）！"
ok "磁盘空间充裕（SELinux: ${SELINUX_MODE}）"

OCR_ONLINE=0
port_listening 8118 && OCR_ONLINE=1 || true

# ── 3. 全景只读扫描（migrate-legacy-web --scan）───────────────────────────────
h1 "Legacy 全景扫描与损益/口令变化核对单（纯只读，未动任何文件）"

SCAN_MOUNTS=(-v "${LEGACY_SOURCE}:/src-legacy:${RO_MOUNT_OPT}")
SCAN_ARGS=(--source /src-legacy --target /tmp/scan-noop --scan)
if [ -n "$LEGACY_AGENTS" ]; then
  SCAN_MOUNTS+=(-v "${LEGACY_AGENTS}:/src-agents:${RO_MOUNT_OPT}")
  SCAN_ARGS+=(--agents-home /src-agents)
fi

docker run --rm --user 0:0 \
  "${SCAN_MOUNTS[@]}" \
  "$IMAGE_TAG" \
  node scripts/migrate-legacy-web.mjs "${SCAN_ARGS[@]}"

printf '\n%s⚠️  请重点过目：Legacy -> M10 形态变化、可能丢失项与口令变动清单%s\n' "$C_YELLOW$C_BOLD" "$C_RESET"
info "  1. 【账号与口令变化】"
info "     - 账号 ID 自动转小写（老中文显示名仅留档在迁移报告对照表，登录请用账号 ID）；"
info "     - ✔ 已激活账号原密码（scrypt-N32768-r8-p1）直接兼容沿用，无需改密；"
info "     - ⚠ 原未激活（mustChangeSecret）账号将【重签新的一次性口令】写入 initial-otps.txt，旧一次性口令作废！"
info "     - ⚠ 所有旧登录态与旧 ocr-mcp 令牌作废，切换后全员需重新登录一次。"
info "  2. 【公文写作降级与保留（有部分丢弃）】"
info "     - ✔ 每篇公文最新草稿自动转为新版结构化公文，同时导出原始 .md 到成员 documents/历史公文归档/；"
info "     - ✘ 不迁移：老提纲编辑态、多轮历史修订链、草稿内旧知识库引用绑定、表单草稿快照、旧检查报告与任务日志。"
info "  3. 【知识库与资料库合并 + 权限拍板】"
info "     - 第一段交互向导会让你对「个人知识库（scope=personal）」与「已删账号的孤儿库/孤儿会话」逐项拍板；"
info "     - 第二段自动合体为 M7/M10 统一「资料与知识库（我的 / 团队共享）」，保留原件、目录、分块与向量，"
info "       并将老 Embedding/Rerank 端点提取进 shared/assets/index/retrieval-config.json。"
info "  4. 【已下线插件抢救导出】"
info "     - workdsh_office / workdsh_ocr_results 已下线，如有历史成果自动抢救导出至成员 documents/历史数据导出/；"
info "     - 旧 workdsh-ocr 引擎配置与任务队列不迁（M9 改在 /admin「文档解析 / OCR」对接 PaddleOCR-VL）。"
info "  5. 【M10 组合瘦身与出厂长关】"
info "     - 桌面/浏览器自动化、dsh-ui-appearance、dsh-playwright-browser、dsh-mineru、dsh-vision-plugin 等彻底清除；"
info "     - 「数字员工」「应用工作台」「常青云套件」「LibLib.tv」及 8 个社区插件默认长关（下方可勾选预置开启）。"
if [ -n "$DETECTED_CONTAINER" ]; then
  warn "  6. 【现网 M6 增量提示】检测到现网已有 ${DETECTED_CONTAINER}；若继续从 Legacy 重迁，"
  warn "     现网 M6 上线后新产生的会话与文件不会被并入（停服前会先完整冷备 M6 并生成 ROLLBACK.sh）。"
fi

if [ "$DRY_RUN" -eq 1 ]; then
  h1 "--dry-run 扫描完成（零写入、未停服）"
  exit 0
fi

# ── 4. 可选项与最终拍板 ───────────────────────────────────────────────────────
h2 "第 3 步：M10 可选项与最终拍板"

if [ -z "$KEEP_EXPERTS" ]; then
  if ask_yn "迁移后是否立即开启「数字员工（workdsh-plugin-experts）」？（选 N 则按 M10 默认长关）" "n"; then
    KEEP_EXPERTS="y"
  else
    KEEP_EXPERTS="n"
  fi
fi

if [ -z "$KEEP_CQY" ]; then
  if ask_yn "迁移后是否立即开启「常青云内置业务套件（4 技能 + 3 顾问模板）」？（选 N 则按 M10 默认长关）" "n"; then
    KEEP_CQY="y"
  else
    KEEP_CQY="n"
  fi
fi

if [ "$OCR_ONLINE" -eq 1 ]; then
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
printf '%s  最终执行方案确认（过目无误后输入 YES 进入两段迁移）%s\n' "$C_BOLD" "$C_RESET"
hr
info "  Legacy 只读源 : ${LEGACY_SOURCE}（.agents: ${LEGACY_AGENTS:-无}）"
info "  冷备份目录    : ${BACKUP_DIR}"
info "  最终 M10 目录 : ${TARGET_INSTANCE}"
info "  部署编排目录  : ${DEPLOY_DIR}（切上 ${HTTP_PORT} 端口 -> 127.0.0.1:${BACKEND_PORT}）"
info "  公文默认模板  : ${OFFICIAL_TEMPLATE}"
info "  M10 预置开启  : 数字员工=${KEEP_EXPERTS} | 常青云套件=${KEEP_CQY} | 8118 OCR=${AUTO_OCR}"
[ "$NO_START" -eq 1 ] && warn "  运行模式      : --no-start（仅两段迁移与冷备，不启停现网容器）"
hr

if [ "$ASSUME_YES" -eq 0 ]; then
  printf '\n  %s确认启动 Legacy -> M10 两段迁移并切上 %s 端口吗？请输入大写 YES 继续: %s' "$C_BOLD$C_YELLOW" "$HTTP_PORT" "$C_RESET"
  IFS= read -r CONFIRM || true
  if [ "$CONFIRM" != "YES" ]; then
    warn "已取消操作，系统未做任何改动。"
    exit 1
  fi
fi

# ── 5. 停现网 M6（如有）并保留冷备与回滚脚本 ──────────────────────────────────
mkdir -p "$BACKUP_DIR"

if [ "$NO_START" -eq 0 ] && [ -n "$DETECTED_CONTAINER" ]; then
  h2 "第 4 步：停止现网容器并完整冷备现网 M6"
  if [ -f "${DEPLOY_DIR}/compose.yml" ]; then
    (cd "$DEPLOY_DIR" && "${COMPOSE_CMD[@]}" down) || true
  fi
  for cname in "$DETECTED_CONTAINER" "$DETECTED_NGINX_CONTAINER"; do
    [ -n "$cname" ] || continue
    docker ps --format '{{.Names}}' | grep -qx "$cname" && docker stop "$cname" >/dev/null || true
  done
  mkdir -p "${BACKUP_DIR}/previous-m6"
  for f in compose.yml .env nginx.conf; do
    [ -f "${DEPLOY_DIR}/${f}" ] && cp -a "${DEPLOY_DIR}/${f}" "${BACKUP_DIR}/previous-m6/"
  done
  if [ -n "$DETECTED_MOUNT_SRC" ] && [ -d "$DETECTED_MOUNT_SRC" ]; then
    info "正在冷备原现网实例 ${DETECTED_MOUNT_SRC} ..."
    cp -a "$DETECTED_MOUNT_SRC" "${BACKUP_DIR}/previous-m6/instance-snapshot"
  fi
  cat > "${BACKUP_DIR}/ROLLBACK.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
cd "${DEPLOY_DIR}"
if docker compose version >/dev/null 2>&1; then CMD=(docker compose); else CMD=(docker-compose); fi
"\${CMD[@]}" down || true
[ -f "${BACKUP_DIR}/previous-m6/compose.yml" ] && cp -a "${BACKUP_DIR}/previous-m6/compose.yml" "${DEPLOY_DIR}/compose.yml"
[ -f "${BACKUP_DIR}/previous-m6/.env" ] && cp -a "${BACKUP_DIR}/previous-m6/.env" "${DEPLOY_DIR}/.env"
[ -f "${BACKUP_DIR}/previous-m6/nginx.conf" ] && cp -a "${BACKUP_DIR}/previous-m6/nginx.conf" "${DEPLOY_DIR}/nginx.conf"
"\${CMD[@]}" up -d --force-recreate
echo "✔ 已回滚回迁移前现网容器配置"
docker ps --filter name=kaiwu-
EOF
  chmod +x "${BACKUP_DIR}/ROLLBACK.sh"
  ok "现网已停止并完成冷备（一键回滚：${BACKUP_DIR}/ROLLBACK.sh）"
fi

# ── 6. 第一段迁移：Legacy -> M6 临时中转（含冷备 + 交互向导）───────────────────
h2 "第 5 步（阶段 1/2）：Legacy 冷备 + 交互向导迁移至中转目录"

STAGING_DIR="${TARGET_INSTANCE}.m6-staging"
rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR" "${BACKUP_DIR}/legacy-cold"

STAGE1_MOUNTS=(
  -v "${LEGACY_SOURCE}:/src-legacy:${RO_MOUNT_OPT}"
  -v "${STAGING_DIR}:/dst-stage1:${RW_MOUNT_OPT}"
  -v "${BACKUP_DIR}/legacy-cold:/dst-backup:${RW_MOUNT_OPT}"
)
STAGE1_ARGS=(
  --source /src-legacy
  --target /dst-stage1
  --backup-dir /dst-backup
  --official-doc-template "$OFFICIAL_TEMPLATE"
  --installation /opt/kaiwu/workdsh-runtime/profiles/kaiwu
)
if [ -n "$LEGACY_AGENTS" ]; then
  STAGE1_MOUNTS+=(-v "${LEGACY_AGENTS}:/src-agents:${RO_MOUNT_OPT}")
  STAGE1_ARGS+=(--agents-home /src-agents)
fi

DOCKER_TTY_ARGS=()
if [ "$ASSUME_YES" -eq 1 ]; then
  STAGE1_ARGS+=(--yes)
else
  DOCKER_TTY_ARGS=(-it)
fi

docker run --rm "${DOCKER_TTY_ARGS[@]}" --user 0:0 \
  "${STAGE1_MOUNTS[@]}" \
  "$IMAGE_TAG" \
  node scripts/migrate-legacy-web.mjs "${STAGE1_ARGS[@]}"

ok "阶段 1/2 完成（Legacy 冷备与 migration-plan.json 位于 ${BACKUP_DIR}/legacy-cold）。"

# ── 7. 第二段迁移：中转 -> 最终 M10 统一资产空间 ──────────────────────────────
h2 "第 6 步（阶段 2/2）：升级为 M10 统一资产空间并规范化容器运行路径"

mkdir -p "$TARGET_INSTANCE"
chown 1000:1000 "$TARGET_INSTANCE"

docker run --rm --user 0:0 \
  -v "${STAGING_DIR}:/src-stage1:${RO_MOUNT_OPT}" \
  -v "${TARGET_INSTANCE}:/dst-final:${RW_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node scripts/migrate-m6-to-m7.mjs \
  --source /src-stage1 --target /dst-final --runtime-root /var/lib/kaiwu-instance \
  > "${BACKUP_DIR}/migration-m10-stdout.json"

# 保留第一段人类可读的 Legacy 迁移报告（含账号中文名对照与降级明细）
if [ -f "${STAGING_DIR}/migration-report.md" ]; then
  cp -a "${STAGING_DIR}/migration-report.md" "${TARGET_INSTANCE}/migration-report-legacy.md"
fi

# 清理中转目录（Legacy 冷备在 BACKUP_DIR/legacy-cold 中完整保留）
rm -rf "$STAGING_DIR"

# 清理阶段 1 遗留的 dsh-mineru 禁用项 + 应用勾选的能力与 OCR
docker run --rm --user 0:0 \
  -v "${TARGET_INSTANCE}:/dst-final:${RW_MOUNT_OPT}" \
  -e "KEEP_EXPERTS=${KEEP_EXPERTS}" \
  -e "KEEP_CQY=${KEEP_CQY}" \
  -e "AUTO_OCR=${AUTO_OCR}" \
  "$IMAGE_TAG" \
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const root = "/dst-final";
const instPath = path.join(root, "instance.json");
const inst = JSON.parse(fs.readFileSync(instPath, "utf8"));
if (Array.isArray(inst.disabledBundles)) {
  inst.disabledBundles = inst.disabledBundles.filter(b => b !== "dsh-mineru");
  if (inst.disabledBundles.length === 0) delete inst.disabledBundles;
}
if (process.env.KEEP_EXPERTS === "y") {
  inst.bundleOverrides = { ...(inst.bundleOverrides || {}), "workdsh-plugin-experts": "enabled" };
}
if (process.env.KEEP_CQY === "y") {
  inst.featureOverrides = { ...(inst.featureOverrides || {}), "changqingyun-presets": "enabled" };
}
fs.writeFileSync(instPath, JSON.stringify(inst, null, 2) + "\n");
if (process.env.AUTO_OCR === "y" && !fs.existsSync(path.join(root, "ocr.yml"))) {
  fs.writeFileSync(path.join(root, "ocr.yml"), [
    "enabled: true",
    "provider: paddleocr-vl",
    "endpoint: http://127.0.0.1:8118",
    "credentialRef: OCR_API_KEY",
    "maxConcurrency: 2",
    "pdfBatchPages: 10",
    "timeoutMs: 180000",
    "allowSelfSignedTls: false",
    "",
  ].join("\n"));
}
'

chown -R 1000:1000 "$TARGET_INSTANCE"
chmod 600 "${TARGET_INSTANCE}/credentials.yaml" 2>/dev/null || true
chmod 600 "${TARGET_INSTANCE}/initial-otps.txt" 2>/dev/null || true
ok "阶段 2/2 完成，最终 M10 实例已生成并统一属主为 1000:1000。"

if [ "$NO_START" -eq 1 ]; then
  h1 "[--no-start] Legacy -> M10 两段演练完成，未启停现网服务"
  info "冷备目录     : ${BACKUP_DIR}"
  info "M10 实例目录 : ${TARGET_INSTANCE}"
  info "Legacy 报告  : ${TARGET_INSTANCE}/migration-report-legacy.md"
  info "M10 报告     : ${TARGET_INSTANCE}/migration-report.json"
  exit 0
fi

# ── 8. 上 80 端口启动并自检 ──────────────────────────────────────────────────
h2 "第 7 步：启动 M10 新实例上 ${HTTP_PORT} 端口并验证"

mkdir -p "$DEPLOY_DIR"
NGINX_CONF="${DEPLOY_DIR}/nginx.conf"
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
fi

ENV_FILE="${DEPLOY_DIR}/.env"
upsert_env_var "$ENV_FILE" "KAIWU_WEB_IMAGE" "$IMAGE_TAG"
upsert_env_var "$ENV_FILE" "KAIWU_INSTANCE_DIR" "$TARGET_INSTANCE"
upsert_env_var "$ENV_FILE" "KAIWU_BIND" "127.0.0.1"
upsert_env_var "$ENV_FILE" "KAIWU_PORT" "$BACKEND_PORT"
[ -n "$(read_env_var "$ENV_FILE" "KAIWU_NGINX_IMAGE")" ] || upsert_env_var "$ENV_FILE" "KAIWU_NGINX_IMAGE" "nginx:stable"
[ -n "$(read_env_var "$ENV_FILE" "KAIWU_NGINX_CONF")" ]  || upsert_env_var "$ENV_FILE" "KAIWU_NGINX_CONF" "$NGINX_CONF"

(cd "$DEPLOY_DIR" && "${COMPOSE_CMD[@]}" up -d --force-recreate)

HEALTHY=0
for i in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${BACKEND_PORT}/health" >/dev/null 2>&1; then HEALTHY=1; break; fi
  sleep 2
done
[ "$HEALTHY" -eq 1 ] || die "等待 http://127.0.0.1:${BACKEND_PORT}/health 超时！请排查 docker logs。"

h1 "✔ Legacy -> M10 两段迁移完成并已上 ${HTTP_PORT} 端口！"
docker ps --filter name=kaiwu- --format 'table {{.Names}}\t{{.ID}}\t{{.Image}}\t{{.Status}}'
printf '\n'
info "  Legacy 报告  : ${TARGET_INSTANCE}/migration-report-legacy.md"
info "  M10 报告     : ${TARGET_INSTANCE}/migration-report.json"
info "  冷备份目录   : ${BACKUP_DIR}"
if [ -f "${TARGET_INSTANCE}/initial-otps.txt" ]; then
  warn "  ⚠ 存在未激活账号重签的一次性口令，请查看：${TARGET_INSTANCE}/initial-otps.txt"
fi
[ -f "${BACKUP_DIR}/ROLLBACK.sh" ] && info "  一键回滚     : bash ${BACKUP_DIR}/ROLLBACK.sh"
