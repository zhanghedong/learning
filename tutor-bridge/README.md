# tutor-bridge（Mac mini 反向 WebSocket 执行桥）

运行在家里 Mac mini 上的 Go 单二进制守护进程：主动通过 WSS 反连公网 `review-api`，接收学生答疑任务，在 Docker 沙盒或隔离目录中调度 `codex` / `agy`（支持交叉并发），并将回答逐字流式推回云端。

## 1. 本地联调（Mock 模式，零配额消耗）

```sh
# 终端 1：启动云端 Go Server（开启 AI_WORKER_SECRET）
cd server
REVIEW_CODE_SECRET=dev-secret-at-least-32-bytes-long-0001 \
AI_WORKER_SECRET=dev-worker-secret \
go run ./cmd/review-api

# 终端 2：启动 Mac mini Bridge
cd tutor-bridge
TUTOR_SERVER_WS_URL=ws://127.0.0.1:3108/api/v1/ai/worker/ws \
AI_WORKER_SECRET=dev-worker-secret \
ENGINES=mock \
MAX_CONCURRENCY=2 \
go run ./cmd/tutor-bridge
```

## 2. 生产运行（Mac mini + Docker 模式 A）

构建沙盒镜像：

```sh
cd tutor-bridge
docker build -t tutor-codex:latest -f docker/Dockerfile.codex .
```

编译单文件二进制并启动（`codex` 与 `agy` 交叉并发）：

```sh
cd tutor-bridge
go build -o bin/tutor-bridge ./cmd/tutor-bridge

TUTOR_SERVER_WS_URL=wss://review.studynote.me/api/v1/ai/worker/ws \
AI_WORKER_SECRET="<与服务端一致的随机密钥>" \
WORKER_ID=mac-mini-home \
ENGINES=codex,agy \
MAX_CONCURRENCY=2 \
TEMPLATE_DIR="$(pwd)/template" \
CODEX_DOCKER_IMAGE=tutor-codex:latest \
CODEX_AUTH_HOST_DIR="$HOME/.codex" \
AGY_CMD="agy chat --stream -" \
caffeinate -s ./bin/tutor-bridge
```

## 3. 环境变量说明

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `TUTOR_SERVER_WS_URL` | `ws://127.0.0.1:3108/api/v1/ai/worker/ws` | 云端 Go Server Worker WS 地址 |
| `AI_WORKER_SECRET` | （必填） | 与 Go Server `.env` 一致的鉴权密钥 |
| `WORKER_ID` | `mac-mini-home` | 节点标识（记录在评估日志中） |
| `ENGINES` | `mock` | 逗号分隔可用引擎，如 `codex,agy` |
| `MAX_CONCURRENCY` | `2` | 最大并发槽位数（建议 2~3） |
| `TEMPLATE_DIR` | `./template` | 精简 `AGENTS.md` 与必要 Skill 模板目录 |
| `CODEX_DOCKER_IMAGE` | 空（直跑） | 非空时启用模式 A（全量 Docker 沙盒） |
| `CODEX_AUTH_HOST_DIR` | 空 | 宿主机 Codex 认证目录（只读挂载进容器） |
| `AGY_DOCKER_IMAGE` | 空（直跑） | 非空时 AGY 也跑在 Docker 沙盒中 |
| `ENGINE_TIMEOUT_SEC` | `300`（最小有效值） | 答疑连续无生成进展的超时秒数，有进展时重新计时 |
| `OSS_ENDPOINT` / `OSS_BUCKET` / `OSS_ACCESS_KEY_ID` / `OSS_ACCESS_KEY_SECRET` | 空 | 可选；配置后会自动把 Agent 在 `./out/` 下生成的函数/几何配图上传 OSS 并回传 App |

## 4. Admin 模型选择

启用 `ENGINES=magpie` 后，Bridge 会向 API 上报默认 Responses 模型和支持图片输入的 Muse Ember 聊天模型。可通过 `MAGPIE_MODELS` 补充已在 Magpie 验证的模型。额外模型使用 Magpie 的 Responses 接口，例如：

```sh
MAGPIE_MODELS='[{"id":"provider/model-id","images":false}]'
```

同一模型 ID 可在列表里标注它是否支持图片。更新环境变量并重启 Bridge 后，在 Admin 的「AI 服务」页重新读取线路即可看到新模型。
