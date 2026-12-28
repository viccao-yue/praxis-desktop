#!/usr/bin/env bash
# ==============================================================================
# kaiwu praxis-neo × vLLM 上下文与自动压缩终极体检/配平脚本（纯配置，不改代码）
#
# 解决核心痛点：
#   vLLM 真实 max_model_len 与开物 models.yml (contextWindow / maxTokens /
#   defaultContextWindow) 以及 DSH compaction-basic (默认 headroomTokens=65536)
#   不一致时，导致：
#     - 自动压缩直接瘫痪 (messageBudget <= 0 或 pressureBudget <= 0)
#     - 压缩过早触发 (20%~30% 窗口就反复压缩)
#     - 压缩过晚触发 (还没压就被 vLLM 400 打爆上下文，用户没聊几句就出错)
#
# 提供三档模式（全部先做全只读体检，确认才动）：
#   [1] 仅备份（Backup Only）：备份 models.yml / cordis.patch.yml / vLLM inspect & 编排
#   [2] 备份 + 尝试提高 vLLM 上下文 + 配平修复两端设置（含失败自动回滚原 vLLM 保护）
#   [3] 备份 + 不提高 vLLM，只修复开物两端配置（推荐最快最稳，10 秒生效、0 显存风险）
#
# 用法：
#   bash fix-vllm-context.sh                    # 全自动侦测 + 体检看板 + 三档菜单
#   bash fix-vllm-context.sh --dry-run          # 仅看体检报告与建议配平表，不改任何文件
#   bash fix-vllm-context.sh --mode backup      # 直接走档位 1
#   bash fix-vllm-context.sh --mode fix-only    # 直接走档位 3（可配合 --yes）
#   bash fix-vllm-context.sh --mode raise-and-fix --target-max-len 196608
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TS="$(date +%Y%m%d-%H%M%S)"

IMAGE_TAG="kaiwu-praxis-web:1.0.0"
KAIWU_CONTAINER=""
INSTANCE_DIR=""
VLLM_CONTAINER=""
VLLM_PORT=""
BACKUP_DIR=""
MODE=""
TARGET_MAX_LEN=""
DRY_RUN=0
ASSUME_YES=0
NO_RESTART=0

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
kaiwu praxis-neo × vLLM 上下文与自动压缩终极体检/配平脚本

用法:
  bash fix-vllm-context.sh [选项]

选项:
  --mode <mode>            操作档位：backup | raise-and-fix | fix-only
  --instance <dir>         开物实例目录（默认从运行中容器自动探测）
  --container <name>       开物容器名（默认自动探测 kaiwu-praxis*）
  --vllm-container <name>  主对话 vLLM 容器名（默认自动探测，跳过 embedding / ocr）
  --target-max-len <num>   档位 2 目标 MAX_MODEL_LEN（如 196608 或 262144）
  --backup-dir <dir>       备份目录（默认 <实例上级>/backups/vllm-ctx-<时间戳>）
  --image <tag>            用于执行内置 Node 诊断的工具镜像（默认自动选用现网 kaiwu 镜像）
  --dry-run                仅执行全只读体检与建议对比，不做任何修改
  --no-restart             仅写配置不重启 kaiwu 容器（用于演练或稍后手动重启）
  --yes, -y                跳过交互确认
  -h, --help               显示帮助
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --instance) INSTANCE_DIR="$2"; shift 2 ;;
    --container) KAIWU_CONTAINER="$2"; shift 2 ;;
    --vllm-container) VLLM_CONTAINER="$2"; shift 2 ;;
    --target-max-len) TARGET_MAX_LEN="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --image) IMAGE_TAG="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --no-restart) NO_RESTART=1; shift ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "未知参数：$1（使用 --help 查看帮助）" ;;
  esac
done

ask_default() {
  local prompt="$1" def="$2" ans=""
  if [ "$ASSUME_YES" -eq 1 ]; then printf '%s\n' "$def"; return 0; fi
  printf '  %s [%s]: ' "$prompt" "$def" >&2
  IFS= read -r ans || true
  if [ -z "$ans" ]; then printf '%s\n' "$def"; else printf '%s\n' "$ans"; fi
}

command -v docker >/dev/null 2>&1 || die "未检测到 docker 命令。"
docker info >/dev/null 2>&1 || die "无法连接 Docker 守护进程（请用 root 或有 docker 权限的账号执行）。"

SELINUX_MODE="Disabled"
command -v getenforce >/dev/null 2>&1 && SELINUX_MODE="$(getenforce 2>/dev/null || echo Disabled)"
RO_MOUNT_OPT="ro"
RW_MOUNT_OPT="Z"
[ "$SELINUX_MODE" = "Enforcing" ] && RO_MOUNT_OPT="ro,z"

h1 "kaiwu praxis-neo × vLLM 上下文与自动压缩终极体检 / 配平向导"

# ── 1. 自动侦测开物容器与实例目录 ─────────────────────────────────────────────
h2 "第 1 步：自动侦测开物实例与本机 vLLM 容器"

if [ -z "$KAIWU_CONTAINER" ]; then
  # 优先找正在运行的 kaiwu-praxis* 容器
  for c in $(docker ps --format '{{.Names}} {{.Image}}' | awk '/kaiwu-praxis-web/{print $1}'); do
    KAIWU_CONTAINER="$c"
    break
  done
  if [ -z "$KAIWU_CONTAINER" ]; then
    for c in $(docker ps -a --format '{{.Names}} {{.Image}}' | awk '/kaiwu-praxis-web/{print $1}'); do
      KAIWU_CONTAINER="$c"
      break
    done
  fi
fi

if [ -n "$KAIWU_CONTAINER" ]; then
  C_IMG="$(docker inspect --format '{{.Config.Image}}' "$KAIWU_CONTAINER" 2>/dev/null || true)"
  C_ST="$(docker inspect --format '{{.State.Status}}' "$KAIWU_CONTAINER" 2>/dev/null || true)"
  C_MNT="$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/kaiwu-instance"}}{{.Source}}{{end}}{{end}}' "$KAIWU_CONTAINER" 2>/dev/null || true)"
  C_PORT="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$KAIWU_CONTAINER" 2>/dev/null | awk -F= '$1=="KAIWU_PORT"{print $2; exit}')"
  [ -n "$C_PORT" ] || C_PORT="39077"
  [ -n "$INSTANCE_DIR" ] || INSTANCE_DIR="$C_MNT"
  if ! docker image inspect "$IMAGE_TAG" >/dev/null 2>&1 && [ -n "$C_IMG" ]; then
    IMAGE_TAG="$C_IMG"
  fi
  ok "侦测到开物容器：${KAIWU_CONTAINER}（状态: ${C_ST}，镜像: ${C_IMG}，端口: ${C_PORT}）"
