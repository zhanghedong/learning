# Review

Review 是用于词卡、古诗文背诵和复习计划的学习项目，包含网页、iOS/iPad 客户端和学习进度服务。

## 目录

| 目录 | 内容 |
| --- | --- |
| `web/` | 静态网页、教材页面与浏览器端学习数据 |
| `mobile/` | Expo 客户端、内容提取脚本与测试 |
| `server/` | Go API、SQLite 迁移、服务端测试与部署配置 |
| `sync_api/` | Python 旧版同步服务 |
| `scripts/` | 教材数据转换与打印材料生成脚本 |
| `sources/`、`resources/raw/` | 教材输入数据与古诗文原始数据 |
| `deploy/` | 静态站点和旧版同步服务的部署配置 |
| `docs/` | 学习功能设计与数据格式 |

## 本地运行

- 网页：从仓库根目录运行 `python3 -m http.server 8765 --directory web`，访问 `http://localhost:8765`。
- 移动端：在 `mobile/` 运行 `npm ci` 和 `npm start`。真机安装、测试与内容同步见 [移动端说明](mobile/README.md)。当前 Git 忽略规则沿用旧仓库，移动端源码随本地目录迁移。
- 服务端：在 `server/` 运行 `go test ./...`。本地 API 配置见 [服务端说明](server/README.md)。

教材脚本可从仓库根目录按 `python3 scripts/<脚本名>.py` 运行。源文件和参数示例见各脚本。打印材料生成至 `output/A4打印材料/`。在 macOS 上可用以下命令临时安装所需的 Python 依赖并生成英语打印材料：

```sh
uv run --no-project --with python-docx --with reportlab --with pypdf python scripts/build_printable_pdfs.py
```
