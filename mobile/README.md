# Review for iPad

Review 原生学习客户端，优先适配 iPad。React Native + Go + 服务器 SQLite，提供账号登录、离线学习与进度同步。6 套词卡、古诗文和期中冲刺计划已接入；正式 API 已部署到 https://review.studynote.me，Release 已覆盖安装至 iPhone (2)。

使用见 [使用说明](docs/使用说明.md)，发布与验收边界见 [P5 执行记录](docs/P5执行记录.md)。邮件/短信服务暂未配置，仅开放已有账号登录；初始账号先改密。iPad 真机专项验收待后续连接设备。

## 开发

需要 Node.js、完整 Xcode、CocoaPods；依赖版本由 package-lock.json 固定。

```bash
cd mobile
npm ci
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
npm run typecheck
npm start
```

项目只配置 iOS/iPad，支持横竖屏。Expo Router 页面位于 `src/app/`。应用标识固定为 `me.studynote.review`，后续覆盖安装不要随意修改。

## 安装到目标 iPad

1. 数据线连接 iPad，解锁并信任 Mac，开启开发者模式。
2. 在 Xcode 的 Settings → Accounts 登录自己的 Apple ID；应用使用自己的签名团队。
3. 在 `mobile/` 执行：

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
npm run ios:release
```

在设备选择器中明确选择目标 iPad。经用户授权，可先在“iPhone (2)”临时验证：

```bash
REVIEW_ALLOW_IPHONE=1 npm run ios:release -- --device 00008030-000A48413E51802E
```

该开关只在本次原生工程生成时允许 iPhone；切回 iPad 专用构建时重新执行 `npx expo prebuild --platform ios` 并检查 `TARGETED_DEVICE_FAMILY = 2`，签名团队可能需要重新确认。

如果自动签名需要首次配置：

```bash
npx expo prebuild --platform ios
open ios/Review.xcworkspace
```

在 Review target 的 Signing & Capabilities 中选择自己的 Team，并开启 Automatically manage signing；在 Xcode 选择目标 iPad 与 Release 配置后运行。免费团队通常需要每 7 天重新签名覆盖安装，覆盖前先备份，不删除原应用。

生成的 `ios/` 不提交，JS 依赖、app.json 与锁文件是工程来源；本地 Xcode 签名设置重建原生工程后可能需重新选择。

## P0 实机走查

- Release 安装后停止 Metro，iPad 独立启动成功。
- 点击“保存一次验证记录”，记住数字；划掉 App 再打开，数字保持。
- 重启 iPad 后数字保持；用同标识、同团队覆盖安装后再次核对。
- 点击“朗读英语”，确认实际听到声音，快速点击无重叠；同时观察静音及音量对实际播放的影响。
- 横竖屏切换后两项操作均可见；横屏双列、竖屏单列（以可用宽度为准）。

“朗读请求完成”仅表示系统回调，不代表已经人工确认可听。P0 的验证记录使用专用 `p0/device-check` 键，不属于教材进度，后续备份应按教材 manifest 筛选。

规划与执行结果见 [迁移规划](docs/React-Native迁移规划.md) 和 [P0 执行记录](docs/P0执行记录.md)。

最新系统范围与接口设计见 [服务端与账号方案](docs/服务端与账号方案.md)。账号入口位于首页右侧/顶部。当前本地保存次数仍是 P0 设备验证数据，不会作为账号学习进度上传。

P1 环境配置与接口详见 [服务端部署与联调](../server/docs/部署与联调.md)，本轮验收结果见 [P1 执行记录](docs/P1执行记录.md)。正式构建通过 `EXPO_PUBLIC_API_URL` 指定 HTTPS 根地址。

## 内容与同步验证

首页提供 6 套词卡（1728 条）、古诗文（26 篇）及 17 天期中计划（104 项）。登录后按服务器和账号隔离缓存，学习先落本机，联网自动上传；离线修改持久保留，版本冲突由用户选择。

```bash
npm run content:check
npm run typecheck
npm test
npm run test:system
```

测试要求支持 `node:sqlite` 和 TypeScript strip-types 的 Node.js（本次使用 Node 24）及 Go 工具链。系统测试启动临时 Go 服务和两份独立客户端数据库，不连接线上服务。内容变更后执行 `npm run content:extract`，同时更新客户端及服务端允许条目。

备份中心支持全部模块文件导出/预览恢复、访客迁入、本机与云端覆盖备份，以及词卡/古诗文旧同步码迁移。期中计划使用网页勾选导出文件迁入。详细结果见 [P3](docs/P3执行记录.md)、[P4](docs/P4执行记录.md) 和 [期中计划执行记录](docs/期中冲刺计划执行记录.md)。
