# 私密对聊（E2EE）设计方案

> **状态**　修订稿，待复审。基于竹简 `review` 仓库 `a99543e`，下文描述拟实现的行为。
>
> **目标**　让固定的两个人在手机和 iPad 上收发文字、图片、语音和视频。消息内容由客户端加密，服务端负责身份与房间授权、密文同步、加密备份和媒体访问管理。

## 1. 产品边界与安全承诺

### 1.1 用户会看到什么

- 已登录且有资格的用户从「我的 → 关于竹简」进入彩蛋页，在 App 原生输入框输入房间暗号。首版提供默认主题，后续可切换圣诞、情人节、生日等主题。
- 第一次使用时设置独立的**恢复口令**，两个人各自核对安全码后发送。先到的人可以先完成设置，等待对方开启。日常在已解锁的同一登录会话内复用本机身份。
- 在线通过 WebSocket 获知变化，断线或回到前台后自动补齐。每个账号可以在多台设备登录，每台设备分别进入房间。一个账号可加入多个双人房间，每个房间的两位成员固定。
- 换机后先恢复可用的身份，再同步历史消息。缩略图随消息解密，原图、录音和视频按需下载。已缓存的密文可复用。
- 首版进入房间必须联网，断线时已打开的会话可在授权有效期内继续查看已加载内容、暂存待发消息。授权到期或退出后锁定。暂不做群聊、实时通话、APNs/FCM、已读回执和跨设备草稿。

### 1.2 谁能看到什么

| 位置 | 允许持有 | 边界 |
| --- | --- | --- |
| 已解锁的客户端 | 本人的身份私钥、解密后的消息及播放所需的临时文件 | 私钥以设备安全存储保护，明文只用于当前用户的显示、录制和播放 |
| Go 与 SQLite | 账号、房间成员和备注、暗号哈希、设备会话、历史公钥、加密保险箱、密文信封、事件序号、时间及媒体关联 | 不接收恢复口令、明文私钥、正文、文件名、缩略图、媒体密钥和具体媒体类型 |
| 私有 OSS | 不含原文件名的对象路径、密文字节、大小及访问元数据 | 禁止公开读，服务端可知道某消息有关联媒体 |
| 管理后台 | 获授权范围内的房间成员、启停状态、主题、管理操作记录 | 处理设置时输入的暗号，不提供暗号回显、消息、保险箱或媒体浏览能力 |

**承诺的条件。** 在客户端可信、身份已核对、恢复口令与设备密钥妥善保管的前提下，竹简服务端和 OSS 只持有聊天内容的密文。加密备份的保护依赖恢复口令强度。服务端仍能观察通信关系、时间和大小，无法保证数据始终可用。当前方案让同账号设备共享身份并支持历史恢复，不承诺前向保密、设备失陷后自动恢复安全性或远程抹除对方已有副本。

“撤回”表示服务端停止分发并通知客户端清除对应内容。对方已保存的副本、离线设备尚未处理的记录、系统备份和未过期的临时地址各有独立生命周期。屏幕保护范围见第 5 节。

## 2. 系统边界和关键流程

### 2.1 加入房间

```mermaid
flowchart TD
    A["已登录且获准显示入口"] --> B["WebView 展示主题，原生控件收集暗号"]
    B --> C{"POST /enter 通过？"}
    C -- "否" --> B
    C -- "是" --> D{"本账号有保险箱？"}
    D -- "否" --> E["设置恢复口令，再认证后创建身份与保险箱"]
    E -- "另一设备已创建" --> F["重新读取房间状态"]
    F --> G["使用已有保险箱恢复"]
    D -- "是" --> H{"本机身份、账号、设备会话与版本匹配？"}
    H -- "否" --> G
    H -- "是" --> I["检查双方当前身份"]
    E -- "创建成功" --> I
    G -- "解锁成功" --> I
    G -- "解锁失败" --> P{"能否重试或用已解锁设备更换口令？"}
    P -- "是" --> F
    P -- "否" --> Q["保留原保险箱，提示历史损失，允许退出"]
    Q -- "本人选择重置" --> R["重新验证账号，二次确认并设置新口令"]
    R -- "重置成功，旧授权失效" --> B
    I --> J{"对方已开启？"}
    J -- "否" --> K["等待对方，收到更新后刷新状态"]
    K -- "刷新后" --> I
    J -- "是" --> L{"本设备已核对当前双方身份？"}
    L -- "否" --> M["暂停发送，显示安全码并由本人确认"]
    L -- "是" --> N["允许发送并持续同步"]
    M -- "一致" --> N
    M -- "不一致" --> O["保持锁定，允许退出或重新核对"]
    N -- "任一身份变更" --> I
```

授权通过即可订阅房间更新。私钥解锁后允许同步历史密文，核对前不展示未确认身份的新内容。断线期间错过通知时，通过重新读取房间状态和事件补拉恢复。任何步骤遇到登录或房间授权失效均先锁定。

### 2.2 发送与同步

```mermaid
sequenceDiagram
    participant A as A 的手机
    participant S as Go 服务
    participant O as 私有 OSS
    participant B as B 和 A 的其他获准设备
    A->>S: 检查房间授权和双方身份版本
    opt 图片、语音或视频
        A->>S: 预留 mediaId
        S-->>A: mediaId 与短期 PUT 地址
        A->>A: 使用 mediaId 分块加密
        A->>O: 上传密文
        A->>S: 确认上传
        S->>O: 核对对象与密文大小
        S-->>A: ready
    end
    A->>A: 加密消息，媒体密钥仅写入信封内部
    A->>S: POST messages，携带 messageId 和双方版本
    S->>S: 事务内校验并保存消息、关联媒体、追加事件
    S-->>A: messageId 与事件序号
    S-->>B: WS 通知房间有更新
    B->>S: 从已落库的游标分页读取事件
    S-->>B: 事件、密文信封及历史公钥引用
    B->>B: 事务合并消息与游标，按页解密
    opt 用户打开媒体
        B->>S: 申请短期 GET 地址
        B->>O: 下载密文
        B->>B: 验证完整性后展示或播放
    end
```

### 2.3 换机示例

A 与 B 聊天时双方均为第 1 版身份。B 丢失设备后重置为第 2 版，随后 A 换机。

```mermaid
sequenceDiagram
    participant A as A 的新手机
    participant S as Go 服务
    A->>S: 登录并通过房间暗号
    S-->>A: A 的保险箱、A1 和 B2 的当前公钥
    A->>A: 用恢复口令在本机解锁 A1
    A->>S: 从序号 0 分页拉取历史
    S-->>A: 旧消息标记 A1/B1，附 B1 历史公钥
    A->>A: 用 A1 私钥与 B1 公钥读取旧消息
    A->>A: 单独核对当前 A1/B2 的安全码
    A->>S: 按 A1/B2 发送新消息
```

A 的恢复不依赖 B 保有旧设备。若 B 已失去第 1 版私钥且无法恢复，B 的新设备只显示对应历史不可恢复的占位。历史公钥的存在不能代替自己的私钥。历史消息附带的旧身份不自动成为当前已核对身份。

### 2.4 代码归属

