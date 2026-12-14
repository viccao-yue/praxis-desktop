# kaiwu praxis-neo 容器化迁移与离线运维手册（openEuler / 海光 x86_64）

本目录提供面向客户内网环境（openEuler 22.03 + 海光 x86_64）的双容器离线部署模板：

- `kaiwu-praxis`：Node 24.21.0 + linux-x64 `workdsh-runtime` + `Noto Sans CJK SC` + `tini`（非 `root` `kaiwu` 用户，UID/GID `1000`），仅监听 `127.0.0.1:39077`。
- `kaiwu-nginx`：`nginx:stable`（`--network host`），对外监听 `80` / `443`，处理 WebSocket (`/api/remote.mux`) 与 SSE 长流式响应。

> **核心隔离红线**
> - **老目录 `/home/kaiwu` 原地保持只读不动**：迁移或测试过程中严禁覆写或修改 `/home/kaiwu` 下任何文件；
> - **新版统一放在独立根目录 `/home/kaiwu-neo/`**：备份放 `/home/kaiwu-neo/backups/`，新版数据卷挂载 `/home/kaiwu-neo/instance/`。若需回退，只需切回 Nginx 端口并重新拉起老 `kaiwu-team`，老数据零损。

---

## 一、在构包机（`10.10.1.61`）制作离线部署包

```bash
# 在仓库根目录执行（同构 Linux x86_64）
node scripts/package-web-docker.mjs \
  --node-image docker.m.daocloud.io/library/node:24.21.0-bookworm-slim \
  --nginx-image docker.m.daocloud.io/library/nginx:stable \
  --apt-mirror http://mirrors.ustc.edu.cn
```

产物默认输出至 `release-out/web-docker-v<ver>/`，包含：
- `kaiwu-praxis-web-v<ver>-linux-x64.tar.gz`
- `kaiwu-nginx-stable-linux-x64.tar.gz`
- `compose.yml`、`nginx.conf.example`、`README.md`、`SHA256SUMS`

---

## 二、客户现场离线加载与交互式数据迁移

### 1. 准备独立目录并校验、加载镜像

```bash
cd /home/kaiwu-neo
sha256sum -c SHA256SUMS

docker load -i kaiwu-praxis-web-v0.2.0-linux-x64.tar.gz
docker load -i kaiwu-nginx-stable-linux-x64.tar.gz

mkdir -p /home/kaiwu-neo/backups /home/kaiwu-neo/instance
chown -R 1000:1000 /home/kaiwu-neo
cp nginx.conf.example nginx.conf
```

### 2. 停止老业务进程并预检（只读扫描，不动老根）

> 离线迁移容器通过 `:ro` 挂载保证内核级只读保护，并以宿主机 `root` 身份读取老目录（兼容老环境可能以不同 UID 运行导致 `~/.agents` 权限为 `0700` 的情况），迁移完成后统一 `chown -R 1000:1000` 赋权给运行容器用户 `kaiwu`。老 `systemd` 服务 `kaiwu-team` 的 `~/.agents` 通常位于 `/home/kaiwu/.agents`（如用 `root` 跑则改为 `/root/.agents`）。

```bash
systemctl stop kaiwu-team

# 仅做只读盘点，不写任何目录
docker run --rm --user 0:0 \
  -v /home/kaiwu/dsh-home:/legacy-dsh-home:ro \
  -v /home/kaiwu/.agents:/legacy-agents:ro \
  kaiwu-praxis-web:0.2.0 \
  node scripts/migrate-legacy-web.mjs \
    --source /legacy-dsh-home \
    --agents-home /legacy-agents \
    --scan
```

### 3. 运行交互式离线迁移向导（`-it`）

> 请根据现场实际运行老版的用户确认 `--agents-home` 挂载路径（本机基准为 `/home/kaiwu/.agents`）。

```bash
docker run --rm -it --user 0:0 \
  -e TS="$(date +%Y%m%d-%H%M%S)" \
  -v /home/kaiwu/dsh-home:/legacy-dsh-home:ro \
  -v /home/kaiwu/.agents:/legacy-agents:ro \
  -v /home/kaiwu-neo:/var/lib/kaiwu-neo:Z \
  kaiwu-praxis-web:0.2.0 \
  sh -c 'node scripts/migrate-legacy-web.mjs \
    --source /legacy-dsh-home \
    --agents-home /legacy-agents \
    --backup-dir "/var/lib/kaiwu-neo/backups/${TS}" \
    --target /var/lib/kaiwu-neo/instance && \
    chown -R 1000:1000 /var/lib/kaiwu-neo'
```

向导将展示完整盘点清单，按需确认：账号 ID 规范化与改名、孤儿知识库/会话归属、`scope=personal` 知识库（批量并入或逐库勾选）、LLM/Embedding 端点及 `dsh-mineru` 开关，并在 `[y/N]` 确认后把决策保存至 `/home/kaiwu-neo/backups/<TS>/migration-plan.json`、冷备两处老目录、输出全新 `/home/kaiwu-neo/instance` 与《迁移报告》`/home/kaiwu-neo/instance/migration-report.md`。

> **可复现续跑**：若中断或微调策略，可编辑该 `migration-plan.json` 后清掉半成品 `/home/kaiwu-neo/instance/*`，执行：
> `node scripts/migrate-legacy-web.mjs ... --plan /var/lib/kaiwu-neo/backups/<TS>/migration-plan.json --yes`

---

## 三、启动服务与日常运维

> 说明：如环境安装了独立二进制 `docker-compose`（如 openEuler 本机），使用下面命令；若为 Docker Compose v2 插件版，将 `docker-compose` 替换为 `docker compose`。

```bash
# 如旧容器 kaiwu-nginx 仍在占用 80 端口，先替换（旧版反代配置文件仍留在 /home/kaiwu/nginx/ 不动）
docker rm -f kaiwu-nginx || true

cd /home/kaiwu-neo
docker-compose up -d

# 健康检查
curl -fsS http://127.0.0.1:39077/health | head -c 500
docker-compose ps
docker-compose logs -f kaiwu-praxis
```

如迁移报告提示存在未激活账号（`initial-otps.txt`），管理员查看：

```bash
cat /home/kaiwu-neo/instance/initial-otps.txt
```

### 如需外置 HTTPS

修改 `/home/kaiwu-neo/nginx.conf` 打开 `443 ssl` 段配置（并确保透传 `proxy_set_header X-Forwarded-Proto https;`），然后重启 Nginx：

```bash
docker-compose restart kaiwu-nginx
```

若反代链无法透传 `X-Forwarded-Proto`，在 `compose.yml` 对应目录设置环境变量 `KAIWU_EXTRA_ARGS="--secure-cookie"` 并 `docker-compose up -d`。

---

## 四、升级与回退方案

### 升级新版镜像

```bash
docker load -i kaiwu-praxis-web-v<new>-linux-x64.tar.gz
# 修改 compose.yml 或 env 中的 KAIWU_WEB_IMAGE 标签后：
docker-compose up -d
# 数据全在 /home/kaiwu-neo/instance 卷内，容器重建零丢失。
```

### 秒级回退老版本（零数据风险）

```bash
cd /home/kaiwu-neo
docker-compose down

# 重新拉起老版本（老数据与老配置始终原封不动留在 /home/kaiwu）
systemctl start kaiwu-team
docker run -d --name kaiwu-nginx --restart unless-stopped --network host \
  -v /home/kaiwu/nginx/kaiwu.conf:/etc/nginx/conf.d/kaiwu.conf:ro \
  docker.m.daocloud.io/library/nginx:stable
```