else
  C_PORT="39077"
  warn "未侦测到运行中的开物容器，请确认实例目录。"
fi

if ! docker image inspect "$IMAGE_TAG" >/dev/null 2>&1; then
  FALLBACK_IMG="$(docker images --format '{{.Repository}}:{{.Tag}}' | grep -E '^kaiwu-praxis-web:' | head -n 1 || true)"
  [ -n "$FALLBACK_IMG" ] && IMAGE_TAG="$FALLBACK_IMG" || die "本地未找到 kaiwu-praxis-web 工具镜像。"
fi

if [ -z "$INSTANCE_DIR" ]; then
  for cand in /home/kaiwu-neo-m7/instance /home/kaiwu-neo/instance; do
    if [ -f "${cand}/models.yml" ]; then INSTANCE_DIR="$cand"; break; fi
  done
fi
[ -n "$INSTANCE_DIR" ] && [ -f "${INSTANCE_DIR}/models.yml" ] \
  || die "未找到开物实例 models.yml（请用 --instance <dir> 指定实例目录）。"
INSTANCE_DIR="$(cd "$INSTANCE_DIR" && pwd)"
info "开物实例目录：${INSTANCE_DIR}"

[ -n "$BACKUP_DIR" ] || BACKUP_DIR="$(dirname "$INSTANCE_DIR")/backups/vllm-ctx-${TS}"

# 自动侦测主对话 vLLM 容器（排除 embedding / ocr / rerank）
if [ -z "$VLLM_CONTAINER" ]; then
  while IFS='|' read -r cname cimg ccmd; do
    [ -n "$cname" ] || continue
    lower="$(printf '%s %s %s' "$cname" "$cimg" "$ccmd" | tr '[:upper:]' '[:lower:]')"
    case "$lower" in
      *embed*|*rerank*|*ocr*|*paddle*) continue ;;
      *vllm*|*qwen*)
        VLLM_CONTAINER="$cname"
        break
        ;;
    esac
  done < <(docker ps --no-trunc --format '{{.Names}}|{{.Image}}|{{.Command}}' 2>/dev/null || true)
fi

VLLM_COMPOSE_DIR=""
VLLM_COMPOSE_FILES=""
VLLM_COMPOSE_SVC=""
VLLM_CUR_MAX_LEN=""
VLLM_NATIVE_MAX_POS=""
VLLM_KV_TOKENS=""
VLLM_CONCURRENCY=""
VLLM_MODEL_DIR=""

if [ -n "$VLLM_CONTAINER" ]; then
  VLLM_COMPOSE_DIR="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$VLLM_CONTAINER" 2>/dev/null || true)"
  VLLM_COMPOSE_FILES="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$VLLM_CONTAINER" 2>/dev/null || true)"
  VLLM_COMPOSE_SVC="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$VLLM_CONTAINER" 2>/dev/null || true)"
  VLLM_CUR_MAX_LEN="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$VLLM_CONTAINER" 2>/dev/null | awk -F= '$1=="MAX_MODEL_LEN"{print $2; exit}')"
  VLLM_CMD_FULL="$(docker inspect --format '{{.Config.Entrypoint}} {{.Config.Cmd}}' "$VLLM_CONTAINER" 2>/dev/null || true)"
  if [ -z "$VLLM_PORT" ]; then
    VLLM_PORT="$(printf '%s' "$VLLM_CMD_FULL" | grep -oE '\-\-port[[:space:]]+[0-9]+' | awk '{print $2}' | head -n 1 || true)"
    [ -n "$VLLM_PORT" ] || VLLM_PORT="6069"
  fi
  VLLM_MODEL_DIR="$(printf '%s' "$VLLM_CMD_FULL" | grep -oE 'vllm[[:space:]]+serve[[:space:]]+[^[:space:]\\]+' | awk '{print $3}' | head -n 1 || true)"
  if [ -n "$VLLM_MODEL_DIR" ]; then
    VLLM_NATIVE_MAX_POS="$(docker exec "$VLLM_CONTAINER" python3 -c "
import json, sys
try:
    c = json.load(open(sys.argv[1] + '/config.json'))
    v = c.get('max_position_embeddings') or (c.get('text_config') or {}).get('max_position_embeddings') or ''
    print(v)
except Exception:
    pass
" "$VLLM_MODEL_DIR" 2>/dev/null || true)"
  fi
  VLLM_KV_TOKENS="$(docker logs "$VLLM_CONTAINER" 2>&1 | grep -oE 'GPU KV cache size:[[:space:]]*[0-9,]+' | tail -n 1 | grep -oE '[0-9,]+' | tr -d ',' || true)"
  VLLM_CONCURRENCY="$(docker logs "$VLLM_CONTAINER" 2>&1 | grep -oE 'Maximum concurrency for [0-9,]+ tokens per request:[[:space:]]*[0-9.]+x' | tail -n 1 || true)"

  ok "侦测到主对话 vLLM 容器：${VLLM_CONTAINER}（端口: ${VLLM_PORT}，部署方式: $([ -n "$VLLM_COMPOSE_FILES" ] && echo "compose:${VLLM_COMPOSE_SVC}" || echo "standalone docker run")）"
  [ -n "$VLLM_NATIVE_MAX_POS" ] && info "模型原生最大上下文（config.json）：${VLLM_NATIVE_MAX_POS} tokens"
  [ -n "$VLLM_KV_TOKENS" ]      && info "实测 GPU KV Cache 总容量：${VLLM_KV_TOKENS} tokens"
  [ -n "$VLLM_CONCURRENCY" ]    && info "启动日志并发记录：${VLLM_CONCURRENCY}"
else
  warn "未在本机侦测到独立运行的对话 vLLM 容器（仍可读取 models.yml 中的所有远端/本地端点并修复开物配置）。"
fi

# ── 2. 体检引擎：读取 models.yml + 实探 /v1/models + 按 DSH 精确公式诊断 ────────
h1 "当前配置体检报告（100% 只读，尚未修改任何文件）"

DIAG_JSON="$(mktemp /tmp/kaiwu-ctx-diag.XXXXXX.json)"
trap 'rm -f "$DIAG_JSON"' EXIT

