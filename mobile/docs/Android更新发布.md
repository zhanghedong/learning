# 竹简 Android 更新发布

Android App 打开时会自动检查更新，发现更高构建号时提示一次。用户可以选「稍后」继续使用，也可以选「下载并安装」直达官方 APK。下载完成后用 Android 系统安装器确认覆盖安装。「我的 → 关于竹简 → 检查更新」保留手动入口。已有安装包需要先升级到包含启动检查的版本，才能在打开 App 时收到提示。

## 构建与发布

1. 提高 `mobile/app.json` 的 `android.versionCode`，并更新 `android.version`。按[仓库发布规范](../../.agents/rules/release-workflow.md)完成测试、提交和远端 SHA 核对，从确认过的提交构建。设置 `REVIEW_BUILD_REVISION` 为该提交的完整 40 位 SHA。
2. 用 Expo Prebuild 更新 Android 原生项目，将本机已验证的 `mobile/.signing/review-android-existing.keystore` 复制到生成目录 `mobile/android/app/debug.keystore`，再用 Gradle 生成独立可安装的 Release APK。用 `aapt dump badging` 和 `apksigner verify --print-certs` 核对包名、版本、构建号、目标 ABI 和签名。正式包的签名证书 SHA-256 为 `fac61745dc0903786fb9ede62a962b399f7348f0bb6f899b8332667591033b9c`。
3. 在管理后台选择「Android 版本」，填写更新说明，选择 APK，点击「上传并发布」。后台校验包名、证书、构建来源字段和版本，将 APK 保存为 `review-<构建号>.apk`，再原子替换 `latest.json`。版本记录与客户端下载清单同步更新，升级方式为提示升级。每个构建号对应一个不可覆盖的 APK。
4. 核对线上清单、下载地址及 APK SHA-256，再用旧版客户端验证提示、点下载、系统覆盖安装、原有账号和学习进度。记录构建号、提交 SHA 和验证结果。首个支持启动检查的版本也可以由旧版用户在关于页手动下载。

## 服务器启用

同批部署 Go API、管理后台和 [Nginx 配置](../../deploy/nginx/review.studynote.me.conf)中的 Android 发布接口。下载静态路由继续使用既有的 `/downloads/android/`，原有清单会作为首条已有版本保留。

在 Linux 服务器安装官方 Android SDK Build Tools 和 Java 运行时，让 `review-api` 服务账号可执行 `aapt`、`apksigner` 和 Java。在 `/etc/review-api.env` 配置 `REVIEW_ANDROID_BUILD_TOOLS` 为工具所在的绝对目录，`REVIEW_ANDROID_RELEASE_DIR=/data/review-distribution/downloads/android`。将此目录交给服务账号写入，同时确保 Nginx 可遍历目录并读取公开文件。保留既有 APK 和 `latest.json`。

发布接口支持最大 200 MiB 的 APK。启用后先核对后台能读取既有版本，线上清单和 APK 仍可下载，再进行正式上传。iOS 发布使用 TestFlight。

## 0.1.10（构建 11）

新增考前单元速刷，支持按学科、教材和单元选择复习范围。英语速刷卡片正面显示中文，翻面查看英文与音标。优化底部抽屉在键盘弹出时的显示。沿用可跳过的升级提示。
