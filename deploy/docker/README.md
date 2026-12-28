# kaiwu praxis-neo Docker 离线部署包

面向 Linux x86_64（海光 / openEuler 等）生产环境的离线容器部署模板；宿主机**无需手动创建 `kaiwu` 用户**，也不写入 `/home`。

完整部署、老版本离线迁移、日常启停、HTTPS 接入与排障手册请直接阅读：**[部署与运维指南.md](部署与运维指南.md)**。

## 极速上手

```bash
chmod +x deploy.sh

# 场景 1：全新服务器一键部署并打印首启 owner 口令
./deploy.sh

# 场景 2：从老版 praxis_web 首次迁移上线（先停老服 → 先迁移 → 再启新服）
systemctl stop kaiwu-team || true
./deploy.sh migrate --source /home/kaiwu/dsh-home --agents-home /home/kaiwu/.agents
./deploy.sh --replace-old-nginx

# 场景 3：现网 M6 一键跨代升级至 M10（全景只读盘点过目拍板 -> 停 M6 -> 冷备 + ROLLBACK.sh -> 迁移 -> 上 80）
bash m6-to-m10.sh

# 场景 4（备用）：从最老版 Legacy (/home/kaiwu) 两段直通升级至 M10（含交互向导与损益告知）
bash legacy-to-m10.sh

# 场景 5（Mac 电脑远程一键推送并启动迁移）：插入 U 盘后在 Mac 终端输入服务器 IP/账号/密码一步到位
bash mac-deploy.sh

# 场景 6（vLLM × 开物上下文与自动压缩配平）：体检 + 仅备份 / 尝试提高 vLLM 并修复 / 只修复开物配置
bash fix-vllm-context.sh

# 日常运维（upgrade 只传业务镜像 kaiwu-praxis-web-v<版本>-linux-x64.tar.gz；升级前先备份，详见指南 7.2）
./deploy.sh status | logs | stop | start | restart | rotate-owner | upgrade <业务镜像.tar.gz>
```
