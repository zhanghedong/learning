# 竹简 Android 自助更新

「我的 → 关于竹简」显示安装包内的版本和构建号。Android 支持手动检查更新，有新版时通过浏览器下载 APK，由用户在 Android 安装器中确认覆盖。iOS 可查看版本和构建号。

## 生成 APK

1. 每次发布前提高 `mobile/app.json` 的 `android.versionCode`，同时填写 `android.version`。两者分别对应实际 APK 的 `versionCode` 和 `versionName`。
2. 按[发布与 GitHub 同步规范](../../.agents/rules/release-workflow.md)测试、提交并推送。用相同提交构建。设置 `REVIEW_BUILD_REVISION` 为该提交的短哈希，可在关于页显示。
3. 用 Expo Prebuild 更新 Android 原生项目，然后将已验证的 `mobile/.signing/review-android-existing.keystore` 复制到 `mobile/android/app/debug.keystore`。当前 Release 配置读取这个路径。密钥只存本机。
4. 用 Gradle 生成独立可安装的 Release APK，支持目标设备的 ABI。在 Android SDK 的 Build Tools 中，用 `aapt dump badging` 检查包名、构建号和版本号，用 `apksigner verify --print-certs` 确认签名证书与上一版一致。首版兼容现有签名的 SHA-256 为 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`。

在旧版本上做一次覆盖安装测试，检查登录和本地学习进度，确认构建号正确。首次包含更新入口的 APK 需要手动发给仍在用旧包的用户。

## 发布到下载目录

启用仓库 Nginx 配置中的 `/downloads/android/` 路由，使用 `/data/review-distribution/downloads/android/` 保存发布文件。先把验证过的 APK 上传为对应构建号的 `review-2.apk`，并从 HTTPS 下载一次核对文件 SHA-256。每个构建号使用独立文件名。随后将新清单上传到同一目录，用原子重命名替换 `latest.json`。

```json
{
  "versionCode": 2,
  "versionName": "0.1.1",
  "notes": "新增 Android 更新入口。"
}
```

所有字段都必填。构建号必须和 APK 一致，更新说明最多 2,000 字符。App 根据构建号生成同域的 APK 地址。需要撤下故障版本时，可以先将清单指回上一版，已安装故障版本的用户需要一个构建号更高的修复包。
