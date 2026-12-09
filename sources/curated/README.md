# 整理后可用内容目录（`sources/curated/`）

本目录保存**经课本核对、按课本目录顺序整理后的权威学习内容与卡片生成产物**。
所有正式学习卡片的生成与导入，统一以本目录为唯一上游数据源，不再直接读取 `sources/reference/` 或项目外目录。

## 目录分层原则

- [`sources/reference/`](../reference/)：**参考内容（只读归档）**——存放 PDF 课本提取原文、外部切入的古诗文参考数据（如 `middle.ts`）等原始资料，用于溯源与人工校对。
- `sources/curated/<教材标识>/`：**整理后可用内容（唯一权威源）**——按教材册次建目录，每个目录包含：
  - `toc.json`：严格对应课本目录顺序的单元、课次、页码清单（作为顺序校验基准）。
  - `words.json`：全册《读读写写》字词表（核对课本硬笔书法范字框，含拼音、释义、课文原句例句、页码）。
  - `recitations.json`：全册古诗文（按课本顺序含单元内诗文与课外古诗词诵读，合并课本原文、课下注释与朝代/作者/背景/译文）。
  - `cards.json`：由生成脚本按统一规则产出的标准卡片包，可直接校验并导入服务端。

## 卡片生成规则（语文）

1. **严格按课本顺序建节点**
   - 节点 `sortOrder` 与课本页码 `textbookPage` 必须严格单调递增，不允许把补全篇目或《课外古诗词诵读（上）》追加到全书末尾。
   - 现代文《读读写写》归入字词册（如 `tb_pep_cn_8a_full`），不再将文言文释词混入字词册。
   - 古诗文全册归入古诗文册（如 `tb_pep_poem_8a_full`），课内精读非必背文言文（如第 25 课《周亚夫军细柳》）按课本原位编排，并通过 `requiredRecitation: false` 区分。
2. **三类标准卡片结构（与服务端及移动端 `today.tsx` 契约一致）**
   - **字词卡（`templateType: "word"`）**：每词 1 张。
     - `prompt`: `{ pinyin, hint, meta }`（`meta` 注明教材、单元、课次、页码）
     - `answer`: `{ hanzi, meaning, example }`（优先采用课文原句作例句）
   - **古诗文背诵/精读卡（`templateType: "poem"`）**：诗词整首 1 张；较长文言文按自然语义分段，每段 1 张。
     - `prompt`: `{ title, author, lines, meta }`
     - `answer`: `{ keywordNote }`（采用 `【词】释义。` 格式，与移动端释词高亮解析器兼容）
   - **文学常识卡（`templateType: "qa"`）**：每篇古诗文配 1 张，排在该篇 `poem` 卡之后。
     - `prompt`: `{ question, hint, meta }`
     - `answer`: `{ answer, detail }`（朝代 + 作者 + 作者简介 + 创作背景 + 作品价值）
3. **脚本化生成与自动校验**
   - 卡片内容与生成规则均保存在仓库中，便于 Git 版本追踪、人工复核与跨环境重建数据库。
   - 八年级上册语文生成与校验命令：
     ```sh
     python3 scripts/build_grade8a_chinese_cards.py
     python3 scripts/build_grade8a_chinese_cards.py --check
     ```

## 同步八年级上册语文开发库

先校验卡片包，备份目标 SQLite 库。指定 `--db` 试导入会列出节点移动、卡片复用与新增数量，以及归档明细，随后回滚事务。

```sh
python3 scripts/build_grade8a_chinese_cards.py --check
python3 scripts/import_grade8a_chinese_cards.py --db server/data/review-dev.db
```

加上 `--publish-by` 可同时预览教材版本，值为目标库已有家长账号的 `users.id`。再加 `--apply` 后，两册卡片和客户端可下载的版本快照在同一事务内写入。相同内容重复发布不会新增版本。

```sh
python3 scripts/import_grade8a_chinese_cards.py --db server/data/review-dev.db \
  --publish-by "$review_parent_id" --apply
```

原有课次与匹配到的卡片继续使用数据库中的 ID。移出字词册的文言释词和内容发生实质变化的旧背诵段保留为归档记录，已有进度与复习事件仍关联原卡。归档节点保留在管理端草稿中。使用此脚本发布这两册时，学生下载的快照仅包含整理版目录和可学习卡片。

## 已整理教材清单

| 目录 | 教材 | 字词册 | 古诗文册 | 生成脚本 |
| --- | --- | --- | --- | --- |
| `pep-chinese-grade8a/` | 统编版语文八年级上册 | 18 课 / 207 词 | 10 组 / 27 篇 / 71 卡（44 背诵段 + 27 常识） | `scripts/build_grade8a_chinese_cards.py` |
