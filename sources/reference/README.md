# 参考内容目录（`sources/reference/`）

本目录保存**原始参考资料与课本提取原文**，仅用于核对、溯源与整理输入，**不直接作为卡片生成入口**。
最终生成学习卡片的内容统一存放在 [`sources/curated/`](../curated/)。

## 目录结构

| 路径 | 来源说明 | 用途 |
| --- | --- | --- |
| `textbooks/pep-chinese-grade8a-raw.txt` | 从 `sources/books/China-Textbook-New/初中/语文/统编版/语文八年级上册·统编版.pdf`（174 页）提取的全书逐页纯文本 | 核对目录顺序、课文原文、课下注释与页码 |
| `textbooks/pep-chinese-grade8a-pages.json` | 同上，按 PDF 页码结构化的 JSON 版本 | 供脚本检索与自动核对 |
| `ancient-poems/middle.ts` | 从外部仓库 `Ancient-Poems-and-Texts-for-Primary-and-Secondary-Schools/src/data/middle.ts` 切入本项目的参考副本 | 提供古诗文朝代、作者简介、创作背景、译文与注释补充 |

## 历史遗留参考文件（保留于 `sources/` 根目录兼容旧脚本）

- `sources/pep-chinese-grade8a-words.json`：旧版手工整理的 75 词表（仅覆盖 1、2、3、6 单元部分词条，缺失第 2、3 课及第 4、5 单元，且混入了文言文释词）。保留以兼容旧版网页脚本，新卡片不再以此为准。
- `sources/pep-chinese-grade8a-required-recitations.json`：旧版 26 篇必背古诗文 JSON（缺第 25 课《周亚夫军细柳》，且课外古诗词诵读（上）排在全书末尾而非第三单元后）。保留以兼容旧版网页与 `extract-content.mjs`，新卡片改以 `sources/curated/pep-chinese-grade8a/recitations.json` 为准。