| 位置 | 拟承担的职责 |
| --- | --- |
| `mobile/src/app/private-chat.tsx`、`mobile/src/features/privateChat/` | 独立路由，按 `crypto`、`storage`、`api`、`hooks`、`components` 分层。密钥、保险箱、文件、事件同步和录音各自封装 |
| [AboutReview.tsx](../mobile/src/components/AboutReview.tsx)、[AuthProvider.tsx](../mobile/src/auth/AuthProvider.tsx)、[根布局](../mobile/src/app/_layout.tsx) | 入口、直接路由守卫、身份切换清理、失效通知和原生隐私遮罩 |
| `server/internal/privatechat/` | `handler.go`、`store.go`、`ws.go`、`oss.go` 和测试。包只依赖窄接口与数据库，不反向导入 `api` |
| [api.go](../server/internal/api/api.go)、[store.go](../server/internal/api/store.go)、`server/migrations/018_private_chat.sql` | 注册路由，适配会话、重新认证、权限、OSS 及会话失效回调，登记迁移 |
| [web/admin/](../web/admin/)、`web/easter-eggs/` | 房间和主题管理、受控静态模板，网页不持有聊天权限 |
| [正式 Nginx 配置](../deploy/nginx/review.studynote.me.conf)、[部署示例](../server/deploy/nginx.conf.example) | 私聊 WebSocket 代理、超时与日志策略 |

## 3. 身份、保险箱与端到端加密

### 3.1 一份账号身份，多台有独立会话的设备

每个账号只允许一个当前身份版本 `keyVersion`。同一账号的手机与 iPad 恢复同一份身份私钥，登录、房间授权、设备撤销和本地核对状态则分别管理。房间创建时按用户 ID 的二进制字典序固定 A、B，双方发消息都按这个顺序填写 `keyVersionA`、`keyVersionB`，与发送方向无关。

- **历史公钥**按 `(userId, keyVersion)` 永久区分，只追加，不允许覆盖或复用版本号。保留到相关账号与历史按保留策略删除。读取事件时按页带回所引用的公钥，客户端缓存同一版本时必须核对公钥一致性。
- **当前保险箱**每个账号一行。`vaultRevision` 表示备份修订号，每次写入都递增，包括更换口令。单纯改口令不改变身份版本。
- **设备会话**对应一次竹简登录在私聊内的登记。`deviceId` 由服务端生成，绑定登录会话，不能用客户端自报的机型或设备名证明身份。撤销只影响这次登录的私聊资格，不退出用户的学习账号。

### 3.2 首次设置、换机和重置

1. `POST /enter` 一次返回 `myVault`、双方当前公钥和版本。尚未创建的部分返回 `null`。网络失败或字段缺失不得当作未创建。
2. 首次创建时，原生界面提示保存独立恢复口令并二次确认，提交前重新验证竹简账号。建议默认生成高强度随机口令，允许自选至少 15 个字符的长口令，拒绝常见弱口令。不要复用彩蛋暗号或账号密码。客户端生成身份密钥对，先在安全存储中暂存，再提交公钥与加密保险箱。服务端事务只允许一个创建者成功。
3. 新设备输入恢复口令，本地解密并核对账号、版本、修订号和私钥对应的公钥。核对通过后才写入本机安全存储。解锁失败保留云端原件，允许重试，不自动创建或重置。
4. 日常进入前检查 `账号范围 + deviceId + 身份版本 + 公钥`。仅备份修订号变更时刷新状态，禁用基于旧修订的写入。身份版本变化时停止发送，重新解锁并核对。重装、切号、切换服务器、重新登录均不能靠残留的 Keychain 条目跳过校验。

| 操作 | 写入前提与版本规则 | 对历史和设备的影响 |
| --- | --- | --- |
| 首次创建 | 期望版本和修订号均为 0，成功后均为 1 | 并发失败者丢弃未启用的密钥，读取胜出者的保险箱 |
| 修改或重新设置恢复口令 | 本机已解锁完整密钥集，重新验证竹简账号。身份版本不变，修订号加 1 | 用新口令和新随机参数重新封装全部现有密钥，旧设备仍持有原身份 |
| 撤销某台设备 | 重新验证竹简账号并指定自己的目标会话 | 标记撤销，作废该会话全部房间授权并断开连接。旧登录令牌不得重新登记，重新登录须重新进房、恢复和核对 |
| 主动更换身份 | 持有完整密钥集，重新验证竹简账号并确认保留历史。身份版本和修订号各加 1 | 旧私钥及已有归档由本机一并放入新保险箱，仅用于历史读取 |
| 丢失后重置 | 无法恢复原私钥，重新验证竹简账号，展示损失范围并再次确认。两项版本各加 1 | 新保险箱无旧私钥，旧历史在本账号新设备上显示不可恢复，对方仍可按历史公钥读取 |

所有保险箱写入携带 `expectedKeyVersion` 和 `expectedVaultRevision`。客户端依据上表计算目标版本并封装，服务端在同一事务按旧值做条件写入、验证目标值并返回已提交版本。版本冲突返回 `409`，超时先读取状态并比对公钥与保险箱，若授权已失效则先重新进房。确认提交结果前保留本机暂存的密钥，禁止无条件覆盖；重新读取或重进房间后，若服务端最新公钥与本机暂存公钥一致，再将暂存私钥转正为当前密钥，否则丢弃暂存密钥并按云端最新保险箱恢复。修改口令前如果本机只有当前私钥且云端还有归档，须先取得完整归档，不能静默丢弃。

两种身份变更都应在一个事务中追加新公钥、替换保险箱、撤销本账号其他私聊设备会话、使本账号现有房间授权过期，并为所有相关房间追加 `identity_changed`。提交后通知在线客户端重新取状态，操作设备也要重新进房。撤销连接无法抹除已下载的内容，若丢失设备曾持有私钥，界面应引导用户评估是否同时更换身份。

### 3.3 首次核对与身份变更

