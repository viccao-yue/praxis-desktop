#!/usr/bin/env bash
# ==============================================================================
# kaiwu praxis-neo Docker 一键部署、迁移与日常运维脚本（Linux x86_64）
#
# 特性：
#   - 不需要在宿主机手动创建 kaiwu OS 用户（容器内自建 UID/GID 1000）
#   - 不依赖也不写入 /home 目录（默认把实例数据与备份留在当前部署目录 ./data/）
#   - 兼容 Docker Compose v2 (`docker compose`) 与 v1 (`docker-compose`)
#
# 常见用法：
#   ./deploy.sh                                # 一键全新部署并启动（默认 80 端口反代）
#   ./deploy.sh --http-port 8080               # 一键部署到指定 HTTP 端口
#   ./deploy.sh --no-nginx                     # 仅启后端 (127.0.0.1:39077)，接外部已有网关
#   ./deploy.sh migrate --source /path/to/dsh-home [--agents-home /path/to/.agents]
#                                              # 从老版 praxis_web 离线交互迁移（须先于启动新服）
#   ./deploy.sh start | stop | restart | down  # 日常启停 / 重启 / 移除容器（不删数据）
#   ./deploy.sh status | logs                  # 查看健康状态与实时日志
#   ./deploy.sh rotate-owner                   # 重签 owner 一次性口令
#   ./deploy.sh upgrade [new-image.tar.gz]     # 导入新版镜像并滚动升级
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env"
COMPOSE_FILE="${SCRIPT_DIR}/compose.yml"
NGINX_EXAMPLE="${SCRIPT_DIR}/nginx.conf.example"
DEFAULT_NGINX_CONF="${SCRIPT_DIR}/nginx.conf"
DEFAULT_INSTANCE_DIR="${SCRIPT_DIR}/data/instance"
DEFAULT_BACKUPS_DIR="${SCRIPT_DIR}/data/backups"

say()  { printf '%s\n' "$*"; }
warn() { printf '[警告] %s\n' "$*" >&2; }
die()  { printf '[错误] %s\n' "$*" >&2; exit 1; }