# 使用 --network host 以便容器内 Node 直接访问 127.0.0.1:6069 与内网 vLLM
docker run --rm --user 0:0 --network host \
  -v "${INSTANCE_DIR}:/inst:${RO_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");

const DEFAULT_HEADROOM = 65536;
const DEFAULT_RATIO = 0.8;
const DEFAULT_RETAIN = 0.16;

function roundDown1024(n) { return Math.max(4096, Math.floor(n / 1024) * 1024); }

function recommendFor(maxModelLen) {
  const safeWindow = roundDown1024(maxModelLen * 0.92);
  let maxTokens;
  let headroom;
  if (maxModelLen >= 229376) {        // >= 224K (e.g. 256K)
    maxTokens = 32768; headroom = 24576;
  } else if (maxModelLen >= 180224) { // >= 176K (e.g. 192K)
    maxTokens = 24576; headroom = 16384;
  } else if (maxModelLen >= 131072) { // 128K ~ 160K
    maxTokens = 24576; headroom = 16384;
  } else if (maxModelLen >= 98304) {  // 96K
    maxTokens = 16384; headroom = 12288;
  } else if (maxModelLen >= 65536) {  // 64K
    maxTokens = 12288; headroom = 8192;
  } else {
    maxTokens = Math.min(8192, roundDown1024(safeWindow * 0.2));
    headroom = Math.min(4096, roundDown1024(safeWindow * 0.15));
  }
  return { contextWindow: safeWindow, maxTokens, headroomTokens: headroom };
}

function evalCompaction(ctxWin, maxTok, headroom, ratio, retainRatio) {
  const msgBudget = ctxWin - maxTok;
  if (msgBudget <= 0) {
    return { status: "BROKEN_NO_MSG", msgBudget, pressureBudget: null, threshold: null, retain: null,
      reason: `瘫痪：maxTokens(${maxTok}) >= contextWindow(${ctxWin})，DSH 报 leaving no message budget，自动压缩完全失效！` };
  }
  const pressureBudget = msgBudget - headroom;
  if (pressureBudget <= 0) {
    return { status: "BROKEN_NO_PRESSURE", msgBudget, pressureBudget, threshold: null, retain: null,
      reason: `瘫痪：contextWindow(${ctxWin}) - maxTokens(${maxTok}) - headroom(${headroom}) <= 0，自动压缩完全失效！` };
  }
  const threshold = Math.floor(Math.min(ctxWin * ratio, pressureBudget));
  const retain = Math.floor(msgBudget * retainRatio);
  if (retain >= threshold) {
    return { status: "BROKEN_RETAIN", msgBudget, pressureBudget, threshold, retain,
      reason: `瘫痪：retainTokens(${retain}) >= thresholdTokens(${threshold})！` };
  }
  return { status: "OK", msgBudget, pressureBudget, threshold, retain, reason: "ok" };
}

async function probeModels(baseURL, apiKey) {
  if (!baseURL) return {};
  const url = baseURL.replace(/\/+$/, "") + "/models";
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 5000);
  try {
    const headers = apiKey ? { authorization: "Bearer " + apiKey } : {};
    const res = await fetch(url, { headers, signal: ac.signal });
    if (!res.ok) return {};
    const json = await res.json();
    const map = {};
    for (const item of json?.data || []) {
      if (item?.id && Number.isInteger(item.max_model_len) && item.max_model_len > 0) {
        map[item.id] = item.max_model_len;
      }
    }
    return map;
  } catch {
    return {};
  } finally {
    clearTimeout(t);
  }
}

(async () => {
  const modelsYml = YAML.parse(fs.readFileSync("/inst/models.yml", "utf8")) || {};
  const credsYml = fs.existsSync("/inst/credentials.yaml")
    ? (YAML.parse(fs.readFileSync("/inst/credentials.yaml", "utf8")) || {})
    : {};
  const refs = credsYml.refs || {};

  const patchPath = "/inst/profile/cordis.patch.yml";
  const patchRows = fs.existsSync(patchPath) ? (YAML.parse(fs.readFileSync(patchPath, "utf8")) || []) : [];
  const compactRow = Array.isArray(patchRows) ? patchRows.find(r => r && r.id === "compaction-basic") : null;
  const curCompact = {
    configured: Boolean(compactRow && compactRow.config),
    headroomTokens: compactRow?.config?.headroomTokens ?? DEFAULT_HEADROOM,
    thresholdRatio: compactRow?.config?.thresholdRatio ?? DEFAULT_RATIO,
    retainRatio: compactRow?.config?.retainRatio ?? DEFAULT_RETAIN,
    maxTokens: compactRow?.config?.maxTokens ?? (compactRow?.config?.headroomTokens ?? DEFAULT_HEADROOM),
  };

  const results = [];
  let minDetectedMaxLen = null;
  for (const [route, prov] of Object.entries(modelsYml.providers || {})) {
    const apiKey = prov.apiKeyEnv ? refs[prov.apiKeyEnv] : "";
    const liveMap = await probeModels(prov.baseURL, apiKey);
    const liveValues = Object.values(liveMap);
    const defaultCtx = prov.defaultContextWindow ?? 1000000;
    const defaultMax = prov.defaultMaxTokens ?? 128000;
    const items = [];
    for (const m of prov.models || []) {
      const id = typeof m === "string" ? m : m.id;
      const curCtx = (typeof m === "object" && m.contextWindow) ? m.contextWindow : defaultCtx;
      const curMax = (typeof m === "object" && m.maxTokens) ? m.maxTokens : defaultMax;
      const liveMaxLen = liveMap[id] ?? (liveValues.length === 1 ? liveValues[0] : null);
      if (liveMaxLen && (minDetectedMaxLen === null || liveMaxLen < minDetectedMaxLen)) {
        minDetectedMaxLen = liveMaxLen;
      }
      const curEval = evalCompaction(curCtx, curMax, curCompact.headroomTokens, curCompact.thresholdRatio, curCompact.retainRatio);
      let verdict = curEval.status;
      let detail = curEval.reason;
      if (verdict === "OK" && liveMaxLen) {
        if (curCtx > liveMaxLen || (curEval.threshold + curMax) > liveMaxLen) {
          verdict = "TOO_LATE_OVERFLOW";
          detail = `过晚/必爆：contextWindow(${curCtx}) 或 threshold+maxTokens(${curEval.threshold + curMax}) 超出 vLLM max_model_len(${liveMaxLen})！`;
        } else if (curEval.threshold < liveMaxLen * 0.45) {
          verdict = "TOO_EARLY";
          detail = `过早压缩：threshold(${curEval.threshold}) 仅占 vLLM ${liveMaxLen} 的 ${((curEval.threshold / liveMaxLen) * 100).toFixed(1)}%！`;
        } else {
          detail = `健康（压缩触发 ${curEval.threshold} = ${((curEval.threshold / liveMaxLen) * 100).toFixed(1)}%，保留 ${curEval.retain}）`;
        }
      }
      const rec = liveMaxLen ? recommendFor(liveMaxLen) : null;
      const recEval = rec ? evalCompaction(rec.contextWindow, rec.maxTokens, rec.headroomTokens, DEFAULT_RATIO, DEFAULT_RETAIN) : null;
      items.push({ id, curCtx, curMax, inheritedCtx: !(typeof m === "object" && m.contextWindow), liveMaxLen, curEval, verdict, detail, rec, recEval });
    }
    results.push({ route, baseURL: prov.baseURL || "", defaultCtx, defaultMax, liveMap, items });
  }

  const out = {
    defaultModel: modelsYml.defaultModel || null,
    curCompact,
    minDetectedMaxLen,
    recommendedGlobalHeadroom: minDetectedMaxLen ? recommendFor(minDetectedMaxLen).headroomTokens : 16384,
    providers: results,
  };
  process.stdout.write(JSON.stringify(out, null, 2));
})();
' > "$DIAG_JSON"

