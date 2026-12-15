# iOS TestFlight 与 App Store 发布配置

本文档记录竹简（Review Mobile）iOS 端在 **Fuzhou Zihuatanejo Information technology co., LTD** 主体下的所有 App Store Connect / TestFlight 配置、素材路径、审核文案与发布流程，便于后续查询与复用。

---

## 一、主体与 App 基本信息

| 配置项 | 值 |
| --- | --- |
| 公司主体（Developer Team） | `Fuzhou Zihuatanejo Information technology co., LTD` |
| Team ID | `NV68YN2K8C` |
| App Store Connect 名称 | `竹简·学习`（`竹简` 已被全局占用；iOS 桌面显示名由 `mobile/app.json` 控制为 `竹简`） |
| Apple ID（App ID） | `6847586365` |
| Bundle ID / SKU | `me.studynote.review` |
| 主语言 | 简体中文（`zh-Hans`） |
| 主分类（Primary Category） | `Education` |
| 会员到期提醒 | `Jan 9, 2027 GMT`（需 Account Holder 确认续费） |
| App Store Connect 页面 | <https://appstoreconnect.apple.com/apps/6847586365/distribution> |
| TestFlight 管理页面 | <https://appstoreconnect.apple.com/teams/26ea1f9f-830a-4cb7-8a57-22ecdada0773/apps/6847586365/testflight/ios> |

---

## 二、审核与公开资料（均使用英文便于审核阅读）

- **Feedback Email**：`studynoteme1@gmail.com`
- **Marketing / Support URL**：`https://review.studynote.me/support.html`
- **Privacy Policy URL**：`https://review.studynote.me/privacy.html`（已在 `web/privacy.html` 补齐运营主体 `Fuzhou Zihuatanejo Information technology co., LTD`）
- **Beta App Description**：
  > Zhujian is a daily study and AI tutoring app for K-12 students, featuring vocabulary dictation, classical poem recitation, spaced-repetition study plans, and photo-based AI Q&A.
- **Beta App Review Contact**：
  - First Name：`Hedong`
  - Last Name：`Zhang`
  - Phone：`+8613763895603`
  - Email：`zhanghedong@gmail.com`
- **Review Notes**：
  > Zhujian is a daily study and AI tutoring app for K-12 students. Local review features (vocabulary dictation, poem recitation, spaced-repetition study plans) work without sign-in. Cloud sync and AI Q&A require signing in.

---

## 三、TestFlight 测试群组与人员

- **Internal Testing 组**：`Core Team`（已开启 `Enable automatic distribution`，每次上传构建后自动推送）
  - `zhanghedong@gmail.com`（Admin，已加入）
- **External Testing 组**：`Beta Testers`
  - `czongmin@gmail.com`（已加入；首次外测需在组内关联构建并提交一次 Beta App Review）

---

## 四、本地工程与素材目录

- **Expo 配置**：[mobile/app.json](../app.json)
  - `ios.bundleIdentifier`: `me.studynote.review`
  - `ios.appleTeamId`: `NV68YN2K8C`
  - `ios.infoPlist.ITSAppUsesNonExemptEncryption`: `false`（免去每次上传手动填写出口合规）
  - `plugins`: `["expo-secure-store", { "faceIDPermission": false }]`（避免注入无关的 Face ID 权限说明）
- **导出配置**：[mobile/scripts/ios-export-options.plist](../scripts/ios-export-options.plist)
- **一键发布脚本**：[mobile/scripts/release-ios-testflight.sh](../scripts/release-ios-testflight.sh)
- **App Store 素材目录**：`mobile/assets/app-store/`（均已上传至 App Store Connect）
  - `app-icon-1024x1024.png`（1024×1024，无 Alpha 通道）
  - `iphone/`（iPhone 6.9" 模拟器截图，1320×2868：`01-today.png`、`02-tutor.png`、`03-library.png`、`04-profile.png`）
  - `ipad/`（iPad Pro 13" 模拟器截图，2064×2752：`01-today.png`、`02-tutor.png`、`03-library.png`、`04-profile.png`）

---

## 五、发布命令与常见避坑

1. 按仓库规则先递增 `mobile/app.json` 的 `expo.ios.buildNumber`，提交并推送到 `origin/main`，核对远端 SHA。
2. 执行发布脚本：
   ```bash
   ./mobile/scripts/release-ios-testflight.sh <已确认的完整Git SHA>
   ```
3. **已知避坑**：
   - **App Icon Alpha 通道（ITMS-90717）**：`mobile/assets/icon.png` 必须是无 Alpha 通道的 1024×1024 PNG（`sips -g hasAlpha mobile/assets/icon.png` 必须为 `no`）。
   - **Homebrew `rsync` 冲突（`exportArchive Copy failed`）**：导出时必须把系统 `/usr/bin` 置于 `PATH` 最前（`PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"`），脚本已内置该处理。

---

## 六、历次 TestFlight 发布记录

| 日期 | 版本 / 构建号 | 分支 | Git SHA | 说明 |
| --- | --- | --- | --- | --- |
| 2026-12-15 | `0.1.0 (27)` | `main` | `303afea195319c94b471ab7624371556b66f0b56` | 首次在 Fuzhou Zihuatanejo 公司主体下发布 TestFlight |
