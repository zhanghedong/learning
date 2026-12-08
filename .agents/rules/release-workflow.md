# 发布与 GitHub 同步规范（项目规则）

适用于本仓库（`mobile/`、`server/`、`web/`）的所有版本发布与真机/线上部署流程。

## 核心规则：先推送 GitHub，再执行发布
1. **每次发布前必须先提交并推送到 GitHub 云端（`origin main`）**：
   - 包括但不限于：线上 Go API（`review-api`）部署、家长管理后台（`web/admin/`）发布、iOS / Android 真机 Release 编译安装。
2. **发布前标准检查顺序**：
   1. 运行对应测试与类型检查（`mobile/`: `npm run typecheck && npm test`；`server/`: `go test ./...`）。
   2. 检查 `git status`，确认无遗漏改动且不包含敏感凭据（`.env`、密钥、数据库备份等）。
   3. `git commit` 提交所有相关改动。
   4. `git push origin main` 推送到 GitHub 云端并确认推送成功。
   5. 再执行服务端部署或移动端真机编译安装。