# 打印人类可读的中文体检报告
docker run --rm -i "$IMAGE_TAG" node -e '
const d = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const C_RED = "\x1b[31m", C_YEL = "\x1b[33m", C_GRN = "\x1b[32m", C_BOLD = "\x1b[1m", C_RST = "\x1b[0m";
const badge = v => {
  if (v.startsWith("BROKEN") || v === "TOO_LATE_OVERFLOW") return C_RED + "🔴 " + v + C_RST;
  if (v === "TOO_EARLY") return C_YEL + "🟡 " + v + C_RST;
  return C_GRN + "🟢 OK" + C_RST;
};

console.log(`  默认模型：${d.defaultModel ? d.defaultModel.provider + " / " + d.defaultModel.model : "(未设)"}`);
console.log(`  DSH compaction-basic 当前配置：${d.curCompact.configured ? "已自定义" : "未配置（使用 DSH 出厂默认）"}`
  + ` | headroomTokens=${d.curCompact.headroomTokens}`
  + ` | thresholdRatio=${d.curCompact.thresholdRatio}`
  + ` | retainRatio=${d.curCompact.retainRatio}`);
console.log("");

let problemCount = 0;
for (const p of d.providers) {
  console.log(`  ${C_BOLD}[路由] ${p.route}${C_RST} -> ${p.baseURL || "(内置)"}`);
  console.log(`         提供商默认：defaultContextWindow=${p.defaultCtx}, defaultMaxTokens=${p.defaultMax}`);
  for (const m of p.items) {
    if (m.verdict !== "OK") problemCount += 1;
    console.log(`    * 模型 ${C_BOLD}${m.id}${C_RST}  状态：${badge(m.verdict)}`);
    console.log(`      - vLLM 实测 max_model_len : ${m.liveMaxLen ?? "(未探测到，可能为外部/离线端点)"}`);
    console.log(`      - 开物当前配置            : contextWindow=${m.curCtx}${m.inheritedCtx ? " (继承default)" : ""}, maxTokens=${m.curMax}`);
    console.log(`      - 诊断结果                : ${m.detail}`);
    if (m.rec && m.recEval) {
      const pct = ((m.recEval.threshold / m.liveMaxLen) * 100).toFixed(1);
      const margin = m.liveMaxLen - (m.recEval.threshold + m.rec.maxTokens);
      console.log(`      - ${C_GRN}按当前 vLLM 建议配平${C_RST}    : contextWindow=${m.rec.contextWindow}, maxTokens=${m.rec.maxTokens}, headroom=${m.rec.headroomTokens}`);
      console.log(`                                 => 触发压缩=${m.recEval.threshold} (${pct}%), 保留最近原文=${m.recEval.retain}, 距物理爆顶余量=${margin} tokens`);
    }
  }
  console.log("");
}
if (problemCount > 0) {
  console.log(`  ${C_RED}${C_BOLD}结论：共发现 ${problemCount} 处上下文 / 压缩配平异常，强烈建议修复！${C_RST}`);
} else {
  console.log(`  ${C_GRN}${C_BOLD}结论：所有已探测模型上下文与压缩配平健康！${C_RST}`);
}
' < "$DIAG_JSON"

if [ "$DRY_RUN" -eq 1 ]; then
  h1 "--dry-run 体检完成（零修改）"
  exit 0
fi

# ── 3. 三档菜单选择 ───────────────────────────────────────────────────────────
h2 "第 2 步：请选择操作模式"

if [ -z "$MODE" ]; then
  if [ "$ASSUME_YES" -eq 1 ]; then
    MODE="fix-only"
  else
    info "  [1] 仅备份（备份 models.yml / cordis.patch.yml / vLLM 配置并生成回滚脚本，不改任何服务）"
    info "  [2] 备份 + 尝试提高 vLLM 上下文 + 配平修复两端设置（含 vLLM 启动失败/OOM 自动回滚原容器保护）"
    info "  [3] 备份 + 不提高 vLLM，只修复开物两端配置（推荐最快最稳：约 10 秒完成，0 显存风险）"
    CHOICE="$(ask_default "请输入序号 1 / 2 / 3" "3")"
    case "$CHOICE" in
      1) MODE="backup" ;;
      2) MODE="raise-and-fix" ;;
      3) MODE="fix-only" ;;
      *) die "无效序号：$CHOICE" ;;
    esac
  fi
fi

case "$MODE" in
  backup|raise-and-fix|fix-only) ;;
  *) die "未知模式：$MODE（仅支持 backup | raise-and-fix | fix-only）" ;;
esac

