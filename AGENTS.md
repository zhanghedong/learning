# Review 仓库工作规则

## Gemini 4 Neon 验证例外（2026-12-09 用户确认）

- 本仓库默认跳过 Gemini 4 Neon 独立验证和复验。仅当用户针对当前任务或版本明确要求 Gemini 4 Neon 验证或复验时调用。仅要求提交、发布、部署或真机安装，不触发 Gemini 4 Neon 验证。
- 用户明确要求验证时，沿用本机规则核对准确的提交版本或 diff 指纹。修正后按要求复验，并记录结论。
- 本例外仅适用于 Review 仓库。常规测试、类型检查和 [.agents/rules/release-workflow.md](.agents/rules/release-workflow.md) 中的发布流程仍适用。

## 发布必须先推送 origin

- 每次发布（含灰度、手动部署和安装包分发）都必须先提交本版源码和文档，并按 [发布流程](.agents/rules/release-workflow.md) 推送到 `origin`、核对远端 SHA，再从该提交构建。
