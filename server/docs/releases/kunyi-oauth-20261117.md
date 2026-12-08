# Kunyi OAuth 后端上线记录

北京时间 2026-11-17，生产环境 `review.studynote.me`。

- 后端发布号：`kunyi-oauth-20261117T080556Z`。
- 基础 Git 提交：`c619ab5db6f4c07fa6ab931930c50b5547bd2589`，含本次工作区 OAuth 实现。未提交的其他前端及移动端改动未发布。
- 已部署二进制 SHA-256：`cefc7a21de6d5ecadac3060c147653cc86ec16853e9a5ce8c1126fe5c7f31a65`。
- 发布前二进制 SHA-256：`590e1737eaf0af4b17f234469b20341f410c2ed387ef031491f48eaa3989ec76`。
- 服务器发布目录：`/opt/review-api/releases/kunyi-oauth-20261117T080556Z/`，包含精确源码快照、构建信息、旧二进制及发布前一致性数据库备份；敏感配置备份限制访问，不在本机或聊天保存。
- Schema 从 2 升到 3；3 个原账号、9 条学习进度记录均保留，数据库完整性通过。
- AppKey 505486；已安全配置 App Secret 和独立令牌加密密钥。授权管理账号是 Review 手机号尾号 5603，当前须先修改初始密码。未绕过初始密码检查。
- 本次只替换 Go 服务及配置，重启 review-api；没有发布前端或 reload Nginx。
- 全量 `go test -race ./...`、`go vet ./...` 和 Linux amd64 构建通过。修正现有课程测试过时的 15 套断言为当前 16 套，并验证所有课程同步。
- 线上入口 200；无效 state 的回调 303 跳至固定失败结果页；取消结果文案正常；未登录发起授权 401；原首页、账号能力、学习进度访问限制正常。API 代理 access_log off，配置文件权限 0640，备份 timer 正常。
- 检查时 Kunyi 显示 Under Review / Test；权限组仅 SystemAPI、TestAPI。真实卖家授权、令牌交换、取消授权回跳和商品/聊天业务调用尚未验证。

授权入口：`https://review.studynote.me/api/v1/alibaba/oauth/connect`。

后续需由管理账号持有人先修改 Review 初始密码，再从授权入口登录，并在阿里页面确认卖家授权。如果测试状态不允许目标卖家授权，先配置平台允许的测试卖家或等待审核。正式业务调用还须确认对应业务权限，聊天记录能力尚待平台答复。

## 真实授权联调与修复

北京时间 2026-11-17 16:24 左右完成：

- 在卖家资料确认 member ID 为 `kunpengyi`，按官方 Configure seller authorization 文档（docId=55）加入 Kunyi 的 Authorized Seller Whitelist。授权策略为 Allow binding user to authorize，最多 10 位卖家；此前白名单为空导致 Seller short code 报错。
- 使用新建的 Review 管理账号（手机号尾号 6668）发起授权，阿里已登录卖家完成确认，state 及浏览器绑定验证通过。
- 发现并修复 IOP 实际响应的卖家身份位于 `user_info.seller_id/user_id`，此前仅解析顶层身份导致误报换令牌失败；兼容两种格式，新增回归测试。安全诊断仅记录固定错误类别和已知字段类型，不记录授权码、密钥、令牌及原始响应。
- 最终修复发布：`kunyi-oauth-fix-20261117T082434Z`，二进制 SHA-256 `230f5309bbffeffdab4f1a6e3580e43d3ffddbad524f6b376f4fd7f584079ef0`，服务器同名 releases 目录保留源码快照及构建记录。
- 全量 `go test -race ./...`、`go vet ./...`、Linux amd64 编译通过，现网 healthz 正常。没有发布前端或调整 Nginx。
- 实际结果页显示授权成功；数据库中 1 条阿里授权密文记录，包含访问及刷新令牌。当前访问令牌到期时间为北京时间 2026-11-18 16:24:51；本版仍需重新授权续期，自动刷新为后续工作。
- 通过服务器内存解密并发起只读 `/alibaba/icbu/product/search/v2` 测试（page_index=1/page_size=1），HTTP 200，但平台 code 为 `InsufficientPermission`，未返回商品。未执行任何商品写入或上架。
- 结论：Test 状态下的白名单卖家 OAuth 已验证可用；商品业务权限仍未开通。聊天能力仍未获平台确认。正式业务调用需等待或申请相应业务权限，应用审核与业务权限不能混同。