# 若选了档位 2，提前收集并校验目标 MAX_MODEL_LEN
if [ "$MODE" = "raise-and-fix" ]; then
  [ -n "$VLLM_CONTAINER" ] || die "本机未侦测到主对话 vLLM 容器，无法执行「尝试提高 vLLM」；请改选档位 3（fix-only）或用 --vllm-container 指定。"
  CUR_LIVE_LEN="$(curl -fsS "http://127.0.0.1:${VLLM_PORT}/v1/models" 2>/dev/null \
    | docker run --rm -i "$IMAGE_TAG" node -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(j?.data?.[0]?.max_model_len || "");' || true)"
  [ -n "$CUR_LIVE_LEN" ] || CUR_LIVE_LEN="${VLLM_CUR_MAX_LEN:-163840}"
  NATIVE_CAP="${VLLM_NATIVE_MAX_POS:-262144}"

  # 智能推荐：比当前高一档但不超原生上限（160K -> 196608 (192K)；128K -> 163840 (160K)；<128K -> 131072）
  SUGGEST_LEN="$CUR_LIVE_LEN"
  if [ "$CUR_LIVE_LEN" -lt 131072 ]; then SUGGEST_LEN="131072"
  elif [ "$CUR_LIVE_LEN" -lt 163840 ]; then SUGGEST_LEN="163840"
  elif [ "$CUR_LIVE_LEN" -lt 196608 ]; then SUGGEST_LEN="196608"
  elif [ "$CUR_LIVE_LEN" -lt 262144 ]; then SUGGEST_LEN="262144"
  fi
  if [ -n "$NATIVE_CAP" ] && [ "$SUGGEST_LEN" -gt "$NATIVE_CAP" ]; then
    SUGGEST_LEN="$NATIVE_CAP"
  fi

  info ""
  info "vLLM 当前 max_model_len=${CUR_LIVE_LEN} | 模型原生上限=${NATIVE_CAP} | KV 总容量=${VLLM_KV_TOKENS:-未知}"
  info "常用参考档位：131072 (128K) | 163840 (160K) | 196608 (192K，推荐甜点) | 262144 (256K，满血原生上限)"
  warn "注意：重启海光 DCU 上的 vLLM 容器加载权重+建图通常需 1.5–3 分钟；若新参数导致 OOM/超时，脚本会自动无损回滚原 vLLM 容器。"
  if [ -z "$TARGET_MAX_LEN" ]; then
    TARGET_MAX_LEN="$(ask_default "请输入目标 vLLM MAX_MODEL_LEN（4096 整数倍）" "$SUGGEST_LEN")"
  fi
  printf '%s' "$TARGET_MAX_LEN" | grep -qE '^[0-9]+$' || die "目标 MAX_MODEL_LEN 必须是正整数：$TARGET_MAX_LEN"
  [ "$TARGET_MAX_LEN" -ge 16384 ] || die "目标 MAX_MODEL_LEN 过小（需 >= 16384）：$TARGET_MAX_LEN"
  if [ -n "$NATIVE_CAP" ] && [ "$TARGET_MAX_LEN" -gt "$NATIVE_CAP" ]; then
    die "目标 ${TARGET_MAX_LEN} 超过模型原生 max_position_embeddings (${NATIVE_CAP})，已拒绝！"
  fi
  if [ -n "$VLLM_KV_TOKENS" ] && [ "$TARGET_MAX_LEN" -gt "$VLLM_KV_TOKENS" ]; then
    die "目标 ${TARGET_MAX_LEN} 超过当前 GPU KV Cache 总容量 (${VLLM_KV_TOKENS})，必然 OOM，已拒绝！"
  fi
fi

# ── 4. 最终拍板确认 ───────────────────────────────────────────────────────────
printf '\n'
hr
printf '%s  即将执行的操作确认%s\n' "$C_BOLD" "$C_RESET"
hr
info "  操作模式   : ${MODE}"
info "  备份目录   : ${BACKUP_DIR}"
info "  开物实例   : ${INSTANCE_DIR}（容器: ${KAIWU_CONTAINER:-无}）"
if [ "$MODE" = "raise-and-fix" ]; then
  info "  vLLM 容器  : ${VLLM_CONTAINER}（MAX_MODEL_LEN: ${CUR_LIVE_LEN} -> ${TARGET_MAX_LEN}，失败自动回滚）"
fi
hr

if [ "$ASSUME_YES" -eq 0 ] && [ "$MODE" != "backup" ]; then
  printf '\n  %s确认继续执行吗？请输入大写 YES（其余任意键取消）: %s' "$C_BOLD$C_YELLOW" "$C_RESET"
  IFS= read -r CONFIRM || true
  if [ "$CONFIRM" != "YES" ]; then
    warn "已取消，未改动任何文件或容器。"
    exit 1
  fi
fi

# ── 5. 必做步骤：完整备份 + 生成一键回滚脚本 ──────────────────────────────────
h2 "第 3 步：创建完整配置备份与一键回滚脚本"

mkdir -p "$BACKUP_DIR"
cp -a "${INSTANCE_DIR}/models.yml" "${BACKUP_DIR}/models.yml"
[ -f "${INSTANCE_DIR}/profile/cordis.patch.yml" ] && cp -a "${INSTANCE_DIR}/profile/cordis.patch.yml" "${BACKUP_DIR}/cordis.patch.yml"
[ -f "${INSTANCE_DIR}/instance.json" ] && cp -a "${INSTANCE_DIR}/instance.json" "${BACKUP_DIR}/instance.json"
cp -a "$DIAG_JSON" "${BACKUP_DIR}/before-diagnosis.json"

if [ -n "$VLLM_CONTAINER" ]; then
  docker inspect "$VLLM_CONTAINER" > "${BACKUP_DIR}/vllm-inspect.json"
  if [ -n "$VLLM_COMPOSE_DIR" ] && [ -d "$VLLM_COMPOSE_DIR" ]; then
    mkdir -p "${BACKUP_DIR}/vllm-compose"
    for f in compose.yml compose.yaml docker-compose.yml docker-compose.yaml .env; do
      [ -f "${VLLM_COMPOSE_DIR}/${f}" ] && cp -a "${VLLM_COMPOSE_DIR}/${f}" "${BACKUP_DIR}/vllm-compose/"
    done
  fi
fi

VLLM_BAK_NAME="${VLLM_CONTAINER}-bak-${TS}"
cat > "${BACKUP_DIR}/ROLLBACK-CONTEXT.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
echo "正在回滚开物上下文与压缩配置..."
cp -a "${BACKUP_DIR}/models.yml" "${INSTANCE_DIR}/models.yml"
if [ -f "${BACKUP_DIR}/cordis.patch.yml" ]; then
  cp -a "${BACKUP_DIR}/cordis.patch.yml" "${INSTANCE_DIR}/profile/cordis.patch.yml"