双方各自在已知可信的线下或通话渠道核对同一个安全码。每台设备记录已确认的房间、双方用户 ID、版本及实际公钥指纹。当前组合未核对时，显示“待核对”，禁用本机发送。安全码不一致时提供退出、刷新和重新核对，不提供自动接受。核对结果由本机保存，服务端不能替用户标记通过。交互参考 [Signal 安全码说明](https://support.signal.org/hc/en-us/articles/360007060632-What-is-a-safety-number-and-why-do-I-see-that-it-changed)。

进入、重连、恢复前台、收到身份事件和重试前刷新状态。发送事务再次核对双方版本，过期返回 `409 identity_changed`，不入库。任一身份变化都暂停该房间的发送队列，重新核对后由用户决定是否重新发送未提交的内容。已提交但响应丢失的消息先按原 ID 查收据。历史版本与当前版本分开显示，不把历史公钥当成用户核对过的当前身份。

### 3.4 v1 编码与实现约定

以下为互操作草案。采用成熟库的公开接口，锁定实际依赖版本，原生随机源不可用时停止创建和发送。发版前需单独完成协议与实现安全评审、跨端互操作和低端机性能验证。

- 候选依赖为 `@noble/curves`、`@noble/hashes`、`@noble/ciphers` 与 `expo-crypto`。使用 X25519、HKDF-SHA256、XChaCha20-Poly1305。随机数用系统安全随机源。二进制字段使用无填充 Base64URL。下文 `encode([...])` 表示按指定顺序生成紧凑 JSON 数组并取 UTF-8 字节，无多余空白，整数用十进制（不用科学计数法或字符串），布尔值用 JSON `true`/`false`，空值用 JSON `null`。协议版本不兼容时保留密文并提示升级。
- 身份密钥对在客户端生成。保险箱明文含 `userId, keyVersion, vaultRevision, sk, archivedKeys`，`archivedKeys` 是由 `{keyVersion, sk}` 组成的数组，无归档时为 `[]`。恢复口令按 NFC 规范化并编码为 UTF-8，不自动裁剪空格。v1 使用 PBKDF2-HMAC-SHA256、600,000 次、16 字节随机盐、32 字节输出和 24 字节随机 `vaultNonce`。以派生结果为密钥，用 XChaCha20-Poly1305 加密保险箱的 UTF-8 JSON，将含认证标签的密文写入 `encryptedPrivateKey`。认证数据为 `encode(["vault-v1", userId, keyVersion, vaultRevision, publicKey])`。只接受支持的参数组合；由于 Hermes 纯 JS 执行 600,000 次 PBKDF2 耗时较长，优先通过轻量原生桥接调用系统 PBKDF2（iOS `CommonCrypto` / Android `SecretKeyFactory`）并在后台线程执行，避免阻塞界面。参数基线参考 [OWASP 口令存储指引](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)。
- 用本人的相应版本私钥与对方该版本公钥执行 X25519，拒绝无效输入和无效协商结果。房间上下文 `ctx` 为 `encode(["room-v1", roomId, userAId, keyVersionA, pkA, userBId, keyVersionB, pkB])`。以协商结果为输入、房间 ID 的 UTF-8 字节为盐、`ctx` 为 info，经 HKDF 派生 32 字节房间密钥。安全码取 `SHA-256(ctx)` 按大端无符号整数解释后的末 48 位十进制数字，左侧补零，按 12 组每组 4 位展示。
- 每条新消息生成随机 `messageId`（UUID）、32 字节 `msgSalt` 和 24 字节 `nonce`。用房间密钥、`msgSalt` 和 `encode(["message-v1", messageId])` 通过 HKDF 派生 32 字节消息密钥。以第 6.2 节载荷的 UTF-8 JSON 为明文，用 XChaCha20-Poly1305 加密。信封 `{v, msgSalt, nonce, ct}` 中 `v` 固定为数字 1，`ct` 含认证标签。认证数据为 `encode([v, roomId, senderId, messageId, keyVersionA, keyVersionB, mediaId])`，文本的 `mediaId` 为 `null`。发送者取自登录态。已加密请求重试复用原字节和 ID。

## 4. 彩蛋、后台和房间授权

### 4.1 彩蛋与输入分离

`GET /portal` 只返回入口资格及当前主题的 `themeKey, title, subtitle, customUrl`，不返回暗号、成员或房间 ID。WebView 只展示背景和动效，禁用输入与非必要桥接。标题等作为数据传递，不拼接可执行脚本。仅允许已批准的 HTTPS 静态站点和路径，限制重定向、子资源、外部跳转和本地文件访问。自定义 URL 使用同一策略，不允许后台任意指定第三方页面。参考 [Android WebView 桥接指引](https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges)。

暗号、恢复口令、账号再认证、安全码确认均由 App 原生组件呈现。WebView 不接触这些输入、令牌、保险箱或聊天内容。主题加载失败回退到内置静态背景。网络不可用时提示“联网后进入”，本地主题不授予房间权限。

### 4.2 房间管理

- 沿用 [现有后台登录](../web/admin/app.js) 和 [parentPrincipal](../server/internal/api/learning.go) 的登录、账号状态及强制改密检查，再查 `private_chat_operators` 专项授权。现有角色只有 `parent` 和 `student`。默认无运营者，初始名单由受控运维流程配置，普通家长无权列出房间。管理权限与房间成员权限分别判定。
- 运营者可以新建房间、改备注、启停或重设暗号。创建后不换成员，改人新建房间。入口暗号只保存带盐慢哈希，管理响应不回显。为同一成员配置暗号时检查其所有房间是否冲突，创建与更改串行确认，防止同一暗号指向多个房间。
- 主题规则按业务时区比较月日，支持跨年。生效规则按优先级、更新时间、ID 确定唯一结果，没有命中时使用默认模板。首版采用 `Asia/Shanghai`。记录操作者、操作类型、目标 ID、结果和时间，日志不含暗号、口令、令牌或签名地址。

### 4.3 进入、续用与失效

1. `POST /enter` 校验 Bearer 会话、账号状态、强制改密状态和设备撤销状态。只在本人启用的房间中核对暗号。按账号和来源分别限流，初始建议每账号每分钟 5 次，统一失败提示，不暴露房间是否存在。
2. 成功后返回不透明的短期 `roomGrant`，仅保存在内存。服务端只存摘要，绑定用户、设备会话、房间、`gateVersion` 和有效期。首版默认 30 分钟且不晚于登录会话到期。切后台立即遮罩，回前台先无感向服务端复核当前 `roomGrant`、账号与身份状态，通过后直接恢复；仅在授权过期、被撤销或主动退出房间时才退回彩蛋页重新输入暗号（如后续需要更严格保护，可另设后台超时锁定宽限期）。
3. 后续请求同时携带 `Authorization: Bearer …` 与 `X-Room-Grant: …`。服务端每次验证授权绑定、会话有效性、房间状态、成员关系和门禁版本。校验同时覆盖密钥、设备管理、消息、事件、媒体签名和 WS。写操作在同一事务内复核，按路径限定目标房间和资源，不能只凭对象 ID 授权。
4. 改暗号、停用或重新启用均递增 `gateVersion` 并撤销旧授权。退出登录、更改竹简登录密码、强制改密、封禁、撤销设备或授权过期时清理对应授权和订阅。WS 在订阅、投递和心跳时复核并按到期时间主动断开。断线重连不得复用已失效授权。参见 [OWASP WebSocket 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html)。
5. 重新验证竹简账号时，由现有认证层校验当前账号凭据并签发绑定会话、操作和目标的短期一次性凭证。涉及保险箱写入或设备撤销时提交该凭证。恢复口令始终只在本机使用。断网设备无法实时接收撤销信号，最迟在本地授权到期时锁定。

## 5. 本地数据、屏幕保护与聊天体验

### 5.1 存储与清理

本地范围沿用 [accountScope](../mobile/src/storage/progressStore.ts) 的规范化服务地址和用户 ID，再按房间隔离。目录和安全存储键使用稳定的不透明标识。即使同一台手机先后登录同一房间的 A 和 B，也不能共用数据库、游标、核对结果或缓存索引。

| 存储 | 写入内容 | 清理与恢复 |
| --- | --- | --- |
| `expo-secure-store` | 当前账号和设备会话的身份私钥、归档密钥的设备保护密钥、本机核对记录的保护密钥 | iOS 优先 `WHEN_UNLOCKED_THIS_DEVICE_ONLY`，Android 使用 Keystore 保护。较大的归档以本机密文保存。不得保存恢复口令 |
| 每账号独立的 `private_chat.db` | `messages` 保存消息 ID、房间、发送者、双方版本、信封密文、媒体 ID、序号和状态。`sync_state` 保存各房间已提交游标。`key_history` 缓存公钥，`outbox` 保存加密待发请求或本机加密草稿 | 不存明文 `payload_json`、文本索引、缩略图、波形或媒体密钥。未读页按需解密。密钥暂缺时保留信封并显示可重试占位 |
| 私有缓存目录 | 按账号和房间区分的 `.enc` 文件、验证通过的缓存索引 | 不写相册。正文与预览优先在内存解密，播放器确需文件时使用受保护的短期文件，关闭、失败、撤回或冷启动时清理残留 |

在不参与备份和迁移的沙盒目录保存安装标识，并将私聊安全存储记录与该标识绑定。标识缺失或不匹配时，先清理残留的私聊凭据，再走新设备恢复流程。

数据库及其 WAL、SHM、日志、本机密钥归档、待发附件、录音、压缩中间文件和可再下载缓存均应排除系统云备份和设备迁移。iOS 显式选择目录并设置排除备份属性，不能依赖默认 Documents。Android 检查合并后的清单、云备份和设备迁移规则，兼容现有 SecureStore 配置。依据 [Apple 文件存储说明](https://developer.apple.com/documentation/foundation/using-the-file-system-effectively)、[Android Auto Backup](https://developer.android.com/identity/data/autobackup) 和 [Expo SecureStore 持久化说明](https://docs.expo.dev/versions/latest/sdk/securestore/) 验证实际安装包。

- **离开房间**时停止播放和录制、清除明文视图和内存密钥、关闭 WS、丢弃授权并尽力通知服务端。后台切换立即遮盖并暂停同步，回前台检查账号、授权和身份后恢复。
- **退出登录、登录失效（401）、切号、切换服务器、更改竹简登录密码或收到设备撤销通知**时，先锁定私聊并使旧异步任务失效，再取消网络与定时器、关闭数据库、清除该账号在本机的私聊凭据、密钥归档、核对记录、数据库及附属文件、待发内容和缓存。主动退出前提示未发送内容将丢弃。云端保险箱保留，单独更换恢复口令按第 3.2 节处理。所有异步完成回调须核对启动时的账号、会话代次和消息撤回状态。房间授权失效只锁定对应房间，不能误退出整个学习账号。
- **一键清空媒体缓存**展示本账号占用，停止相关下载和播放，删除可再下载的缓存及索引。不得删除仍待上传的唯一副本。聊天记录和云端密文保留，空间不足时同样按可恢复性淘汰。

### 5.2 屏幕保护与降级

| 场景 | 首选处理 | 验收范围 |
| --- | --- | --- |
| Android | 在敏感页面及独立弹窗启用 `expo-screen-capture` 的安全窗口保护，按页面生命周期成对释放 | 聊天列表、口令输入、媒体预览、全屏视频、最近任务和录屏 |
| iOS 截屏 | 先评估当前 Expo 模块在目标系统上的表现。安全渲染容器仅作增强，不依赖 UIKit 内部类名作为唯一保护 | 逐版本真机确认。无法保证遮蔽时明确提示限制，不能宣称完全禁止截图 |
| iOS 录屏、镜像和共享 | 首帧展示前读取当前场景捕获状态，监听变化，捕获期间覆盖不透明占位并暂停音视频 | 进入前已录屏、页面内开始录屏、AirPlay、独立播放器、iPad 多窗口 |
| 后台和多任务 | 原生窗口在失活和生成快照前覆盖不透明占位，RN `AppState` 辅助同步。回到前台通过校验后再移除 | 页面切换、控制中心、应用切换器、锁屏及恢复，确认无敏感首帧 |

[Apple 截屏通知](https://developer.apple.com/documentation/uikit/uiapplication/userdidtakescreenshotnotification)发生在截图完成后，只能用于提醒。录屏与共享按 [Apple 场景捕获说明](https://developer.apple.com/documentation/swiftui/protecting-sensitive-content-when-screen-sharing)处理。若系统全屏播放器不能沿用遮罩，改用受控页内播放器或停用该模式。保护能力以[目标版本的 Expo API](https://docs.expo.dev/versions/latest/sdk/screen-capture/)和真机结果为准，不承诺阻止外部拍摄。

### 5.3 交互

使用现有 `ThemeProvider`、深浅主题与纸张暖色调。倒序列表按页读取，支持日期分隔、贴底、新消息提示、键盘和安全区适配。发送立即显示待发送气泡，区分上传中、待核对、发送失败、服务端已接收、已撤回和历史不可恢复。服务器接收成功只表示提交成功。

图片支持缩略图、预览与双指缩放。语音按住录制、松开发送、上滑取消，显示波形、时长和进度，同时只播放一条。视频可选择或拍摄、压缩、预览首帧和全屏播放。拒绝权限、取消、断网或空间不足时保留清晰的重试或取消入口。

## 6. 多媒体与密文格式

### 6.1 上传、下载和回收

1. **预处理。** 图片长边建议不超过 1920 像素，JPEG 质量 0.82。语音采用 AAC/M4A，32–64 kbps。视频目标 H.264/MP4。首版建议单个媒体文件压缩后不超过 50 MiB。图片和视频生成不超过 15 KiB 的缩略图。把压缩后、加密前的字节数记为 `size`。
2. **预留。** 先申请服务端分配的 `mediaId` 和短期 PUT 地址。整个流程使用同一个 `mediaId`。对象路径由服务端生成，格式为 `private-chat/{roomId}/{mediaId}.enc`。首次申请、续签时校验权限、配额与预期密文大小，仅允许上传 `application/octet-stream`。
3. **加密。** 每个文件独立生成 32 字节 `fileKey` 与 24 字节 `baseNonce`。v1 固定 2 MiB 分块，序号从 0 开始。块 nonce 由前 16 字节保持不变、末 8 字节与序号的 64 位大端表示按位异或得到。块认证数据为 `encode(["ZJE1", roomId, mediaId, i, isFinalChunk, size])`。每块使用 XChaCha20-Poly1305，流式写入临时密文文件。
4. **格式。** 文件头是 4 字节 ASCII `ZJE1` 和 4 字节大端块大小。每块依次写入 4 字节大端密文长度与含 16 字节标签的密文。拒绝空文件。预期密文大小 `ciphertextSize = 8 + size + 20 × ceil(size / 2097152)`。按 50 MiB 上限计算，服务端在预留和确认时均限制密文不超过 52,429,308 字节。重试复用同一密文，文件内容变化时重新预留并重新加密。
5. **确认。** 客户端上传后调用 `complete`。服务端检查对象归属、实际大小和上传状态，确认成功转为 `ready`。必须保证已确认对象不会被旧 PUT 覆盖。根据[阿里云禁止覆盖规则](https://help.aliyun.com/zh/oss/user-guide/prevent-file-overwrite)核实桶版本控制状态，选择签名约束的禁止覆盖写或上传到临时对象后由服务端固定最终版本；若采用禁止覆盖写且 PUT 重试返回 `409`，客户端可直接调用 `complete` 核对已上传对象大小，确认失败再重新预留新 `mediaId`。确认前不能发消息。
6. **关联。** 在发送事务内把本人、本房间、尚未占用的 `ready` 媒体转为 `attached`，同一媒体只关联一条消息。媒体 ID 明文用于鉴权、关联与清理，具体类型、原始大小、文件密钥和缩略图只进密文。上传已取消、超时未关联的对象由回收任务处理。
7. **读取。** 仅对当前获授权、消息未撤回、状态为 `attached` 的媒体签发短期 GET。接收方检查内外 `mediaId` 一致、头部、块数、长度上限、认证、末块、文件末尾、总大小和 `sha256`。全部通过后才向用户展示结果，失败清理中间文件。`sha256` 指压缩后、加密前完整文件的 SHA-256，放在加密载荷中。
8. **回收。** 撤回时立即拒绝新签名，媒体转为 `delete_pending`。已有地址可能在过期前有效，PUT/GET 默认各 15 分钟。清理任务在最后一次 PUT 到期后复查并删除对象，成功后标记 `deleted`，失败可重试。预留或就绪后超过 24 小时仍未关联的文件按同一流程回收。账号与房间物理删除前必须先登记待清理对象，定期核对私有前缀下的孤立对象和未完成上传。

### 6.2 解密后载荷

```ts
type MediaPayload = {
  mediaId: string
  fileKey: string
  baseNonce: string
  mimeType: string
  size: number
  sha256: string
}

type DecryptedPayload =
  | { kind: 'text', text: string, replyToId?: string }
  | (MediaPayload & { kind: 'image', width: number, height: number, thumbBase64?: string })
  | (MediaPayload & { kind: 'audio', durationMs: number, waveform?: number[] })
  | (MediaPayload & { kind: 'video', width: number, height: number, durationMs: number, thumbBase64?: string })
```

`thumbBase64` 同样使用无填充 Base64URL。波形建议 24–32 点。解密后验证类型、范围、尺寸和 MIME 白名单，禁用载荷提供的路径和可执行内容。结合现有 [Go 请求体限制](../server/internal/api/api.go) 与代理限制，消息请求整体不得超过 256 KiB，发送前按最终编码字节数检查。

## 7. 服务端 SQLite 数据模型

拟在 `server/migrations/018_private_chat.sql` 一次建立以下结构。时间戳采用 UTC Unix 秒，版本从 1 开始。`users`、`sessions` 来自现有账户系统。所有连接启用外键，表及索引由现有迁移事务执行。

```sql
CREATE TABLE private_chat_operators (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_at INTEGER NOT NULL
);

CREATE TABLE private_chat_rooms (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_code_hash TEXT NOT NULL,
  gate_version INTEGER NOT NULL DEFAULT 1 CHECK (gate_version > 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (user_a_id < user_b_id),
  UNIQUE (user_a_id, user_b_id)
);
CREATE INDEX pc_rooms_b ON private_chat_rooms(user_b_id, status);

CREATE TABLE private_chat_portals (
  id TEXT PRIMARY KEY NOT NULL,
  theme_key TEXT NOT NULL CHECK (theme_key IN ('default','christmas','valentine','birthday','custom')),
  title TEXT NOT NULL DEFAULT '',
  subtitle TEXT NOT NULL DEFAULT '',
  custom_url TEXT NOT NULL DEFAULT '',
  start_mmdd TEXT NOT NULL DEFAULT '',
  end_mmdd TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  priority INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE private_chat_devices (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX pc_devices_user ON private_chat_devices(user_id, revoked_at);

CREATE TABLE private_chat_grants (
  grant_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES private_chat_devices(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  gate_version INTEGER NOT NULL CHECK (gate_version > 0),
  expires_at INTEGER NOT NULL,
  UNIQUE (device_id, room_id)
);
CREATE INDEX pc_grants_room ON private_chat_grants(room_id);

CREATE TABLE private_chat_reauth (
  proof_hash TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL REFERENCES private_chat_devices(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('create','rewrap','rotate','reset','revoke')),
  target_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE private_chat_public_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  public_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key_version),
  UNIQUE (user_id, public_key)
);

CREATE TABLE private_chat_vaults (
  user_id TEXT PRIMARY KEY NOT NULL,
  key_version INTEGER NOT NULL CHECK (key_version > 0),
  vault_revision INTEGER NOT NULL CHECK (vault_revision >= key_version),
  encrypted_private_key TEXT NOT NULL,
  kdf_salt TEXT NOT NULL,
  kdf_params TEXT NOT NULL,
  vault_nonce TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id, key_version)
    REFERENCES private_chat_public_keys(user_id, key_version) ON DELETE CASCADE
);

CREATE TABLE private_chat_media (
  id TEXT PRIMARY KEY NOT NULL,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oss_key TEXT NOT NULL UNIQUE,
  ciphertext_size INTEGER NOT NULL CHECK (ciphertext_size > 0),
  state TEXT NOT NULL CHECK (state IN ('reserved','ready','attached','delete_pending','deleted')),
  put_expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (room_id, uploader_id, id)
);
CREATE INDEX pc_media_gc ON private_chat_media(state, updated_at);

CREATE TABLE private_chat_messages (
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_version_a INTEGER NOT NULL CHECK (key_version_a > 0),
  key_version_b INTEGER NOT NULL CHECK (key_version_b > 0),
  media_id TEXT UNIQUE,
  request_digest TEXT NOT NULL,
  envelope TEXT,
  created_at INTEGER NOT NULL,
  recalled_at INTEGER,
  PRIMARY KEY (room_id, message_id),
  FOREIGN KEY (room_id, sender_id, media_id)
    REFERENCES private_chat_media(room_id, uploader_id, id),
  CHECK ((recalled_at IS NULL AND envelope IS NOT NULL AND length(envelope) > 0)
      OR (recalled_at IS NOT NULL AND envelope IS NULL))
);

CREATE TABLE private_chat_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES private_chat_rooms(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('message','recalled','identity_changed')),
  message_id TEXT,
  key_user_id TEXT,
  key_version INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (room_id, message_id)
    REFERENCES private_chat_messages(room_id, message_id) ON DELETE CASCADE,
  FOREIGN KEY (key_user_id, key_version)
    REFERENCES private_chat_public_keys(user_id, key_version) ON DELETE CASCADE,
  CHECK ((kind IN ('message','recalled') AND message_id IS NOT NULL
          AND key_user_id IS NULL AND key_version IS NULL)
      OR (kind = 'identity_changed' AND message_id IS NULL
          AND key_user_id IS NOT NULL AND key_version IS NOT NULL))
);
CREATE INDEX pc_events_room_seq ON private_chat_events(room_id, seq);
CREATE UNIQUE INDEX pc_events_message_once
  ON private_chat_events(room_id, message_id, kind) WHERE message_id IS NOT NULL;
CREATE UNIQUE INDEX pc_events_identity_once
  ON private_chat_events(room_id, key_user_id, key_version) WHERE kind = 'identity_changed';
```

**事务与保留规则**

- 设备登记时从当前会话取得 `user_id` 和 `session_hash`，鉴权时联查会话、设备、用户、授权和房间并校验归属。唯一约束限制同设备同房间只有一个当前授权。主动撤销时保留设备撤销标记直到原登录会话删除。清除过期授权和一次性凭证，成功使用的凭证在写事务中消费。
- 新建身份及更换身份时，先追加公钥，再按预期值写保险箱，最后为相关房间写事件。任一步失败全部回滚。改口令只更新当前保险箱，不能写公钥表。身份变更后房间授权和设备处理见第 3.2 节。
- 服务层校验两位成员不可变、发送者属于房间、双方版本均为当前版本，以及媒体状态和归属。`request_digest` 只针对发送请求中固定顺序的密文字段及路由字段计算，不保存原文摘要。重复请求先复核房间访问权，再检查已有记录，不能用重试覆盖消息。
- 事件表只存引用和必要的变更元数据，不复制信封。撤回后原消息行保留 ID 与撤回时间，旧事件联查当前消息只能得到撤回标记。事件按房间索引分页，`seq` 在全表递增，房间内允许不连续。首版不裁剪事件，后续若裁剪须先定义快照和旧游标恢复方式。
- 保留历史期间不得直接删除公钥、媒体索引或消息行。物理清理前先完成 OSS 清理或将任务持久化到独立队列，再删除关联记录。数据库级联只处理本库数据。备份按部署保留周期失效，恢复备份后须校对撤回记录与对象状态再开放访问。

## 8. 接口与同步约定

### 8.1 用户接口

路径前缀为 `/api/v1/private-chat`。所有接口都要有效 Bearer 登录态，只有 `/portal` 和 `/enter` 不要求房间授权。账号级操作从授权中确定本人，影响范围要在确认界面写明。返回头使用 `Cache-Control: no-store`，竹简登录凭证、房间授权和再认证凭证只走请求头或指定的请求体，禁止置于 URL。

| 方法与路径 | 请求与结果 |
| --- | --- |
| `GET /portal` | 返回 `{eligible, themeKey, title, subtitle, customUrl}`，无资格只返回 `{eligible:false}` |
| `POST /enter` | 提交 `{code, deviceLabel}`，返回房间状态以及 `roomGrant, grantExpiresAt, deviceId` |
| `GET /rooms/{roomId}/state` | 返回 `roomId, userAId, userBId, myUserId, currentKeys, myVault, latestSeq`。首次未开通时对应公钥和本人的保险箱可为 `null` |
| `DELETE /rooms/{roomId}/grant` | 主动放弃本次授权并关闭对应连接 |
| `POST /reauth` | 提交 `{action, targetId, accountPassword}`，认证层限流校验，返回有效期 5 分钟的一次性 `proof`。保险箱操作的 `targetId` 为本人用户 ID，撤销设备时为本人的目标 `deviceId` |
| `POST /keys` | 首次创建，提交 `{proof, expectedKeyVersion, expectedVaultRevision, myVault}`，凭证操作为 `create`，两个期望值均为 0 |
| `PUT /keys/backup` | 提交与 `POST /keys` 相同的字段，凭证操作为 `rewrap`。保持身份版本和公钥不变，更新密文与参数，修订号加 1 |
| `POST /keys/reset` | 提交与 `POST /keys` 相同的字段，另传 `mode`（`rotate` 或 `reset`）和 `confirmed: true`。凭证操作须与模式一致，使用新公钥，身份版本和修订号各加 1 |
| `GET /devices`、`DELETE /devices/{deviceId}` | 列出本人各私聊会话的设备标识、别名、最后活动时间、当前设备及撤销状态。撤销时在 `X-Reauth-Proof` 头中提供操作为 `revoke` 的凭证 |
| `GET /rooms/{roomId}/events?afterSeq=0&limit=50` | 事件升序分页，续页带首次响应的 `untilSeq`，返回 `events, publicKeys, untilSeq, nextAfterSeq, hasMore` |
| `POST /rooms/{roomId}/messages` | 提交 `{messageId, keyVersionA, keyVersionB, mediaId, envelope}`，返回 `{messageId, seq, createdAt, recalledAt}` |
| `GET /rooms/{roomId}/messages/{messageId}/receipt` | 仅原发送者可查提交结果，返回原始提交序号及当前撤回状态。未提交返回 `404` |
| `DELETE /rooms/{roomId}/messages/{messageId}` | 仅撤回本人消息，返回 `{messageId, seq, recalledAt}`，此处 `seq` 为撤回事件序号 |
| `POST /rooms/{roomId}/media/upload-url` | 提交 `{ciphertextSize}` 预留，续签另带原 `mediaId`。返回 `mediaId, putUrl, requiredHeaders, expiresAt` |
| `POST /rooms/{roomId}/media/{mediaId}/complete` | 检查对象并幂等确认，返回 `{mediaId, state}` |
| `GET /rooms/{roomId}/media/{mediaId}/download-url` | 检查房间、媒体、关联消息和撤回状态，返回 `{getUrl, expiresAt}` |
| `GET /ws` | 升级为当前授权房间的 WS，沿用两个认证头，不接受 URL 参数传凭证 |

`currentKeys` 的键 `A` 和 `B` 固定对应 `userAId` 与 `userBId`，不随登录人或发送方向改变。`myVault` 是服务端将当前公钥与本人的保险箱联查后的结构。其他成员只能读到公钥。三个密钥写接口返回提交后的 `keyVersion, vaultRevision, publicKey`。时间戳为 Unix 秒。序号以十进制字符串传输，客户端按 64 位整数语义处理，不按字符串字典序比较。

错误响应包含稳定的 `code`，客户端按影响范围处理。

- `401` 仅表示竹简登录失效。暗号错误、再认证失败和房间授权过期都不得触发全局登出。
- `403` 中，`device_revoked` 触发本机私聊清理，`room_locked` 仅锁定对应房间，`reauth_failed` 提示重新验证。通过账号和设备校验后，暗号校验失败统一返回 `entry_denied`，不区分暗号或房间状态。
- `409` 区分备份冲突（`vault_conflict`）、身份变更（`identity_changed`）、消息 ID 冲突（`message_conflict`）和媒体状态不符（`media_conflict`）。`413` 表示超限，`429` 返回重试提示。

### 8.2 新设备恢复示例

下例省略真实凭证与二进制内容，使用短 ID 说明字段，不能作为密码学测试向量。A 的当前版本为 1，B 已重置到 2。`/enter` 返回如下。

```json
{
  "roomId": "AB", "userAId": "A", "userBId": "B", "myUserId": "A",
  "deviceId": "A-phone-2", "roomGrant": "<temporary>", "grantExpiresAt": 1800001800,
  "currentKeys": {
    "A": {"userId": "A", "keyVersion": 1, "publicKey": "<pkA1>"},
    "B": {"userId": "B", "keyVersion": 2, "publicKey": "<pkB2>"}
  },
  "myVault": {
    "keyVersion": 1, "vaultRevision": 3, "publicKey": "<pkA1>",
    "kdfSalt": "<salt>", "kdfParams": {"alg": "pbkdf2-sha256", "iter": 600000},
    "vaultNonce": "<nonce>", "encryptedPrivateKey": "<encrypted-key-set>"
  },
  "latestSeq": "108"
}
```

A 解锁后从 `afterSeq=0` 开始分页同步。下例是早期身份事件已同步后的一页，包含一条历史消息和一次身份变更。`publicKeys` 按页去重，包含该页消息所需的双方版本及身份事件引用的公钥。

```json
{
  "untilSeq": "108", "nextAfterSeq": "108", "hasMore": false,
  "events": [
    {
      "seq": "101", "kind": "message", "roomId": "AB", "createdAt": 1799999000,
      "message": {
        "messageId": "m1", "senderId": "B", "keyVersionA": 1, "keyVersionB": 1,
        "mediaId": null, "createdAt": 1799999000, "recalledAt": null,
        "envelope": {"v": 1, "msgSalt": "<salt>", "nonce": "<nonce>", "ct": "<ciphertext>"}
      }
    },
    {
      "seq": "108", "kind": "identity_changed", "roomId": "AB",
      "userId": "B", "keyVersion": 2, "createdAt": 1799999900
    }
  ],
  "publicKeys": [
    {"userId": "A", "keyVersion": 1, "publicKey": "<pkA1>"},
    {"userId": "B", "keyVersion": 1, "publicKey": "<pkB1>"},
    {"userId": "B", "keyVersion": 2, "publicKey": "<pkB2>"}
  ]
}
```

如果 `m1` 后续被撤回，客户端从 `afterSeq=108` 得到新事件。对新设备重放历史时，旧 `message` 事件中的 `envelope` 已为 `null`、`recalledAt` 已填充，不再返回消息内容。

```json
{
  "untilSeq": "112", "nextAfterSeq": "112", "hasMore": false, "publicKeys": [],
  "events": [
    {"seq": "112", "kind": "recalled", "roomId": "AB", "messageId": "m1", "createdAt": 1800000020}
  ]
}
```

### 8.3 发送、撤回和幂等

1. 客户端先持久化加密待发记录。服务端按 `(roomId, messageId)` 去重。相同发送者、相同请求摘要返回第一次的收据及当前状态，不重复发事件。相同 ID 的不同内容或发送者返回冲突。摘要输入为固定顺序的 `roomId, senderId, messageId, keyVersionA, keyVersionB, mediaId, v, msgSalt, nonce, ct`。
2. 对新消息，事务内复核授权、双方当前版本、媒体约束，保存密文、占用媒体并追加 `message` 事件。提交前不广播。超时或重连后先查收据，确认未提交且版本仍一致才按原请求重试。身份已变更时由用户重新确认，重新构造的消息用新 ID。
3. 撤回事务同时清空 `envelope`、设置 `recalled_at`、标记媒体待删除并追加一条 `recalled` 事件。重复撤回返回原撤回序号。迟到的发送回执、下载完成和重复补拉均不得复活已撤回的消息。

### 8.4 WS 通知与持久游标

- 使用 `github.com/coder/websocket`。按房间索引已授权连接，同时维护会话到连接的反向索引。只通知当前房间已授权的连接，包含发送端自己的其他设备。WS 通知形式为 `{"type":"changed","roomId":"AB","latestSeq":"112"}`，无需携带消息内容。旧授权失效立即停止投递。每 25 秒心跳，重连采用有上限的退避和抖动。
- **只有成功合并的事件页才能推进游标。** WS 通知、发送收据和 `/enter.latestSeq` 只触发追赶。先建立订阅，再从本地 `lastAppliedSeq` 补拉。每个房间只运行一个补拉任务，执行中收到新通知则标记再次追赶。进入、重连、前台恢复及前台定时校准都触发检查，避免丢失最后一条通知后永久停滞。
- 首次请求固定本房间当前最大事件序号 `untilSeq`，空房间取 0。续页只查询该房间 `afterSeq < seq ≤ untilSeq`，按序升序，默认 50 条、上限 100 条，并限制单页字节数。`nextAfterSeq` 取本页最后一条实际返回的序号，空页保持原值。`hasMore` 由同一范围内是否仍有记录决定。拒绝无效边界，客户端遇到游标倒退或无法前进时停止并重新同步。
- 客户端在一次 SQLite 事务内持久化历史公钥、按 ID 合并事件、写入撤回标记和待清理任务、更新游标。提交前崩溃可整页重放。缺少可用私钥时保留密文与失败状态，后续可重试。未知事件或结构错误不能静默跳过。媒体物理删除在事务后可重试，撤回标记立即阻止显示及回写。
- 事件序号可跨房间跳号，客户端不要求连续。时间线按消息创建事件序号排序。旧身份事件仅触发刷新，以当前状态决定是否暂停发送，不能把历史版本写回当前身份。

### 8.5 管理接口

路径前缀为 `/api/v1/admin/private-chat`，每次请求都执行第 4.2 节的专项授权。管理操作不接受房间授权代替管理资格。

| 方法与路径 | 用途 |
| --- | --- |
| `GET /rooms`、`POST /rooms` | 列出获准管理的房间，或提交 `{name, userAId, userBId, entryCode}` 创建 |
| `PATCH /rooms/{roomId}` | 更新 `name`、`status` 或 `entryCode`，拒绝成员字段 |
| `GET /portals`、`POST /portals`、`PUT /portals/{id}` | 管理 `themeKey, title, subtitle, customUrl, startMmdd, endMmdd, isActive, priority`，仅接受有效日期和可信来源 |

## 9. 接入与发布准备

### 9.1 移动端

- 首版在现有 Expo SDK 58 工程中复用 `expo-secure-store`、`expo-sqlite`、`expo-file-system`、`react-native-webview`、`expo-blur` 和路由。新增第 3.4 节的加密库、`expo-crypto` 和 `expo-screen-capture`。先验证 Hermes 兼容性、原生安全随机源、设备密钥容量与恢复耗时，避免主线程长时间阻塞；并在一期真机（iOS/Android）优先核验 React Native `WebSocket` 自定义请求头（`Authorization`、`X-Room-Grant`）经正式 Nginx 完成 `101` 握手，以及大文件分块加解密在目标机型上的实测耗时（必要时收紧首版视频上限或下沉流式加解密至原生层）。
- 媒体阶段复用 `expo-image-picker`、`expo-image-manipulator`，增加 `expo-audio`、`expo-video`。视频导出、转码和抽帧单独验证目标设备能力，超过上限或编码不支持时给出明确提示。文件实现使用当前 SDK 的 `File`、`Directory`、`Paths.cache` 及流式读写能力。
- 同步 [app.json](../mobile/app.json) 与原生工程的相机、照片、麦克风用途说明和录音权限，按使用场景申请。新增原生依赖或锁文件缺失时，依照 [仓库规则](../AGENTS.md) 在真机构建前执行 `cd mobile/ios && pod install`，安装后验证启动无 `RCTFatalException`。
- 发布前核实实际数据处理、隐私披露、权限和 `ITSAppUsesNonExemptEncryption` 申报。临时入口需对获准用户清晰可见。TestFlight 或 App Store 审核说明中提供进入路径、隔离的演示账号、房间和体验步骤，不使用真实聊天数据。参见 [Apple 审核指南](https://developer.apple.com/app-store/review/guidelines/)。

### 9.2 Go、代理与 OSS

1. 在 [Open](../server/internal/api/store.go) 中将支持的最高版本从 17 升至 18，并显式登记 `018_private_chat.sql`。仅添加 SQL 文件不会执行迁移。更新旧库测试夹具，核对空库、017 升级、重复启动、升级失败回滚和旧版本拒绝新库。若合入时 018 已被占用，按实际顺序调整。
2. 由 `api` 层提供已验证用户、会话摘要、到期时间、强制改密状态、操作员授权及签名服务。现有 [登录与登出流程](../server/internal/api/api.go) 和 [管理端重置密码](../server/internal/api/learning_phase3.go) 使会话失效时同步断开相应连接。当前数据库使用单连接，事务内通过同一事务对象查询，避免等待自身占用的连接。OSS 网络请求在事务外执行，提交时重新校验状态。
3. 两份代理配置都新增精确路径 `/api/v1/private-chat/ws`，显式设置 HTTP/1.1、`Upgrade` 和 `Connection`，保留认证头，关闭缓冲和敏感日志，读写超时覆盖心跳间隔。普通 REST 仍走现有路径。[Nginx WebSocket 文档](https://nginx.org/en/docs/http/websocket.html)说明了升级头的转发要求。[网页部署脚本](../deploy-review.sh)会覆盖该配置，必须同步维护仓库版本。
4. 只在确认私有桶、地域、签名版本、访问策略、配额和回收规则之后开放媒体。沿用现有 OSS 配置注入方式，严禁向客户端下发长期凭证。现有 [AI 图片签名](../server/internal/api/ai_oss.go) 包含 V1 签名、公开 URL 分支和较长读取期限，私聊独立实现短期私有读写，按[阿里云 V4 指引](https://help.aliyun.com/zh/oss/developer-reference/guidelines-for-upgrading-v1-signatures-to-v4-signatures)验证。OSS 未就绪时文本功能可独立运行，媒体入口关闭并返回明确的不可用状态。
5. 首版按单 Go 实例设计，事件表为持久来源。扩展多实例前需补齐跨实例通知、撤销传播与限流。监控授权失败率、事件追赶延迟、上传失败与孤立对象数，日志、崩溃上报和埋点排除敏感内容与完整请求体。

### 9.3 发布顺序与回退

本功能依赖新后端、数据库和代理能力。按[仓库发布流程](../.agents/rules/release-workflow.md)和[服务部署说明](../server/docs/部署与联调.md)分别安排获准的变更，单独发布前端时保持功能关闭。先核实后端能力和代理握手，再开放入口。旧 App 忽略此功能，新 App 遇到旧服务或能力缺失时隐藏入口，不影响学习与答疑。

出现问题时先关闭入口、拒绝新授权并终止私聊订阅。数据库升级前做一致性备份。旧程序拒绝 018 库，优先回退到兼容 018 的版本。若需恢复旧库，必须评估备份之后的聊天与学习数据损失，并同步核对 OSS 清理状态。禁止手工删除迁移记录来强行启动。

## 10. 分期与验收

| 阶段 | 交付内容 | 进入下一阶段前的检查 |
| --- | --- | --- |
| 一期 · 可信文本对聊 | 独立模块、房间管理和默认彩蛋、在线门禁、身份与备份、核对、设备撤销、受保护的本地存储、文本收发与重试、事件补拉和屏幕保护 | 两人三台设备完成首次使用、换机、重置、撤销和离线追赶。首版即识别撤回事件并清理内容 |
| 二期 · 图片与语音 | 媒体预留和确认、私有 OSS、图片和语音、撤回操作、缓存清理、孤立对象回收 | 上传失败、重复请求、撤回与下载竞争、清理后重新下载均通过 |
| 三期 · 视频与主题 | 视频选择、拍摄、压缩、抽帧、受控播放，节日动效与主题定时切换 | 目标设备完成大文件、内存、低存储、共享屏幕与主题回退验证 |

**验收清单**　以下均为实现后的测试要求，不能用建表成功代替端到端验证。

| 编号 | 场景 | 预期结果 |
| --- | --- | --- |
| T01 | A 的手机和 iPad 同时首次进入，B 次日开启 | A 只有一套生效身份。未就绪时显示等待，双方分别核对后各自可发送 |
| T02 | B 丢失旧私钥并重置，A 同时有离线待发消息，随后换机 | A 可用自己的旧私钥和 B 的历史公钥读取旧消息。B 不可恢复部分有占位。新组合未核对前不自动重发 |
| T03 | A 改恢复口令或主动换身份，旧 iPad 迟到写入，提交响应丢失 | 改口令后旧修订写入返回 `409 vault_conflict`，换身份后被撤销设备返回 `403 device_revoked`。发起端重新读取可判定提交结果，保留历史时原有归档仍完整 |
| T04 | 手机进入 AB，iPad 进入 AC。分别测试暗号错误、再认证失败、改暗号、停用、撤销设备、改登录密码 | 只收各自房间通知，输错暗号或再认证失败不会登出学习账号。授权失效后不能再拉密文或申请媒体地址，被撤销的旧会话不可重新登记 |
| T05 | 断线积累超过两页，房间序号有间隔，最新通知先到，分页中杀进程 | 同步重启后不漏不重。客户端从最后一次已提交的游标继续，收据不能推进游标 |
| T06 | 消息 1 已读后离线，另一端撤回。旧推送、重复发送与下载完成回调迟到 | 新序号带回撤回事件，无重复气泡、明文回写或残留播放。新设备首次同步也只见撤回标记 |
| T07 | 同机 A 切 B、401、切服务器、备份恢复及 iOS 同包重装 | 不展示上一身份的数据，旧任务不可写回。确认备份、数据库附属文件和诊断日志无聊天明文及可直接使用的媒体密钥 |
| T08 | iOS 与 Android 互发固定测试数据，覆盖角色互换、不同版本、错误口令与不支持的版本 | 双端得到相同安全码并读取兼容消息。失败时保留原数据，不自动重置 |
| T09 | 分块边界、最大文件、取消、过期续签、跨房间引用、重复确认、回收时重试 | 可恢复的上传能继续，无权对象不可访问，未通过完整校验的媒体不展示，回收任务可重复执行 |
| T10 | 真机覆盖口令弹窗、切后台、录屏中进房、系统播放器、主题加载失败 | 保护范围与第 5 节一致，无法保护时按设计降级，主题失败可回退，断网不能新授权 |
| T11 | 普通家长、专项运营者、成员分别访问后台与房间。通过正式代理测试在线收发 | 权限分离，握手返回 101，多轮心跳与重连正常，授权撤销后停止投递 |
| T12 | 空库及 017 升级，重复启动，旧客户端连接新服务，新客户端连接旧服务 | 迁移只执行一次，旧程序拒绝不兼容库，主学习流程不受影响，回退预案可执行 |

## 11. 待确认与上线前核实

- **入口位置**　已确认：放在「关于竹简」抽屉内「隐私政策 / 联系与支持」下方，显示「彩蛋」，保持同一资格检查和路由保护。
- **运营权限**　明确首批获准管理房间的账号，默认名单为空。账号进入管理名单不会自动加入任何房间。
- **媒体环境**　线上 OSS 可用性、私有策略、版本控制及回收配置尚未核实。二期启用前用专用测试对象验证。若需替代存储，另行确认保留期限、备份和删除方案。
- **产品参数**　30 分钟房间授权、15 分钟签名地址、24 小时未关联文件回收和 50 MiB 单个媒体文件上限为本稿建议值。实施前结合隐私需求、网络条件和真机测量确定。