abs_path() {
  local target="$1"
  if [ -d "$target" ]; then
    (cd "$target" && pwd)
  elif [ -f "$target" ]; then
    printf '%s/%s\n' "$(cd "$(dirname "$target")" && pwd)" "$(basename "$target")"
  else
    local dir base
    dir="$(dirname "$target")"
    base="$(basename "$target")"
    if [ -d "$dir" ]; then
      printf '%s/%s\n' "$(cd "$dir" && pwd)" "$base"
    else
      case "$target" in
        /*) printf '%s\n' "$target" ;;
        *) printf '%s/%s\n' "$(pwd)" "$target" ;;
      esac
    fi
  fi
}

load_env_file() {
  [ -f "$ENV_FILE" ] || return 0
  local line key val
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    val="${line#*=}"
    val="${val%$'\r'}"
    case "$val" in
      \"*\") val="${val#\"}"; val="${val%\"}" ;;
      \'*\') val="${val#\'}"; val="${val%\'}" ;;
    esac
    export "${key}=${val}"
  done < "$ENV_FILE"
}

init_defaults() {
  load_env_file
  KAIWU_WEB_IMAGE="${KAIWU_WEB_IMAGE:-kaiwu-praxis-web:latest}"
  KAIWU_NGINX_IMAGE="${KAIWU_NGINX_IMAGE:-nginx:stable}"
  KAIWU_INSTANCE_DIR="${KAIWU_INSTANCE_DIR:-$DEFAULT_INSTANCE_DIR}"
  KAIWU_BACKUPS_DIR="${KAIWU_BACKUPS_DIR:-$DEFAULT_BACKUPS_DIR}"
  KAIWU_NGINX_CONF="${KAIWU_NGINX_CONF:-$DEFAULT_NGINX_CONF}"
  KAIWU_BIND="${KAIWU_BIND:-127.0.0.1}"
  KAIWU_PORT="${KAIWU_PORT:-39077}"
  KAIWU_HTTP_PORT="${KAIWU_HTTP_PORT:-80}"
  KAIWU_NO_NGINX="${KAIWU_NO_NGINX:-0}"
  KAIWU_EXTRA_ARGS="${KAIWU_EXTRA_ARGS:-}"
}

write_env_file() {
  cat > "$ENV_FILE" <<EOF
# 由 deploy.sh 自动维护；可按需修改后执行 ./deploy.sh restart
KAIWU_WEB_IMAGE=${KAIWU_WEB_IMAGE}
KAIWU_NGINX_IMAGE=${KAIWU_NGINX_IMAGE}
KAIWU_INSTANCE_DIR=${KAIWU_INSTANCE_DIR}
KAIWU_BACKUPS_DIR=${KAIWU_BACKUPS_DIR}
KAIWU_NGINX_CONF=${KAIWU_NGINX_CONF}
KAIWU_BIND=${KAIWU_BIND}
KAIWU_PORT=${KAIWU_PORT}
KAIWU_HTTP_PORT=${KAIWU_HTTP_PORT}
KAIWU_NO_NGINX=${KAIWU_NO_NGINX}
KAIWU_EXTRA_ARGS=${KAIWU_EXTRA_ARGS}
EOF
}

COMPOSE_MODE=""
require_docker() {
  if [ "${KAIWU_ALLOW_FOREIGN_ARCH:-0}" != "1" ]; then
    local arch
    arch="$(uname -m)"
    case "$arch" in
      x86_64|amd64) ;;
      *) die "当前 CPU 架构为 ${arch}；离线镜像为 Linux x86_64 构建，请确认在 x86_64（如海光/Intel/AMD）宿主机运行，或设 KAIWU_ALLOW_FOREIGN_ARCH=1 跳过检查。" ;;
    esac
  fi
  command -v docker >/dev/null 2>&1 || die "未找到 docker 命令，请先在服务器安装 Docker。"
  docker info >/dev/null 2>&1 || die "无法连接 Docker 守护进程（请确认 docker 服务已启动，或使用 root / sudo 执行本脚本）。"
  if docker compose version >/dev/null 2>&1; then
    COMPOSE_MODE="v2"
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE_MODE="v1"
  else
    die "未找到 docker compose 或 docker-compose，请先安装 Docker Compose。"
  fi
  [ -f "$COMPOSE_FILE" ] || die "缺少编排文件：${COMPOSE_FILE}"
}

compose() {
  (
    cd "$SCRIPT_DIR"
    export KAIWU_WEB_IMAGE KAIWU_NGINX_IMAGE KAIWU_INSTANCE_DIR KAIWU_NGINX_CONF KAIWU_BIND KAIWU_PORT KAIWU_EXTRA_ARGS
    if [ "$COMPOSE_MODE" = "v2" ]; then
      docker compose -f "$COMPOSE_FILE" "$@"
    else
      docker-compose -f "$COMPOSE_FILE" "$@"
    fi
  )
}

verify_file_checksum() {
  local target_path="$1"
  local sumfile="${SCRIPT_DIR}/SHA256SUMS"
  [ -f "$sumfile" ] || return 0
  command -v sha256sum >/dev/null 2>&1 || return 0
  local base expected actual
  base="$(basename "$target_path")"
  # 仅当目标文件就在 SCRIPT_DIR 下且被登记在 SHA256SUMS 时校验
  [ "$(abs_path "$(dirname "$target_path")")" = "$SCRIPT_DIR" ] || return 0
  expected="$(awk -v f="$base" '$2 == f || $2 == ("./" f) { print $1; exit }' "$sumfile")"
  [ -n "$expected" ] || return 0
  say "校验文件 SHA256: ${base} ..."
  actual="$(sha256sum "$target_path" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || die "SHA256 校验失败：${base}（期望 ${expected}，实际 ${actual}）"
}

find_web_tarball() {
  local found=""
  local f
  for f in "${SCRIPT_DIR}"/kaiwu-praxis-web-*.tar.gz "${SCRIPT_DIR}"/kaiwu-praxis-web-*.tar; do
    [ -f "$f" ] || continue
    found="$f"
  done
  printf '%s' "$found"
}

find_nginx_tarball() {
  local found=""
  local f
  for f in "${SCRIPT_DIR}"/kaiwu-nginx-*.tar.gz "${SCRIPT_DIR}"/kaiwu-nginx-*.tar; do
    [ -f "$f" ] || continue
    found="$f"
  done
  printf '%s' "$found"
}

load_tarball() {
  local tarball="$1"
  [ -f "$tarball" ] || die "找不到镜像包：${tarball}"
  verify_file_checksum "$tarball"
  say "导入镜像包：$(basename "$tarball") ..."
  docker load -i "$tarball"
}

pick_loaded_tag() {
  local load_output="$1"
  local fallback="$2"
  local versioned="" first="" line tag
  while IFS= read -r line; do
    case "$line" in
      *"Loaded image: "*)
        tag="${line#*Loaded image: }"
        tag="${tag%$'\r'}"
        [ -n "$first" ] || first="$tag"
        case "$tag" in
          *:latest) ;;
          *) versioned="$tag" ;;
        esac
        ;;
    esac
  done <<< "$load_output"
  if [ -n "$versioned" ]; then
    printf '%s' "$versioned"
  elif [ -n "$first" ]; then
    printf '%s' "$first"
  else
    printf '%s' "$fallback"
  fi
}

ensure_images_loaded() {
  local force="${1:-0}"
  local web_tar nginx_tar out

  if [ "$force" = "1" ] || ! docker image inspect "$KAIWU_WEB_IMAGE" >/dev/null 2>&1; then
    web_tar="$(find_web_tarball)"
    if [ -n "$web_tar" ]; then
      out="$(load_tarball "$web_tar")"
      printf '%s\n' "$out"
      if [ "$KAIWU_WEB_IMAGE" = "kaiwu-praxis-web:latest" ] || [ "$force" = "1" ]; then
        KAIWU_WEB_IMAGE="$(pick_loaded_tag "$out" "$KAIWU_WEB_IMAGE")"
      fi
    elif ! docker image inspect "$KAIWU_WEB_IMAGE" >/dev/null 2>&1; then
      die "本地未加载镜像 ${KAIWU_WEB_IMAGE}，且目录 ${SCRIPT_DIR} 下未找到 kaiwu-praxis-web-*.tar.gz。"
    fi
  fi

  if [ "${KAIWU_NO_NGINX}" != "1" ]; then
    if [ "$force" = "1" ] || ! docker image inspect "$KAIWU_NGINX_IMAGE" >/dev/null 2>&1; then
      nginx_tar="$(find_nginx_tarball)"
      if [ -n "$nginx_tar" ]; then
        out="$(load_tarball "$nginx_tar")"
        printf '%s\n' "$out"
      elif ! docker image inspect "$KAIWU_NGINX_IMAGE" >/dev/null 2>&1; then
        die "本地未加载镜像 ${KAIWU_NGINX_IMAGE}，且目录 ${SCRIPT_DIR} 下未找到 kaiwu-nginx-*.tar.gz（若使用宿主机已有 Nginx，可改用 --no-nginx）。"
      fi
    fi
  fi
}

ensure_instance_owner() {
  local dir="$1"
  mkdir -p "$dir"
  local uid gid
  uid="$(id -u)"
  gid="$(id -g)"
  if [ "$uid" -eq 0 ]; then
    chown -R 1000:1000 "$dir"
  elif [ "$uid" -eq 1000 ] && [ "$gid" -eq 1000 ]; then
    :
  else
    if ! chown -R 1000:1000 "$dir" 2>/dev/null; then
      docker run --rm --user 0:0 -v "${dir}:/target" "$KAIWU_WEB_IMAGE" chown -R 1000:1000 /target \
        || die "无法将 ${dir} 属主设置为 1000:1000，请用 root / sudo 执行。"
    fi
  fi
}

ensure_nginx_conf() {
  local explicit_http_port="${1:-0}"
  [ "$KAIWU_NO_NGINX" = "1" ] && return 0
  if [ -f "$KAIWU_NGINX_CONF" ]; then
    if [ "$explicit_http_port" = "1" ]; then
      warn "已存在 ${KAIWU_NGINX_CONF}，未覆盖原有 Nginx 配置；如需改端口请编辑该文件或删除后重跑。"
    fi
    return 0
  fi
  [ -f "$NGINX_EXAMPLE" ] || die "缺少 Nginx 模板：${NGINX_EXAMPLE}"
  local upstream_host="$KAIWU_BIND"
  if [ "$upstream_host" = "0.0.0.0" ] || [ "$upstream_host" = "::" ]; then
    upstream_host="127.0.0.1"
  fi
  sed \
    -e "s/^[[:space:]]*listen[[:space:]]*80;/    listen ${KAIWU_HTTP_PORT};/" \
    -e "s|http://127\.0\.0\.1:39077|http://${upstream_host}:${KAIWU_PORT}|g" \
    "$NGINX_EXAMPLE" > "$KAIWU_NGINX_CONF"
  say "已生成 Nginx 配置：${KAIWU_NGINX_CONF}（监听端口 ${KAIWU_HTTP_PORT} -> ${upstream_host}:${KAIWU_PORT}）"
}

port_listening() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    if ss -lnt 2>/dev/null | awk '{print $4}' | grep -qE "(^|:)${port}$"; then
      return 0
    fi
  fi
  if (exec 3<>"/dev/tcp/127.0.0.1/${port}") 2>/dev/null; then
    exec 3>&- 3<&-
    return 0
  fi
  return 1
}

container_belongs_here() {
  local name="$1"
  local workdir
  workdir="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$name" 2>/dev/null || true)"
  [ -n "$workdir" ] && [ "$(abs_path "$workdir")" = "$SCRIPT_DIR" ]
}

check_container_and_port_conflicts() {
  local replace_old_nginx="${1:-0}"

  if docker inspect kaiwu-praxis >/dev/null 2>&1; then
    if ! container_belongs_here kaiwu-praxis; then
      die "检测到宿主机存在由其他目录创建的容器 kaiwu-praxis，请先停止并移除该旧容器后再试。"
    fi
  fi

  if [ "$KAIWU_NO_NGINX" != "1" ]; then
    if docker inspect kaiwu-nginx >/dev/null 2>&1; then
      if ! container_belongs_here kaiwu-nginx; then
        if [ "$replace_old_nginx" = "1" ]; then
          say "移除旧版反代容器 kaiwu-nginx ..."
          docker rm -f kaiwu-nginx >/dev/null
        else
          die "检测到宿主机存在旧容器 kaiwu-nginx（可能占用了 ${KAIWU_HTTP_PORT} 端口）。请确认停用旧版后加 --replace-old-nginx 重试，或改用 --http-port 8080 / --no-nginx。"
        fi
      fi
    fi

    local nginx_running
    nginx_running="$(docker ps -q --filter 'name=^/kaiwu-nginx$' 2>/dev/null || true)"
    if [ -z "$nginx_running" ] && port_listening "$KAIWU_HTTP_PORT"; then
      die "宿主机 ${KAIWU_HTTP_PORT} 端口已被其他进程占用！可选择：1) 停掉占用端口的服务；2) 加 --http-port 8080 换端口；3) 若宿主机已有外部网关反代，加 --no-nginx 只启后端。"
    fi
  fi
}

check_health_once() {
  local check_host="$KAIWU_BIND"
  [ "$check_host" = "0.0.0.0" ] && check_host="127.0.0.1"
  if command -v curl >/dev/null 2>&1; then
    curl -fsS "http://${check_host}:${KAIWU_PORT}/health"
    return $?
  fi
  compose exec -T kaiwu-praxis curl -fsS "http://127.0.0.1:${KAIWU_PORT}/health"
}

wait_healthy() {
  local deadline=$((SECONDS + 60))
  say "等待 kaiwu-praxis 服务就绪（端口 ${KAIWU_PORT}）..."
  while [ "$SECONDS" -lt "$deadline" ]; do
    if [ -z "$(docker ps -q --filter 'name=^/kaiwu-praxis$' 2>/dev/null || true)" ]; then
      warn "kaiwu-praxis 容器已退出，最近日志如下："
      compose logs --tail=60 kaiwu-praxis || true
      die "kaiwu-praxis 启动失败。"
    fi
    if check_health_once >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  warn "等待就绪超时，最近日志如下："
  compose logs --tail=60 kaiwu-praxis || true
  die "kaiwu-praxis 在 60 秒内未通过 /health 探针。"
}

start_services() {
  if [ "$KAIWU_NO_NGINX" = "1" ]; then
    compose up -d --no-deps kaiwu-praxis
  else
    compose up -d
  fi
  wait_healthy
}

read_instance_file() {
  local rel="$1"
  local host_path="${KAIWU_INSTANCE_DIR}/${rel}"
  if [ -r "$host_path" ]; then
    cat "$host_path"
  else
    compose exec -T kaiwu-praxis cat "/var/lib/kaiwu-instance/${rel}" 2>/dev/null || true
  fi
}

instance_file_exists() {
  local rel="$1"
  local host_path="${KAIWU_INSTANCE_DIR}/${rel}"
  if [ -f "$host_path" ]; then
    return 0
  fi
  compose exec -T kaiwu-praxis test -f "/var/lib/kaiwu-instance/${rel}" 2>/dev/null
}

print_ready_banner() {
  local host_ip=""
  host_ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"

  say ""
  say "=============================================================="
  say "kaiwu praxis-neo Web 已启动"
  say "  实例数据目录 : ${KAIWU_INSTANCE_DIR}"
  say "  前端镜像     : ${KAIWU_WEB_IMAGE}"
  say "  后端回环端口 : http://${KAIWU_BIND}:${KAIWU_PORT}/"
  if [ "$KAIWU_NO_NGINX" = "1" ]; then
    say "  访问模式     : 未启内置 Nginx（请由外部网关反代至 http://${KAIWU_BIND}:${KAIWU_PORT}）"
  else
    if [ "$KAIWU_HTTP_PORT" = "80" ]; then
      say "  浏览器入口   : http://${host_ip:-127.0.0.1}/"
    else
      say "  浏览器入口   : http://${host_ip:-127.0.0.1}:${KAIWU_HTTP_PORT}/"
    fi
  fi

  if instance_file_exists "bootstrap.txt"; then
    local btxt account otp expires
    btxt="$(read_instance_file "bootstrap.txt")"
    account="$(printf '%s\n' "$btxt" | awk -F': ' '/^account:/{print $2; exit}')"
    otp="$(printf '%s\n' "$btxt" | awk -F': ' '/^one-time password:/{print $2; exit}')"
    expires="$(printf '%s\n' "$btxt" | awk -F': ' '/^expires at:/{print $2; exit}')"
    say ""
    say "  [首次启动 — 所有者账号一次性口令]"
    say "    账号       : ${account:-owner}"
    say "    一次性口令 : ${otp:-<请查看 bootstrap.txt>}"
    [ -n "$expires" ] && say "    有效期至   : ${expires}"
    say "    说明       : 首次登录后必须设定自己的密码；设密后 bootstrap.txt 自动删除。"
  elif instance_file_exists "initial-otps.txt"; then
    say ""
    say "  [迁移提示] 检测到未激活老成员的一次性口令清单："
    say "    ${KAIWU_INSTANCE_DIR}/initial-otps.txt"
    say "    转达完毕后建议删除或移出实例目录妥善保管。"
  fi

  say ""
  say "  常用运维："
  say "    查看状态 : ./deploy.sh status"
  say "    查看日志 : ./deploy.sh logs"
  say "    停止服务 : ./deploy.sh stop"
  say "    再次启动 : ./deploy.sh start"
  say "=============================================================="
}

is_instance_initialized() {
  local dir="$1"
  [ -d "$dir" ] || return 1
  local marker
  for marker in instance.json members shared profile models.yml credentials.yaml; do
    if [ -e "${dir}/${marker}" ]; then
      return 0
    fi
  done
  [ -n "$(ls -A "$dir" 2>/dev/null || true)" ]
}

cmd_deploy() {
  local reload=0 replace_old_nginx=0
  local cli_instance="" cli_http_port="" cli_bind="" cli_port="" cli_image=""
  local cli_no_nginx="" cli_secure_cookie=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --instance)
        [ "$#" -ge 2 ] || die "--instance 需要目录参数"
        cli_instance="$(abs_path "$2")"; shift 2 ;;
      --http-port)
        [ "$#" -ge 2 ] || die "--http-port 需要端口号"
        cli_http_port="$2"; shift 2 ;;
      --port)
        [ "$#" -ge 2 ] || die "--port 需要端口号"
        cli_port="$2"; shift 2 ;;
      --bind)
        [ "$#" -ge 2 ] || die "--bind 需要地址"
        cli_bind="$2"; shift 2 ;;
      --image)
        [ "$#" -ge 2 ] || die "--image 需要镜像标签"
        cli_image="$2"; shift 2 ;;
      --no-nginx)
        cli_no_nginx="1"; shift ;;
      --with-nginx)
        cli_no_nginx="0"; shift ;;
      --secure-cookie)
        cli_secure_cookie="1"; shift ;;
      --reload)
        reload=1; shift ;;
      --replace-old-nginx)
        replace_old_nginx=1; shift ;;
      -h|--help)
        cmd_help; exit 0 ;;
      *)
        die "未知参数：$1（运行 ./deploy.sh help 查看用法）" ;;
    esac
  done

  require_docker
  init_defaults

  [ -n "$cli_instance" ] && KAIWU_INSTANCE_DIR="$cli_instance"
  [ -n "$cli_http_port" ] && KAIWU_HTTP_PORT="$cli_http_port"
  [ -n "$cli_port" ] && KAIWU_PORT="$cli_port"
  [ -n "$cli_bind" ] && KAIWU_BIND="$cli_bind"
  [ -n "$cli_image" ] && KAIWU_WEB_IMAGE="$cli_image"
  [ -n "$cli_no_nginx" ] && KAIWU_NO_NGINX="$cli_no_nginx"
  if [ "$cli_secure_cookie" = "1" ]; then
    case " ${KAIWU_EXTRA_ARGS} " in
      *" --secure-cookie "*) ;;
      *) KAIWU_EXTRA_ARGS="${KAIWU_EXTRA_ARGS:+${KAIWU_EXTRA_ARGS} }--secure-cookie" ;;
    esac
  fi

  KAIWU_INSTANCE_DIR="$(abs_path "$KAIWU_INSTANCE_DIR")"
  KAIWU_BACKUPS_DIR="$(abs_path "$KAIWU_BACKUPS_DIR")"
  KAIWU_NGINX_CONF="$(abs_path "$KAIWU_NGINX_CONF")"

  ensure_images_loaded "$reload"
  check_container_and_port_conflicts "$replace_old_nginx"
  ensure_instance_owner "$KAIWU_INSTANCE_DIR"
  ensure_nginx_conf "$([ -n "$cli_http_port" ] && printf 1 || printf 0)"
  write_env_file
  start_services
  print_ready_banner
}

cmd_load() {
  require_docker
  init_defaults
  ensure_images_loaded 1
  write_env_file
  say "镜像导入完成：KAIWU_WEB_IMAGE=${KAIWU_WEB_IMAGE}"
}

cmd_start() {
  require_docker
  init_defaults
  [ -f "$ENV_FILE" ] || warn "尚未初始化 .env，将按默认配置尝试启动（初次部署建议直接运行 ./deploy.sh）。"
  ensure_images_loaded 0
  ensure_instance_owner "$KAIWU_INSTANCE_DIR"
  ensure_nginx_conf
  check_container_and_port_conflicts 0
  start_services
  print_ready_banner
}

cmd_stop() {
  require_docker
  init_defaults
  say "正在停止 kaiwu 服务（保留容器与数据）..."
  compose stop
  say "服务已停止。"
}

cmd_down() {
  require_docker
  init_defaults
  say "正在停止并移除容器（数据保留在 ${KAIWU_INSTANCE_DIR}）..."
  compose down
  say "容器已移除。"
}

cmd_restart() {
  require_docker
  init_defaults
  say "正在重启 kaiwu 服务..."
  if [ "$KAIWU_NO_NGINX" = "1" ]; then
    compose restart kaiwu-praxis
  else
    compose restart
  fi
  wait_healthy
  say "重启完成，服务健康。"
}

cmd_status() {
  require_docker
  init_defaults
  compose ps
  say ""
  if check_health_once 2>/dev/null; then
    say ""
  else
    warn "后端 /health 不可达。"
    return 1
  fi
}

cmd_logs() {
  require_docker
  init_defaults
  if [ "$#" -eq 0 ]; then
    compose logs -f --tail=200
  else
    compose logs -f --tail=200 "$@"
  fi
}

cmd_rotate_owner() {
  require_docker
  init_defaults
  ensure_images_loaded 0
  if [ -n "$(docker ps -q --filter 'name=^/kaiwu-praxis$' 2>/dev/null || true)" ]; then
    compose exec kaiwu-praxis node apps/web/scripts/start.mjs --instance /var/lib/kaiwu-instance --rotate-owner-otp
  else
    [ -f "${KAIWU_INSTANCE_DIR}/instance.json" ] || die "实例目录 ${KAIWU_INSTANCE_DIR} 尚未初始化，请先启动一次服务或完成迁移。"
    docker run --rm --user 1000:1000 \
      -v "${KAIWU_INSTANCE_DIR}:/var/lib/kaiwu-instance:Z" \
      "$KAIWU_WEB_IMAGE" \
      node apps/web/scripts/start.mjs --instance /var/lib/kaiwu-instance --rotate-owner-otp
  fi
}

cmd_scan() {
  require_docker
  init_defaults
  local source_dir="" agents_dir=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --source)
        [ "$#" -ge 2 ] || die "--source 需要老版 DSH_HOME 路径"
        source_dir="$(abs_path "$2")"; shift 2 ;;
      --agents-home)
        [ "$#" -ge 2 ] || die "--agents-home 需要目录路径"
        agents_dir="$(abs_path "$2")"; shift 2 ;;
      *)
        die "scan 未知参数：$1" ;;
    esac
  done
  [ -n "$source_dir" ] || die "用法：./deploy.sh scan --source <老版DSH_HOME> [--agents-home <老版.agents>]"
  [ -d "$source_dir" ] || die "老版 DSH_HOME 目录不存在：${source_dir}"

  ensure_images_loaded 0

  local docker_args=(--rm --user 0:0 -v "${source_dir}:/legacy-dsh-home:ro")
  local node_args=(node scripts/migrate-legacy-web.mjs --source /legacy-dsh-home --scan)
  if [ -n "$agents_dir" ]; then
    [ -d "$agents_dir" ] || die "指定的 --agents-home 不存在：${agents_dir}"
    docker_args+=(-v "${agents_dir}:/legacy-agents:ro")
    node_args+=(--agents-home /legacy-agents)
  fi

  docker run "${docker_args[@]}" "$KAIWU_WEB_IMAGE" "${node_args[@]}"
}

cmd_migrate() {
  require_docker
  init_defaults

  local source_dir="" agents_dir="" target_dir="$KAIWU_INSTANCE_DIR" backup_dir=""
  local plan_file="" accounts_map="" yes_flag=0 enable_mineru=0
  local orphan_owner="" private_kb_mode="" official_tpl=""
  local extra_ro=()

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --source)
        [ "$#" -ge 2 ] || die "--source 需要老版 DSH_HOME 路径"
        source_dir="$(abs_path "$2")"; shift 2 ;;
      --agents-home)
        [ "$#" -ge 2 ] || die "--agents-home 需要目录路径"
        agents_dir="$(abs_path "$2")"; shift 2 ;;
      --instance|--target)
        [ "$#" -ge 2 ] || die "$1 需要目录参数"
        target_dir="$(abs_path "$2")"; shift 2 ;;
      --backup-dir)
        [ "$#" -ge 2 ] || die "--backup-dir 需要目录参数"
        backup_dir="$(abs_path "$2")"; shift 2 ;;
      --plan)
        [ "$#" -ge 2 ] || die "--plan 需要文件路径"
        plan_file="$(abs_path "$2")"; shift 2 ;;
      --accounts-map)
        [ "$#" -ge 2 ] || die "--accounts-map 需要文件路径"
        accounts_map="$(abs_path "$2")"; shift 2 ;;
      --orphan-owner)
        [ "$#" -ge 2 ] || die "--orphan-owner 需要参数值"
        orphan_owner="$2"; shift 2 ;;
      --private-kb-mode)
        [ "$#" -ge 2 ] || die "--private-kb-mode 需要参数值"
        private_kb_mode="$2"; shift 2 ;;
      --official-doc-template)
        [ "$#" -ge 2 ] || die "--official-doc-template 需要参数值"
        official_tpl="$2"; shift 2 ;;
      --extra-ro)
        [ "$#" -ge 2 ] || die "--extra-ro 需要目录路径"
        extra_ro+=("$(abs_path "$2")"); shift 2 ;;
      --enable-mineru)
        enable_mineru=1; shift ;;
      --yes|-y)
        yes_flag=1; shift ;;
      *)
        die "migrate 未知参数：$1" ;;
    esac
  done

  [ -n "$source_dir" ] || die "用法：./deploy.sh migrate --source <老版DSH_HOME> [--agents-home <老版.agents>] [--extra-ro <老外部工作区>]"
  [ -d "$source_dir" ] || die "老版 DSH_HOME 目录不存在：${source_dir}"

  if [ -n "$(docker ps -q --filter 'name=^/kaiwu-praxis$' 2>/dev/null || true)" ]; then
    die "新版 kaiwu-praxis 正在运行！迁移必须在启动新服务之前执行；请先停掉新服务并确保目标目录为空。"
  fi

  target_dir="$(abs_path "$target_dir")"
  if is_instance_initialized "$target_dir"; then
    die "安全拒绝：目标实例目录 ${target_dir} 非空或已初始化。请先迁移再部署新服务；如需重跑，请先清空该目录或用 --instance 指定新的空目录。"
  fi

  if [ -z "$backup_dir" ]; then
    backup_dir="${KAIWU_BACKUPS_DIR}/$(date +%Y%m%d-%H%M%S)"
  fi
  backup_dir="$(abs_path "$backup_dir")"

  ensure_images_loaded 0
  mkdir -p "$target_dir" "$backup_dir"
  chmod 700 "$backup_dir" 2>/dev/null || true

  # 关键：容器内固定使用与 compose.yml 相同的 --target /var/lib/kaiwu-instance，
  # 确保重写后的会话 cwd、workspace.json 与项目路径在运行容器中完全一致。
  local docker_args=(
    --rm
    --user 0:0
    -v "${source_dir}:/legacy-dsh-home:ro"
    -v "${target_dir}:/var/lib/kaiwu-instance:Z"
    -v "${backup_dir}:/var/lib/kaiwu-backup:Z"
  )
  local node_args=(
    node scripts/migrate-legacy-web.mjs
    --source /legacy-dsh-home
    --target /var/lib/kaiwu-instance
    --backup-dir /var/lib/kaiwu-backup
  )

  if [ -n "$agents_dir" ]; then
    [ -d "$agents_dir" ] || die "指定的 --agents-home 不存在：${agents_dir}"
    docker_args+=(-v "${agents_dir}:/legacy-agents:ro")
    node_args+=(--agents-home /legacy-agents)
  fi

  local extra
  for extra in "${extra_ro[@]+"${extra_ro[@]}"}"; do
    [ -d "$extra" ] || die "指定的 --extra-ro 目录不存在：${extra}"
    docker_args+=(-v "${extra}:${extra}:ro")
  done

  if [ -n "$plan_file" ]; then
    [ -f "$plan_file" ] || die "找不到计划文件：${plan_file}"
    docker_args+=(-v "${plan_file}:/migration-inputs/plan.json:ro")
    node_args+=(--plan /migration-inputs/plan.json)
  fi
  if [ -n "$accounts_map" ]; then
    [ -f "$accounts_map" ] || die "找不到账号映射文件：${accounts_map}"
    docker_args+=(-v "${accounts_map}:/migration-inputs/accounts-map.json:ro")
    node_args+=(--accounts-map /migration-inputs/accounts-map.json)
  fi

  [ "$yes_flag" = "1" ] && node_args+=(--yes)
  [ "$enable_mineru" = "1" ] && node_args+=(--enable-mineru)
  [ -n "$orphan_owner" ] && node_args+=(--orphan-owner "$orphan_owner")
  [ -n "$private_kb_mode" ] && node_args+=(--private-kb-mode "$private_kb_mode")
  [ -n "$official_tpl" ] && node_args+=(--official-doc-template "$official_tpl")

  if [ -t 0 ] && [ -t 1 ]; then
    docker_args=(-it "${docker_args[@]}")
  elif [ "$yes_flag" != "1" ]; then
    die "当前非交互终端，交互向导需要 TTY；或传 --yes / --plan <file> --yes 无头执行。"
  fi

  say "开始离线迁移（老目录只读挂载，安全无损）..."
  say "  老 DSH_HOME  : ${source_dir} (只读)"
  [ -n "$agents_dir" ] && say "  老 ~/.agents : ${agents_dir} (只读)"
  say "  冷备份目录   : ${backup_dir}"
  say "  新实例目录   : ${target_dir}"
  say ""

  docker run "${docker_args[@]}" "$KAIWU_WEB_IMAGE" "${node_args[@]}"

  # 仅将运行态 instance 目录交给容器运行用户 1000:1000；backups 保持宿主机 root 权限，运行容器不可见
  ensure_instance_owner "$target_dir"
  KAIWU_INSTANCE_DIR="$target_dir"
  KAIWU_NGINX_CONF="$(abs_path "$KAIWU_NGINX_CONF")"
  write_env_file

  say ""
  say "✅ 离线迁移已完成！"
  say "  - 新实例目录 : ${target_dir}"
  say "  - 迁移报告   : ${target_dir}/migration-report.md"
  say "  - 决策计划   : ${backup_dir}/migration-plan.json"
  if [ -f "${target_dir}/initial-otps.txt" ]; then
    say "  - 未激活口令 : ${target_dir}/initial-otps.txt"
  fi
  say ""
  say "下一步：执行 ./deploy.sh 一键拉起新服务（可先看迁移报告确认无误后启动）。"
}

cmd_repair_paths() {
  require_docker
  init_defaults
  ensure_images_loaded 0
  [ -d "$KAIWU_INSTANCE_DIR" ] || die "实例目录 ${KAIWU_INSTANCE_DIR} 不存在，请先检查 ${ENV_FILE} 中的 KAIWU_INSTANCE_DIR。"
  local dry_run=0
  local extra_args=()
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry_run=1; extra_args+=(--dry-run) ;;
      --json) extra_args+=(--json) ;;
      *) die "repair-paths 未知参数：${arg}（仅支持 --dry-run / --json）" ;;
    esac
  done
  if [ "$dry_run" -eq 0 ] && [ -n "$(docker ps -q --filter 'name=^/kaiwu-praxis$' 2>/dev/null || true)" ]; then
    die "kaiwu-praxis 正在运行！执行路径写入修复前请先运行 ./deploy.sh stop 停服，避免成员 Host 内存缓存回写覆盖；只读检查请加 --dry-run。"
  fi
  docker run --rm --user 1000:1000 \
    -v "${KAIWU_INSTANCE_DIR}:/var/lib/kaiwu-instance:Z" \
    "$KAIWU_WEB_IMAGE" \
    node scripts/repair-instance-paths.mjs --instance /var/lib/kaiwu-instance "${extra_args[@]}"
}

cmd_upgrade() {
  require_docker
  init_defaults
  # 升级只允许在已完成部署、且实例目录真实存在的目录中执行：
  # 避免从解压包目录误跑或 .env 丢失时，把默认空目录当成新实例启动。
  [ -f "$ENV_FILE" ] || die "缺少 ${ENV_FILE}：升级必须在已完成部署的目录中执行（先用 ./deploy.sh 完成部署，或恢复原部署目录的 .env）。"
  is_instance_initialized "$KAIWU_INSTANCE_DIR" || die "实例目录 ${KAIWU_INSTANCE_DIR} 尚未初始化或为空；请检查 ${ENV_FILE} 中的 KAIWU_INSTANCE_DIR 后再升级。"
  local tarball="${1:-}"
  if [ -z "$tarball" ]; then
    tarball="$(find_web_tarball)"
  else
    tarball="$(abs_path "$tarball")"
  fi
  [ -n "$tarball" ] || die "请指定新版镜像包路径，或在当前目录放入 kaiwu-praxis-web-*.tar.gz。"

  local out new_tag
  out="$(load_tarball "$tarball")"
  printf '%s\n' "$out"
  new_tag="$(pick_loaded_tag "$out" "$KAIWU_WEB_IMAGE")"
  KAIWU_WEB_IMAGE="$new_tag"
  write_env_file
  say "已切换镜像标签为：${KAIWU_WEB_IMAGE}，正在滚动更新容器（实例数据保留在 ${KAIWU_INSTANCE_DIR}）..."
  start_services
  print_ready_banner
}

cmd_help() {
  cat <<'EOF'
kaiwu praxis-neo Docker 一键部署与运维脚本

用法:
  ./deploy.sh [deploy|up] [部署选项]     一键导入镜像、初始化目录并启动服务（首次全新部署）
  ./deploy.sh start                       启动已部署的服务
  ./deploy.sh stop                        停止服务（保留容器与全部数据）
  ./deploy.sh restart                     重启服务并等待 /health 就绪
  ./deploy.sh down                        停止并移除容器（数据保留在 ./data/instance）
  ./deploy.sh status                      查看容器状态与 /health 健康检查
  ./deploy.sh logs [服务名]               查看实时日志（可选 kaiwu-praxis / kaiwu-nginx）
  ./deploy.sh rotate-owner                重新签发 owner 一次性口令
  ./deploy.sh load                        仅校验并导入当前目录的离线镜像包
  ./deploy.sh scan --source <dir> [...]   仅只读盘点老版数据（不写任何目录）
  ./deploy.sh migrate --source <dir> ...  老版离线交互迁移（须在首次启动新服务之前执行）
  ./deploy.sh repair-paths [--dry-run]    修复历史错位的工作区与会话 cwd 路径（写入前须先 stop）
  ./deploy.sh upgrade [tarball]           导入新版镜像包并滚动升级（零数据丢失）

常用部署选项（deploy / up）:
  --instance <dir>        自定义持久化目录（默认 ./data/instance，不写入 /home）
  --http-port <port>      首次生成 nginx.conf 时的对外 HTTP 端口（默认 80）
  --no-nginx              不启内置 Nginx 容器，仅暴露 127.0.0.1:39077 给外部网关
  --secure-cookie         前端反代为 HTTPS 且未透传 X-Forwarded-Proto 时开启
  --replace-old-nginx     若宿主机残留老版 kaiwu-nginx 容器，允许替换之
  --reload                强制重新导入目录内的离线镜像 tar.gz

常用迁移选项（migrate）:
  --source <dir>          老版 DSH_HOME 目录（必填，只读挂载）
  --agents-home <dir>     老版 ~/.agents 目录（如有自定义技能建议传入，只读挂载）
  --extra-ro <dir>        老版 workspace.json 引用的外部工作区目录（可多次指定，只读挂载）
  --plan <file> --yes     使用上次备份目录的 migration-plan.json 无头复跑
EOF
}

SUBCMD="${1:-deploy}"
case "$SUBCMD" in
  deploy|up)
    [ "$#" -gt 0 ] && shift
    cmd_deploy "$@" ;;
  --*)
    cmd_deploy "$@" ;;
  load)
    shift; cmd_load "$@" ;;
  start)
    shift; cmd_start "$@" ;;
  stop)
    shift; cmd_stop "$@" ;;
  down)
    shift; cmd_down "$@" ;;
  restart)
    shift; cmd_restart "$@" ;;
  status|ps|health)
    shift; cmd_status "$@" ;;
  logs)
    shift; cmd_logs "$@" ;;
  rotate-owner)
    shift; cmd_rotate_owner "$@" ;;
  scan)
    shift; cmd_scan "$@" ;;
  migrate)
    shift; cmd_migrate "$@" ;;
  repair-paths)
    shift; cmd_repair_paths "$@" ;;
  upgrade)
    shift; cmd_upgrade "$@" ;;
  help|-h|--help)
    cmd_help ;;
  *)
    die "未知子命令：${SUBCMD}（运行 ./deploy.sh help 查看用法）" ;;
esac