fi
chown 1000:1000 "${INSTANCE_DIR}/models.yml" "${INSTANCE_DIR}/profile/cordis.patch.yml" 2>/dev/null || true

if [ -n "${VLLM_CONTAINER}" ]; then
  if docker ps -a --format '{{.Names}}' | grep -qx "${VLLM_BAK_NAME}"; then
    echo "检测到 vLLM 原容器备份 ${VLLM_BAK_NAME}，正在秒级切回..."
    docker rm -f "${VLLM_CONTAINER}" >/dev/null 2>&1 || true
    docker rename "${VLLM_BAK_NAME}" "${VLLM_CONTAINER}"
    docker start "${VLLM_CONTAINER}"
  elif [ -d "${BACKUP_DIR}/vllm-compose" ] && [ -n "${VLLM_COMPOSE_DIR}" ]; then
    echo "正在恢复 vLLM compose 配置并重启 ${VLLM_COMPOSE_SVC}..."
    cp -a "${BACKUP_DIR}/vllm-compose/." "${VLLM_COMPOSE_DIR}/"
    cd "${VLLM_COMPOSE_DIR}"
    if docker compose version >/dev/null 2>&1; then docker compose up -d --force-recreate "${VLLM_COMPOSE_SVC}"; else docker-compose up -d --force-recreate "${VLLM_COMPOSE_SVC}"; fi
  fi
fi

if [ -n "${KAIWU_CONTAINER}" ]; then
  docker restart "${KAIWU_CONTAINER}" >/dev/null
fi
echo "✔ 回滚完成！"
EOF
chmod +x "${BACKUP_DIR}/ROLLBACK-CONTEXT.sh"
ok "备份已落盘：${BACKUP_DIR}"
ok "一键回滚脚本：${BACKUP_DIR}/ROLLBACK-CONTEXT.sh"

if [ "$MODE" = "backup" ]; then
  h1 "✔ 仅备份模式已完成（未修改任何运行服务）"
  exit 0
fi

# ── 6. （档位 2）尝试提高 vLLM MAX_MODEL_LEN（失败自动回滚原容器）─────────────
if [ "$MODE" = "raise-and-fix" ]; then
  h2 "第 4 步：尝试提高 vLLM 上下文至 ${TARGET_MAX_LEN}（失败自动回滚）"

  VLLM_RAISED=0
  USE_COMPOSE=0
  if [ -n "$VLLM_COMPOSE_DIR" ] && [ -n "$VLLM_COMPOSE_SVC" ] && [ -f "${VLLM_COMPOSE_DIR}/.env" ] && grep -qE '^[[:space:]]*MAX_MODEL_LEN=' "${VLLM_COMPOSE_DIR}/.env"; then
    USE_COMPOSE=1
  fi

  if [ "$USE_COMPOSE" -eq 1 ]; then
    info "检测到 vLLM 由 compose + .env 管理，正在更新 MAX_MODEL_LEN=${TARGET_MAX_LEN} 并重建 ${VLLM_COMPOSE_SVC}..."
    awk -v v="$TARGET_MAX_LEN" '$0 ~ /^[[:space:]]*MAX_MODEL_LEN=/ { print "MAX_MODEL_LEN=" v; next } { print }' \
      "${VLLM_COMPOSE_DIR}/.env" > "${VLLM_COMPOSE_DIR}/.env.tmp.$$"
    mv -f "${VLLM_COMPOSE_DIR}/.env.tmp.$$" "${VLLM_COMPOSE_DIR}/.env"
    if docker compose version >/dev/null 2>&1; then
      (cd "$VLLM_COMPOSE_DIR" && docker compose up -d --force-recreate "$VLLM_COMPOSE_SVC")
    else
      (cd "$VLLM_COMPOSE_DIR" && docker-compose up -d --force-recreate "$VLLM_COMPOSE_SVC")
    fi
  else
    info "检测到 vLLM 为独立 docker run 容器，采用无损克隆重建（先重命名保留原容器 ${VLLM_BAK_NAME} 用于 1 秒自动回滚）..."
    docker stop "$VLLM_CONTAINER" >/dev/null
    docker rename "$VLLM_CONTAINER" "$VLLM_BAK_NAME"

    # 通过 Docker Engine unix socket 100% 原样克隆所有设备/挂载/共享内存/参数，仅改 MAX_MODEL_LEN
    if ! docker run --rm --user 0:0 \
      -v /var/run/docker.sock:/var/run/docker.sock \
      -v "${BACKUP_DIR}/vllm-inspect.json:/tmp/inspect.json:ro" \
      -e "VLLM_NAME=${VLLM_CONTAINER}" \
      -e "TARGET_MAX_LEN=${TARGET_MAX_LEN}" \
      "$IMAGE_TAG" \
      node -e '
const fs = require("node:fs");
const http = require("node:http");

const arr = JSON.parse(fs.readFileSync("/tmp/inspect.json", "utf8"));
const orig = Array.isArray(arr) ? arr[0] : arr;
const targetLen = String(process.env.TARGET_MAX_LEN);

const config = structuredClone(orig.Config || {});
const hostConfig = structuredClone(orig.HostConfig || {});
// 仅在网络模式为 host 时移除 Hostname 避免 Docker 校验冲突
if (hostConfig.NetworkMode === "host") delete config.Hostname;
delete config.Domainname;

// 更新 Env 中的 MAX_MODEL_LEN
let envUpdated = false;
config.Env = (config.Env || []).map(line => {
  if (line.startsWith("MAX_MODEL_LEN=")) { envUpdated = true; return "MAX_MODEL_LEN=" + targetLen; }
  return line;
});
if (!envUpdated) config.Env.push("MAX_MODEL_LEN=" + targetLen);

// 若 Cmd 中写死了具体数字的 --max-model-len <num>，一并替换（保留 "$MAX_MODEL_LEN" 变量引用不动）
const patchArgs = args => {
  if (!Array.isArray(args)) return args;
  const out = [...args];
  for (let i = 0; i < out.length; i++) {
    if (out[i] === "--max-model-len" && i + 1 < out.length && /^\d+$/.test(out[i + 1])) {
      out[i + 1] = targetLen;
    } else if (typeof out[i] === "string") {
      out[i] = out[i].replace(/(--max-model-len[=\s]+)\d+/g, "$1" + targetLen);
    }
  }
  return out;
};
config.Cmd = patchArgs(config.Cmd);
config.Entrypoint = patchArgs(config.Entrypoint);

