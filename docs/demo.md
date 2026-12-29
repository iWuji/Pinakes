# Pinakes 桌面版演示

[2 分钟完整版](showcase/Pinakes-Desktop.mp4?raw=true) · [30 秒短片](showcase/Pinakes-Desktop-30s.mp4?raw=true) · [论文来源与许可](showcase/credits.md) · [English](#desktop-film)

[![Pinakes 科研与工作两大模块和 AI 侧栏](showcase/desktop-preview.gif)](showcase/Pinakes-Desktop.mp4?raw=true)

画面来自 Mac 开发版与示例库，包含工作区全景与操作特写。工作库、自定义应用和多轮评论修改已包含在 Mac alpha.6。移动端仍在开发。AI 回复为预设示例，研究与工作数据用于说明操作。

| 时间 | 交互 |
| --- | --- |
| 00:05 | **Pinakes Research · Pinakes Work**　从欢迎页进入两个模块。 |
| 00:09 | 对照阅读，划选 PDF 添加批注。预览 AI 标出的原句，确认后再改批注。 |
| 00:22 | 在图谱查看论文、专题和研究想法的联系，打开关系编辑，把论文拖进 AI 对话。 |
| 00:36 | 让 AI 起草专题，先评论整段，再选中新增的句子继续修改。核对差异、确认追加后，自己补上判断。 |
| 01:00 | **用 AI 设计应用**　描述需要的视图和字段，预览无代码扩展，确认安装。 |
| 01:11 | 在新看板录入记录、调整状态，切到台账修改同一条记录。 |
| 01:20 | **人和 AI 接力编辑**　引用自己的草稿，让 AI 补表。点一格评论，再把修订版替换到编辑器里保存。 |
| 01:39 | 对照本地 Markdown，选择同步内容，查看手机和平板阅读界面。 |

## Desktop film

[Two-minute tour](showcase/Pinakes-Desktop.mp4?raw=true) · [30-second cut](showcase/Pinakes-Desktop-30s.mp4?raw=true)

**Pinakes Research** opens with reading and reviewing PDF annotations. At **00:22**, follow links between papers and research ideas. At **00:36**, comment twice on a draft, check the diff and add your own notes. **Pinakes Work** starts at **01:00**. Ask AI for a no-code app, review its configuration and install it. Switch between board and table views. At **01:20**, send your own draft to AI and comment on a single cell. At **01:39**, see local Markdown, sync options and mobile reading. The film uses development builds, sample libraries and scripted AI responses. Mobile apps are in development.

## 从读论文到做研究

[80 秒完整版](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4) · [30 秒短片](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-30s.mp4) · [论文来源与许可](showcase/credits.md) · [English](#film-guide)

[![从一条批注追到第二篇论文，再回到自己的研究问题](showcase/preview.gif)](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4)

## 跟着影片试一次

[Mac 预览版](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.6)的示例库已收录两篇主角论文。打开 **Prefix-Tuning** 和 **The Power of Scale for Parameter-Efficient Prompt Tuning**，从一个问题开始。

| 时间 | 画面 | 你可以试试 |
| --- | --- | --- |
| 00:00 | 让大模型写摘要 | 如果只能训练一小部分参数，应该把它们放在哪儿？ |
| 00:10 | 刷一刷、批注、对照阅读 | 在方法图旁写下问题，再从笔记跳回原文。 |
| 00:25 | AI 对话、图谱、方法示意图 | 顺着图谱找另一篇论文，核对输入端软提示与多层前缀的位置。 |
| 00:40 | 专题调研、追问、研究记忆 | 标出两篇论文的模型、任务和评测差异，留下放弃直接比分数的理由。 |
| 00:55 | 实验记录 | 固定模型、数据和参数预算，写下还需要控制的变量。 |
| 01:00 | 手机、平板和分仓同步 | 选择哪些笔记随设备同步，哪些想法留在本机。 |
| 01:10 | 写作提纲 | 将原文证据、自己的判断和待验证的假设分开。 |

影片结合产品界面和讲解动画。对话与实验计划为示例，未报告实测结果。iPhone 和 iPad 画面来自开发版。阅读与批注可离线完成，AI 对话及联网调研需要配置服务。

## Film guide

[Full film · 80s](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4) · [Short cut · 30s](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-30s.mp4) · [Papers and credits](showcase/credits.md)

The film has Chinese captions. Both papers are in the Mac sample library.

- **00:00–00:25** — Open Prefix-Tuning and annotate the diagram. With a fixed parameter budget, what if we trained only the input prompts?
- **00:25–00:40** — Follow the graph to Prompt Tuning and locate the learned parameters in both methods.
- **00:40–00:55** — Check which models and tasks produced the reported scores. Save the reason for dropping a direct comparison in the idea’s memory.
- **00:55–01:10** — Plan a controlled comparison and choose which notes to sync. Mobile screens show development builds.
- **01:10–01:20** — Outline the argument. Keep published findings, your interpretation, and untested hypotheses distinct.

The film combines app screens and explanatory animation. The dialogue and experiment plan are illustrative.

## Obsidian

[插件使用指南](https://github.com/iWuji/Pinakes/blob/obsidian/docs/guide.md) · [English walkthrough](#english-walkthrough)

## 演示内容

1. **首页与「刷一刷」**：按研究方向浏览论文库，一次推荐一篇未读论文，换篇不会把论文标成已读。
2. **论文卡片**：在卡片中切换阅读状态与重要度，在独立「阅读随记」分区记录个人思考，实时写回 Markdown。
3. **AI 对话**：绑定当前论文，输入 `/` 选择阅读技能、输入 `@` 引用其他论文，回答中的引用编号支持直跳 PDF 原页。
4. **安全修改预览**：查看原内容与修改建议的前后差异及 PDF 证据来源，确认后写入并自动保留本地备份；个人随记不受影响。
5. **关系图谱**：在知识结构、论文关系与研究演进视角间切换，悬停/聚焦节点追踪继承、复用、竞争与分歧关系。
6. **本地优先**：纯 Markdown 存储，AI 可选接入本机 Codex CLI 与 OpenAI 兼容 API，支持 `.pinakes.zip` 备份与脱敏分享。

## English walkthrough

[Obsidian guide](https://github.com/iWuji/Pinakes/blob/obsidian/docs/guide.md)

1. **Home & Shuffle**: Browse by research direction and review one unread recommendation at a time without marking skipped papers as read.
2. **Paper card**: Update reading status and importance, and write personal notes in a dedicated section synced directly to Markdown.
3. **AI chat**: Stay bound to the current paper, type `/` to pick a reading skill or `@` to reference another paper, and jump straight to cited PDF pages.
4. **Reviewed note edits**: Inspect side-by-side diffs and PDF evidence before applying changes with an automatic local backup; personal reading notes stay protected.
5. **Relation graph**: Switch between structure, paper relations, and timeline views to trace extends, uses, competes, and contradicts links.
6. **Local-first**: Everything lives in Markdown. AI is optional (Codex CLI or OpenAI-compatible API), with `.pinakes.zip` backup and sanitized sharing.
