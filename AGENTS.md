# Review 仓库工作规则

## Gemini 4 Neon 验证例外（2026-12-09 用户确认）

- 本仓库默认跳过 Gemini 4 Neon 独立验证和复验。仅当用户针对当前任务或版本明确要求 Gemini 4 Neon 验证或复验时调用。仅要求提交、发布、部署或真机安装，不触发 Gemini 4 Neon 验证。
- 用户明确要求验证时，沿用本机规则核对准确的提交版本或 diff 指纹。修正后按要求复验，并记录结论。
- 本例外仅适用于 Review 仓库。常规测试、类型检查和 [.agents/rules/release-workflow.md](.agents/rules/release-workflow.md) 中的发布流程仍适用。

## 发布必须先推送 origin

- 每次发布（含灰度、手动部署和安装包分发）都必须先提交本版源码和文档，并按 [发布流程](.agents/rules/release-workflow.md) 推送到 `origin`、核对远端 SHA，再从该提交构建。

## iOS 真机构建与启动闪退排查规则（2026-12-17 记录）

- **历史根因**：本地 `mobile/ios/` 与 `mobile/package.json` 长期复用旧 `Pods` / `Podfile.lock`，当 JS 侧新增 Expo 原生依赖（例如 `expo-application`）后未先执行 `pod install` 就直接 `xcodebuild`，会导致安装到真机后打开即闪退，报 `RCTFatalException: Unhandled JS Exception: Error: Cannot find native module '<ModuleName>'`。
- **构建前必检**：只要 `mobile/package.json` 有原生依赖变动，或 `mobile/ios/Podfile.lock` 未包含当前 `package.json` 里的 `expo-*` / `react-native-*` 原生模块，本地执行 `xcodebuild` 前**必须先运行** `cd mobile/ios && pod install`。
- **真机安装后必验**：安装到真机后，不要只看 `devicectl device process launch` 返回成功，要确认进程没有立即崩溃（可抓取 `devicectl device info files --domain-type systemCrashLogs` 或短时 `--console` 输出确认无 `RCTFatalException`）。
- **本机真机签名**：测试安装到 iPhone 17（UDID `00008150-0009349E3447C01C`）时使用已注册该设备的 `DEVELOPMENT_TEAM=2T3ARS728K`（`CODE_SIGN_STYLE=Automatic`）；TestFlight 正式发布脚本使用 `NV68YN2K8C`。