const payload = { ...config, HostConfig: hostConfig };
if (hostConfig.NetworkMode !== "host" && orig.NetworkSettings?.Networks) {
  const endpoints = {};
  for (const [netName, netObj] of Object.entries(orig.NetworkSettings.Networks)) {
    endpoints[netName] = { Aliases: netObj.Aliases || undefined };
  }
  payload.NetworkingConfig = { EndpointsConfig: endpoints };
}

const body = JSON.stringify(payload);
const req = http.request({
  socketPath: "/var/run/docker.sock",
  path: "/containers/create?name=" + encodeURIComponent(process.env.VLLM_NAME),
  method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
}, res => {
  let text = "";
  res.on("data", c => { text += c; });
  res.on("end", () => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      console.log("CLONED_CONTAINER_OK", text.trim());
      process.exit(0);
    }
    console.error("CLONE_FAILED", res.statusCode, text);
    process.exit(1);
  });
});
req.on("error", e => { console.error(e); process.exit(1); });
req.write(body);
req.end();
'; then
      err "克隆创建新 vLLM 容器失败，正在自动还原原容器 ${VLLM_BAK_NAME}..."
      docker rename "$VLLM_BAK_NAME" "$VLLM_CONTAINER"
      docker start "$VLLM_CONTAINER" >/dev/null
      die "已无损恢复原 vLLM 容器。"
    fi
    docker start "$VLLM_CONTAINER" >/dev/null
  fi

  info "正在等待新 vLLM 就绪（海光 DCU 加载权重与建图通常需 90–180 秒，最长等 270 秒）..."
  NEW_LIVE_LEN=""
  for i in $(seq 1 90); do
    ST="$(docker inspect --format '{{.State.Status}}' "$VLLM_CONTAINER" 2>/dev/null || echo dead)"
    if [ "$ST" = "exited" ] || [ "$ST" = "dead" ]; then
      err "新 vLLM 容器异常退出（可能显存 OOM）！最后 20 行日志："
      docker logs --tail 20 "$VLLM_CONTAINER" >&2 || true
      break
    fi
    NEW_LIVE_LEN="$(curl -fsS --max-time 3 "http://127.0.0.1:${VLLM_PORT}/v1/models" 2>/dev/null \
      | docker run --rm -i "$IMAGE_TAG" node -e 'try{const j=JSON.parse(require("fs").readFileSync(0,"utf8")); console.log(j?.data?.[0]?.max_model_len || "");}catch{}' || true)"
    if [ -n "$NEW_LIVE_LEN" ]; then
      VLLM_RAISED=1
      break
    fi
    printf '.'
    sleep 3
  done
  printf '\n'

  if [ "$VLLM_RAISED" -eq 1 ]; then
    ok "新 vLLM 已就绪！实测 /v1/models 返回 max_model_len = ${NEW_LIVE_LEN}"
  else
    err "提高 vLLM 至 ${TARGET_MAX_LEN} 未能就绪，正在自动回滚至原 vLLM 容器..."
    if [ "$USE_COMPOSE" -eq 1 ]; then
      cp -a "${BACKUP_DIR}/vllm-compose/." "${VLLM_COMPOSE_DIR}/"
      if docker compose version >/dev/null 2>&1; then
        (cd "$VLLM_COMPOSE_DIR" && docker compose up -d --force-recreate "$VLLM_COMPOSE_SVC")
      else
        (cd "$VLLM_COMPOSE_DIR" && docker-compose up -d --force-recreate "$VLLM_COMPOSE_SVC")
      fi
    else
      docker rm -f "$VLLM_CONTAINER" >/dev/null 2>&1 || true
      docker rename "$VLLM_BAK_NAME" "$VLLM_CONTAINER"
      docker start "$VLLM_CONTAINER" >/dev/null
    fi
    info "正在等待原 vLLM 恢复就绪..."
    for i in $(seq 1 90); do
      if curl -fsS --max-time 3 "http://127.0.0.1:${VLLM_PORT}/v1/models" >/dev/null 2>&1; then break; fi
      sleep 3
    done
    ok "原 vLLM 已恢复在线！接下来将按原 vLLM 上限继续配平开物配置（不留残局）。"
  fi
fi

# ── 7. 按当前实测的 vLLM max_model_len 自动配平 models.yml + compaction-basic ─
h2 "第 5 步：按当前实时 vLLM 上限配平开物 models.yml 与 compaction-basic"

docker run --rm --user 0:0 --network host \
  -v "${INSTANCE_DIR}:/inst:${RW_MOUNT_OPT}" \
  "$IMAGE_TAG" \
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const YAML = require("yaml");

function roundDown1024(n) { return Math.max(4096, Math.floor(n / 1024) * 1024); }
function recommendFor(maxModelLen) {
  const safeWindow = roundDown1024(maxModelLen * 0.92);
  let maxTokens, headroom;
  if (maxModelLen >= 229376)      { maxTokens = 32768; headroom = 24576; }
  else if (maxModelLen >= 180224) { maxTokens = 24576; headroom = 16384; }
  else if (maxModelLen >= 131072) { maxTokens = 24576; headroom = 16384; }
  else if (maxModelLen >= 98304)  { maxTokens = 16384; headroom = 12288; }
  else if (maxModelLen >= 65536)  { maxTokens = 12288; headroom = 8192;  }
  else {
    maxTokens = Math.min(8192, roundDown1024(safeWindow * 0.2));
    headroom = Math.min(4096, roundDown1024(safeWindow * 0.15));
  }
  return { contextWindow: safeWindow, maxTokens, headroomTokens: headroom };
}

async function probeModels(baseURL, apiKey) {
  if (!baseURL) return {};
  const url = baseURL.replace(/\/+$/, "") + "/models";
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(url, { headers: apiKey ? { authorization: "Bearer " + apiKey } : {}, signal: ac.signal });
    if (!res.ok) return {};
    const json = await res.json();
    const map = {};
    for (const item of json?.data || []) {
      if (item?.id && Number.isInteger(item.max_model_len) && item.max_model_len > 0) {
        map[item.id] = item.max_model_len;
      }
    }
    return map;
  } catch { return {}; }
  finally { clearTimeout(t); }
}

