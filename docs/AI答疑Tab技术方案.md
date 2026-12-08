# 竹简「AI 答疑」Tab 技术方案

> **适用范围**：十来人小范围验证阶段（初高中图文答疑 + 启发式系统提示词 + 工具辅助验算/画图）  
> **现有技术栈**：Expo 58 / React Native 0.88（`mobile/`） + Go 1.27 / SQLite（`server/`，`https://review.studynote.me`） + 阿里云 OSS + 家里 Mac mini（Docker + `codex` / `agy`）

---

## 1. 整体架构设计

采用 **「云端 Go Server 居中调度 + Mac mini 主动 WSS 长连接反连 + App 原生 WebSocket 流式接收」** 架构。Mac mini 无需公网 IP，也不对外暴露任何家庭网络端口。

```mermaid
flowchart LR
    subgraph App["竹简 App (Expo / RN)"]
        UI["AI 答疑 Tab\n拍照/选图 + 教学模式切换\n离线 KaTeX 公式渲染"]
        WS_C["原生 WebSocket 客户端"]
    end

    subgraph Cloud["云端 (review.studynote.me)"]
        OSS["阿里云 OSS\n专用 Bucket 存题目与配图"]
        Nginx["Nginx\nWSS 升级 + 关缓冲"]
        Go["Go Server\nSQLite + Hub + 任务队列 + 评估日志"]
    end

    subgraph Home["家里 Mac mini (Go Bridge)"]
        Bridge["tutor-bridge (Go)\nWSS 反连 + Worker Pool(2~3)"]
        Docker["Docker 容器沙盒 (模式 A)\n非 root + 独立临时目录 + 资源限额"]
        Codex["Codex CLI\n精简 Skill"]
        Agy["AGY CLI\n精简 Skill"]
    end

    UI -- "1. 请求预签名URL & 直传压缩图" --> OSS
    WS_C <-- "2. WSS 双向流式通信" --> Nginx
    Nginx <-- "反代" --> Go
    Go <-- "3. 反向 WSS 长连接\n(Mac mini 主动建连+心跳)" --> Bridge
    Bridge -- "4. 下载题目图片" --> OSS
    Bridge --> Docker
    Docker --> Codex
    Docker --> Agy
    Docker -- "5. 生成几何/函数配图回传" --> OSS
```

### 核心设计原则
1. **数据全在云端，Mac mini 无状态**：所有会话、消息、图片 URL、提示词与引擎评估指标均存在 `server/` 的 SQLite 中。未来随时可以无缝把执行引擎从 Mac mini 切换/降级为商业大模型 API，App 端零改动。
2. **协议解耦**：Go Server 只定义标准的 `task.dispatch` / `task.delta` / `task.done` 协议，不关心 Mac mini 底层跑的是 `codex`、`agy` 还是商业 API。

---

## 2. 关键技术与产品决策

### 2.1 安全隔离：模式 A（全量进 Docker）+ 精简 Skill 模板
* **全量 Docker 隔离**：每个答疑任务在受限 Docker 容器内执行（非 root 用户、挂载本次任务独立的临时目录 `/work/task-<id>`、限制 `--cpus=2 --memory=2g --pids-limit=128`），无法触碰 Mac mini 宿主机个人代码、SSH 密钥或主目录。
* **按需精简 Skill 提速**：为答疑准备极简工作区模板，仅包含精简版 `AGENTS.md`（教学风格约束、LaTeX 输出规范）与 1~2 个必要教学工具（如 Python `sympy`/`matplotlib` 验算和画图），不加载全量开发 Skill，显著降低首字延迟（TTFT）并减少无关工具误触发。

### 2.2 双引擎交叉调度（`codex` / `agy`）与效果评估记录
* **轻量 Worker Pool（零冲突）**：`tutor-bridge` 维护固定并发槽位（默认 `MAX_CONCURRENCY = 2`，可配置为 `3`），每个槽位绑定独立配置目录与引擎类型（例如 Slot 1 跑 `codex`，Slot 2 跑 `agy`），避免并发下共享 auth 文件或 Magpie 切号竞态冲突。超出并发时进入 Go Server 内存 FIFO 队列，并实时推送 `queued` 与排队位次给 App。
* **全链路评估埋点（便于后期对比选型）**：在 SQLite `ai_messages` / `ai_task_runs` 中记录每次生成的：
  * `engine_used`（`codex` / `agy` / `mock`）
  * `worker_id`（节点标识）
  * `mode`（`socratic` / `explain`）
  * `ttft_ms`（首字延迟，毫秒）
  * `duration_ms`（总耗时，毫秒）
  * `status`（`completed` / `cancelled` / `failed`）与 `error_code`
  * `feedback`（App 端预留 👍 / 👎 轻量评价，跑一段时间直接 SQL 对比两个引擎的速度、稳定性和满意度）

