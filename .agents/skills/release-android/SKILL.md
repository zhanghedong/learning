---
name: release-android
description: 一键构建、签名、上传并发布竹简 Android 正式版 APK 到自动更新服务器（含 OSS 分发与 latest.json 原子更新）。当用户要求打包发布 Android、发布安卓新版、更新 Android 自动更新服务器时使用。
---

# 竹简 Android 自动化打包与发布流程

当用户要求「打包发布 Android」「发布安卓」「更新 Android 自动更新服务器」时，按本技能完整执行，**不要停在本地打完 APK 让用户手动上传**。

## 执行步骤

### 1. 检查线上当前版本与本地版本号
先读取线上清单确认当前已发布的 `versionCode` 和 `versionName`：
```bash
curl -fsS https://review.studynote.me/downloads/android/latest.json
```
核对 `mobile/app.json` 中的 `expo.android.version` 和 `expo.android.versionCode`：
- 若本地 `versionCode` 小于或等于线上 `versionCode`，必须先递增 `expo.android.versionCode`（+1）并更新 `expo.android.version`（如 `0.1.11` → `0.1.12`）。

### 2. 提交并推送到 `origin`（严格遵循 `.agents/rules/release-workflow.md`）
- 检查 `git status`，将本版需要发布的改动（含 `mobile/app.json` 版本号变动）显式分文件 `git add` 后提交。注意不要把本机未跟踪的临时文件、签名密钥或备份纳入提交。
- 推送到 `origin` 并核对远端 SHA 与本地 `HEAD` 一致：
  ```bash
  BRANCH="$(git branch --show-current)"
  git push origin "HEAD:refs/heads/$BRANCH"
  git ls-remote --exit-code origin "refs/heads/$BRANCH"
  ```

### 3. 编写更新说明并执行一键发布脚本
根据上一个 Android 线上版本的 `revision` 到当前 `HEAD` 之间的改动，总结简明中文更新说明（2000 字以内），然后执行：
```bash
bash mobile/scripts/release-android.sh "<更新说明>"
```
脚本会自动完成以下全部动作：
1. 校验 `origin/<branch>` 的远端 SHA 与当前发布提交一致；
2. 创建干净的临时 detached worktree，执行 `npm ci && npm run typecheck && npm test`；
3. 注入 `REVIEW_BUILD_REVISION=<FULL_SHA>` 运行 `npx expo prebuild --platform android --clean --no-install`；
4. 拷贝正式签名密钥 `mobile/.signing/review-android-existing.keystore` 到 `android/app/debug.keystore`，运行 `./gradlew assembleRelease`；
5. 产出签名 APK 到 `output/review-<versionCode>.apk`，本地校验 `assets/app.config`（`buildRevision`、`defaultApiUrl`、`!allowLocalApi`）及正式 V2/V3 签名指纹（`fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`）；
6. 通过 `scp` 上传 APK 到生产服务器（`root@118.31.44.140`），以 `review-api` 用户加载 `/etc/review-api.env` 并调用 `/opt/review-api/review-api publish-android` 完成服务端校验、OSS 上传及 `latest.json` 原子更新；
7. 线上校验 `https://review.studynote.me/downloads/android/latest.json` 的 `versionCode`、`versionName`、`revision`、`sha256` 与 `/downloads/android/review-<versionCode>.apk` 的 `302` 重定向状态。

### 4. 汇报发布结果
发布完成后向用户汇报：
- 版本号与构建号（`versionName` / `versionCode`）
- 对应远端 Git SHA（40 位）与分支
- APK 路径与 SHA-256
- OSS 对象键（`ossKey`）与线上 `latest.json` / 下载入口校验结果