(async () => {
  const modelsPath = "/inst/models.yml";
  const modelsYml = YAML.parse(fs.readFileSync(modelsPath, "utf8")) || {};
  const credsYml = fs.existsSync("/inst/credentials.yaml")
    ? (YAML.parse(fs.readFileSync("/inst/credentials.yaml", "utf8")) || {})
    : {};
  const refs = credsYml.refs || {};

  let smallestLiveLen = null;
  const summary = [];

  for (const [route, prov] of Object.entries(modelsYml.providers || {})) {
    const apiKey = prov.apiKeyEnv ? refs[prov.apiKeyEnv] : "";
    const liveMap = await probeModels(prov.baseURL, apiKey);
    const liveValues = Object.values(liveMap);

    let provMinWin = null;
    let provMinMax = null;

    prov.models = (prov.models || []).map(entry => {
      const m = typeof entry === "string" ? { id: entry } : { ...entry };
      const liveLen = liveMap[m.id] ?? (liveValues.length === 1 ? liveValues[0] : null);
      if (liveLen) {
        if (smallestLiveLen === null || liveLen < smallestLiveLen) smallestLiveLen = liveLen;
        const rec = recommendFor(liveLen);
        const before = `${m.contextWindow ?? prov.defaultContextWindow ?? "-"}/${m.maxTokens ?? prov.defaultMaxTokens ?? "-"}`;
        m.contextWindow = rec.contextWindow;
        m.maxTokens = rec.maxTokens;
        if (provMinWin === null || rec.contextWindow < provMinWin) provMinWin = rec.contextWindow;
        if (provMinMax === null || rec.maxTokens < provMinMax) provMinMax = rec.maxTokens;
        summary.push({ route, id: m.id, liveLen, before, after: `${m.contextWindow}/${m.maxTokens}`, headroom: rec.headroomTokens });
      } else if (m.contextWindow && m.maxTokens && m.maxTokens >= m.contextWindow) {
        // 即使离线/外部端点未返回 max_model_len，也兜底修复致命的 maxTokens >= contextWindow
        const before = `${m.contextWindow}/${m.maxTokens}`;
        m.maxTokens = Math.min(24576, Math.max(4096, Math.floor(m.contextWindow * 0.2)));
        summary.push({ route, id: m.id, liveLen: null, before, after: `${m.contextWindow}/${m.maxTokens}`, headroom: 16384 });
      }
      return m;
    });

    if (provMinWin !== null) prov.defaultContextWindow = provMinWin;
    if (provMinMax !== null) prov.defaultMaxTokens = provMinMax;
  }

  // 原子写回 models.yml
  const tmpModels = modelsPath + ".tmp." + process.pid;
  fs.writeFileSync(tmpModels, YAML.stringify(modelsYml), "utf8");
  fs.renameSync(tmpModels, modelsPath);

  // 合并更新 profile/cordis.patch.yml 中的 compaction-basic（不破坏其他插件配置）
  const patchDir = "/inst/profile";
  const patchPath = path.join(patchDir, "cordis.patch.yml");
  fs.mkdirSync(patchDir, { recursive: true });
  let rows = fs.existsSync(patchPath) ? YAML.parse(fs.readFileSync(patchPath, "utf8")) : [];
  if (!Array.isArray(rows)) rows = [];
  const globalHeadroom = smallestLiveLen ? recommendFor(smallestLiveLen).headroomTokens : 16384;
  const compactCfg = {
    thresholdRatio: 0.8,
    headroomTokens: globalHeadroom,
    retainRatio: 0.16,
    maxTokens: 8192,
  };
  const idx = rows.findIndex(r => r && r.id === "compaction-basic");
  if (idx >= 0) {
    rows[idx] = { ...rows[idx], id: "compaction-basic", config: { ...(rows[idx].config || {}), ...compactCfg } };
  } else {
    rows.push({ id: "compaction-basic", config: compactCfg });
  }
  const tmpPatch = patchPath + ".tmp." + process.pid;
  fs.writeFileSync(tmpPatch, YAML.stringify(rows), "utf8");
  fs.renameSync(tmpPatch, patchPath);

  for (const s of summary) {
    const [win, maxTok] = s.after.split("/").map(Number);
    const msgB = win - maxTok;
    const thr = Math.floor(Math.min(win * 0.8, msgB - globalHeadroom));
    const ret = Math.floor(msgB * 0.16);
    const pct = s.liveLen ? ((thr / s.liveLen) * 100).toFixed(1) + "%" : "-";
    console.log(`  ✔ ${s.route}/${s.id}: ${s.before} -> ${s.after} (vLLM=${s.liveLen ?? "离线"} | 压缩触发=${thr} [${pct}] | 保留原文=${ret} | headroom=${globalHeadroom})`);
  }
  console.log(`  ✔ 已写入 ${patchPath}: compaction-basic (headroomTokens=${globalHeadroom}, thresholdRatio=0.8, retainRatio=0.16, maxTokens=8192)`);
})();
'

chown 1000:1000 "${INSTANCE_DIR}/models.yml" "${INSTANCE_DIR}/profile/cordis.patch.yml" 2>/dev/null || true

# ── 8. 重启开物容器让所有成员 Host 生效并自检 ─────────────────────────────────
if [ "$NO_RESTART" -eq 0 ] && [ -n "$KAIWU_CONTAINER" ]; then
  h2 "第 6 步：平滑重启开物容器使新上下文与压缩策略立即生效"
  docker restart "$KAIWU_CONTAINER" >/dev/null
  OK_HEALTH=0
  for i in $(seq 1 40); do
    if curl -fsS "http://127.0.0.1:${C_PORT}/health" >/dev/null 2>&1; then OK_HEALTH=1; break; fi
    sleep 2
  done
  [ "$OK_HEALTH" -eq 1 ] || die "重启后等待 http://127.0.0.1:${C_PORT}/health 超时！如需立即回滚请执行：bash ${BACKUP_DIR}/ROLLBACK-CONTEXT.sh"
  ok "开物容器 ${KAIWU_CONTAINER} 已重启就绪！"
fi

h1 "✔ 上下文与压缩配置配平完成！"
info "  备份目录 : ${BACKUP_DIR}"
info "  一键回滚 : bash ${BACKUP_DIR}/ROLLBACK-CONTEXT.sh"
if [ "$MODE" = "raise-and-fix" ] && [ -n "$VLLM_CONTAINER" ] && docker ps -a --format '{{.Names}}' | grep -qx "$VLLM_BAK_NAME"; then
  info "  提示     : 原 vLLM 容器备份 ${VLLM_BAK_NAME} 已停止留存（确认新窗口稳定几天后可手动 docker rm ${VLLM_BAK_NAME} 释放元数据）。"
fi