### 2.3 模式切换：不做学科胶囊，只做「教学模式」切换
* **学科无需手动选择**：`codex` / `agy` 背后的多模态模型能准确自动识别数学、物理、化学、英语、语文等学科，让孩子每次选学科反而增加操作摩擦。
* **保留极简 2 模式切换胶囊**（直接解决家长痛点与学生真实场景）：
  1. **`启发引导`（默认）**：苏格拉底式讲题，不直接抛最终答案，先肯定思路、点出关键卡点、给下一步提示。
  2. **`直接精讲`**：适合做完题检查批改或彻底没思路时，直接指出步骤错误并给出完整规范解析。

### 2.4 Markdown + 数学公式渲染（离线 WebView + KaTeX）
初高中数理化充斥分数 `\frac`、根号 `\sqrt`、方程组 `\begin{cases}`、化学方程式 `\xrightarrow`、几何符号与表格，纯 RN 原生正则渲染极易错位或崩溃。

* **推荐方案**：采用 **`react-native-webview` + 本地打包离线 `markdown-it` + `KaTeX`**（零外网 CDN 依赖，毫秒级渲染）。
* **关键工程细节**：
  1. **流式无闪烁更新**：流式接收 `task.delta` 时，通过 `webViewRef.current.injectJavaScript(...)` 增量更新 DOM，而非重载整个 HTML。
  2. **多定界符兼容**：统一预处理模型可能输出的 `$...$`、`$$...$$`、`\(...\)`、`\[...\]`。
  3. **未闭合公式容错**：流式输出半截（例如刚吐到 `$$\frac{1}{` 尚未闭合）时，暂缓解析未闭合尾部为纯文本，闭合后立即渲染成公式，避免满屏红色报错。
  4. **高度自适应与主题同步**：内容渲染后通过 `ResizeObserver` 将精确高度 `postMessage` 给 RN 撑开气泡，同时注入当前竹简 `ThemeProvider` 的亮/暗色 CSS 变量。
  5. **性能控制**：纯文本/无公式消息走原生 `Text`，仅含 Markdown/LaTeX 的 AI 回复气泡走离线 KaTeX WebView（或在长对话中复用列表渲染）。

---

## 3. 通信协议设计（WebSocket 全双工）

复用现有账号体系（`Authorization: Bearer <token>`），在 Go Server 新增两条 WebSocket 端点：

1. **App 端连接**：`wss://review.studynote.me/api/v1/ai/ws`（校验用户登录 Token；同时支持 `?token=` 兜底以兼容部分客户端握手限制）
2. **Mac mini Bridge 连接**：`wss://review.studynote.me/api/v1/ai/worker/ws`（Header `X-AI-Worker-Secret: <AI_WORKER_SECRET>`）

### 3.1 消息帧格式（JSON）

#### App → Go Server
```json
// 发送提问
{
  "type": "chat.send",
  "client_msg_id": "uuid-v4",
  "session_id": "sess_123",          // 可选，为空时自动创建新会话
  "mode": "socratic",                // "socratic"(启发引导) | "explain"(直接精讲)
  "engine": "auto",                  // 可选: "auto" | "codex" | "agy"（默认 auto）
  "text": "老师，这道二次函数第二问我卡住了",
  "images": ["https://oss.example.com/tutor/u1/20261208/abc.jpg"]
}

// 停止生成
{
  "type": "chat.cancel",
  "task_id": "task_456"
}
```

#### Go Server → Mac mini Bridge
```json
// 分发任务
{
  "type": "task.dispatch",
  "task_id": "task_456",
  "session_id": "sess_123",
  "mode": "socratic",
  "engine": "auto",
  "system_prompt": "你是耐心的初高中学科辅导老师……",
  "history": [
    {"role": "user", "text": "...", "images": []},
    {"role": "assistant", "text": "..."}
  ],
  "current": {
    "text": "老师，这道二次函数第二问我卡住了",
    "images": ["https://oss.example.com/tutor/u1/20261208/abc.jpg"]
  }
}

// 取消任务
{
  "type": "task.cancel",
  "task_id": "task_456"
}
```

#### Mac mini Bridge → Go Server → App（实时透传）
```json
// Worker 上线注册（仅 Bridge -> Go Server）
{"type": "worker.hello", "worker_id": "mac-mini-home", "engines": ["codex", "agy"], "max_concurrency": 2}

// 状态更新（queued / thinking / tool / streaming）
{"type": "task.status", "task_id": "task_456", "session_id": "sess_123", "status": "thinking", "detail": "正在看图分析题目...", "queue_pos": 0}

// 逐字增量输出（Bridge 每 40ms 合并推送）
{"type": "task.delta", "task_id": "task_456", "session_id": "sess_123", "seq": 12, "delta": "我们先看条件中的抛物线顶点..."}

// 工具生成的配图（上传阿里云 OSS 后回传）
{"type": "task.attachment", "task_id": "task_456", "session_id": "sess_123", "kind": "image", "url": "https://oss.example.com/tutor/out/fig1.png"}

// 完成（Go Server 落库完整消息与评估指标）
{"type": "task.done", "task_id": "task_456", "session_id": "sess_123", "message_id": "msg_789", "engine_used": "codex", "ttft_ms": 1820, "duration_ms": 4820}

// 异常
{"type": "task.error", "task_id": "task_456", "session_id": "sess_123", "code": "WORKER_OFFLINE", "message": "答疑老师暂时离线，请稍后再试"}
```

---

## 4. 阿里云 OSS 图片上传链路（Phase 2）

1. **客户端压缩**：App 拍题或选图后，使用 `expo-image-manipulator` 将长边压至 `1600px`、JPEG 质量 `0.8`（约 200~400KB）。
2. **预签名直传**：App 调 `POST /api/v1/ai/uploads/presign` → Go Server 签发阿里云 OSS 5 分钟有效 `PUT` 预签名 URL → App 直传 OSS → 拿到 `object_key` / 签名读 URL 发起提问。
3. **生命周期**：阿里云 OSS 专用 Bucket 配置 90 天生命周期规则，控制存储费用。

---

## 5. 各端改造清单

### 5.1 Go 服务端（`server/`）
* **数据库迁移**：`server/migrations/009_ai_tutor.sql`（`ai_sessions`、`ai_messages`、`ai_task_runs`）。
* **依赖**：新增 `github.com/coder/websocket`。
* **核心模块**：`server/internal/api/ai_tutor.go` + `server/internal/api/ai_hub.go`（WS Hub、Worker 路由、FIFO 队列、会话与消息 CRUD、评估指标落库、点赞/点踩反馈接口）。
* **HTTP 包装兼容**：`responseRecorder` 实现 `Unwrap() http.ResponseWriter` 以支持 WebSocket Hijack。
* **Nginx 配置**：更新 `server/deploy/nginx.conf.example`，为 `/api/v1/ai/ws` 与 `/api/v1/ai/worker/ws` 增加 `Upgrade`/`Connection`、`proxy_read_timeout 3600s`、`proxy_buffering off`。

### 5.2 Mac mini Bridge（`tutor-bridge/`，Go 实现）
* 独立 Go 模块 `tutor-bridge/`，可编译为单文件二进制并通过 macOS `launchd` + `caffeinate -s` 后台常驻运行。
* **核心能力**：
  * 自动反连 Go Server WSS + 指数退避断线重连 + 25s 心跳；
  * Worker Pool（可配 `MAX_CONCURRENCY=2..3`，`codex` / `agy` 交叉分流）；
  * 引擎适配器（`CodexAdapter`、`AgyAdapter`、`MockAdapter` 用于本地联调，支持一键切 Docker 模式执行）；
  * 输出流清洗 + 40ms delta 节流推送 + 任务取消（`context.CancelFunc` 立即终止子进程/容器）。

### 5.3 竹简移动端（`mobile/`，Phase 2 & 3）
* `FloatingNav` 新增「答疑」Tab（`mobile/src/app/tutor.tsx`）。
* 原生 `WebSocket` 封装 + 断线重连 + 历史记录同步。
* 拍照/选图压缩 + 阿里云 OSS 直传 + 教学模式切换（`启发引导` / `直接精讲`）。
* 离线 WebView + KaTeX + markdown-it 公式渲染组件 + 👍/👎 反馈按钮。

---

## 6. 分阶段落地计划

| 阶段 | 目标 | 核心交付 |
| :--- | :--- | :--- |
| **Phase 1：云端 ↔ Mac mini 流式链路跑通** | 完成 Go Server WS Hub/队列/落库 + Go 版 `tutor-bridge`（支持 `codex`/`agy`/`mock` 与 Docker 模板）+ 完整自动化测试 | Mac mini 反连成功、并发排队、逐字流式推送、评估指标落库、取消任务全链路通过 `go test -race` |
| **Phase 2：OSS 图文 + App「答疑」Tab** | 接入阿里云 OSS 预签名直传 + Expo「答疑」Tab + 离线 KaTeX 公式渲染 + 启发/精讲双模式 | 真机拍照一道初高中题，流式看到带公式排版与启发引导的回复 |
| **Phase 3：Docker 沙盒与工具画图打磨** | 完善 `codex`/`agy` 精简 Skill Docker 镜像、Python 验算画图自动上传 OSS 回传、评估统计视图 | 3 并发压测稳定、数理化公式与几何配图完美展示 |
