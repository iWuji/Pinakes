<div align="center">

**简体中文 · [English](README.en.md)**

# Pinakes

**在 Obsidian 里整理研究方向，一次读一篇论文。**

[![Obsidian Desktop](https://img.shields.io/badge/Obsidian-Desktop-705A92?style=flat-square&logo=obsidian&logoColor=white)](https://obsidian.md)
[![Release](https://img.shields.io/github/v/release/iWuji/Pinakes?style=flat-square&color=577662)](https://github.com/iWuji/Pinakes/releases)
[![Markdown](https://img.shields.io/badge/Storage-Markdown-B28763?style=flat-square)](#数据与网络)

[安装](#安装) · [开始使用](#开始使用) · [AI 对话](#ai-对话) · [备份与分享](#备份与分享) · [操作演示](docs/demo.md)

</div>

Pinakes 是一款 Obsidian 桌面插件。把 PDF 拖进研究方向，每篇论文都有一份可直接编辑的 Markdown 笔记。想找某篇论文时可以搜索，拿不定主意时就点「刷一刷」。读到一半关掉窗口，下次还能接着读、接着问。

整理、阅读和记录都可以在本地完成。**AI 可选**，支持本机 Codex CLI 和 OpenAI 兼容 API。

[![Pinakes 36 秒演示，展示刷一刷、论文卡片、AI 对话、笔记修改预览和关系图谱](docs/pinakes-demo-v2.gif)](docs/pinakes-demo.mp4)

**[观看 36 秒高清演示](docs/pinakes-demo.mp4)** · [分步说明](docs/demo.md) · [查看论文卡片大图](docs/pinakes-paper-card.jpg)

> 演示使用公开论文展示操作流程。本页介绍当前源码中的功能，已发布版本请以 [Releases](https://github.com/iWuji/Pinakes/releases) 的说明为准。

## 安装

适用于 macOS、Windows 和 Linux 上的 **Obsidian 桌面版 1.7.0+**。插件可独立运行，无需安装 Python 或其他社区插件。

1. 从 [GitHub Releases](https://github.com/iWuji/Pinakes/releases) 下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`。
2. 在要使用的 Obsidian 知识库中创建 `.obsidian/plugins/pinakes-explorer/`，把三个文件直接放入该目录。
3. 重启 Obsidian，在「设置 → 第三方插件」中启用 **Pinakes**。点击左侧 Pinakes 图标，或在命令面板搜索「打开首页」。

**更新**时先停用插件，只替换上述三个文件，再重新启用。保留插件目录中的设置、草稿和聊天记录。

想体验尚未发布的功能，可按[开发指南](docs/development.md)从源码构建。需要带模板和配套插件的独立新库，可查看[完整库安装说明](docs/installation.md)。

## 开始使用

### 先建方向，再收论文

在首页点「添加论文」。第一次可以新建一个大类别和研究方向，例如「推荐系统 → 生成式推荐」。选择一篇或多篇 PDF，核对题录后保存。也可以用 DOI 或 arXiv 链接读取信息，暂时没有 PDF 时先建笔记。

之后可以把 PDF 直接拖到目标方向。已有论文也能拖到另一个方向，移动后可撤销。想把不同方向的论文放在一起研究，就将它们加入同一个**专题**，保留原来的归属。

### 从「刷一刷」挑出下一篇

首页一次展示一篇论文，优先推荐未读内容。可以限定方向、看简介和标签，再决定「换一篇」还是「读这一篇」。错过了感兴趣的论文，点「上一篇」就能找回。首页和论文卡片共享浏览进度，换篇不会把论文标成已读。

### 读原文，留下自己的判断

| 想做什么 | 在哪里操作 |
| --- | --- |
| 快速理解论文 | 打开论文卡片读「整体综述」，展开「论文细节」查看方法和实验 |
| 记录疑问 | 点击「阅读随记」直接写，或选中一段内容加入随记 |
| 整理题录 | 在卡片上编辑标题、作者、会议和标签，点击星级或阅读状态直接修改 |
| 找到相关工作 | 在关系图谱里查看和编辑改进、复用、竞争与结论分歧 |
| 继续研究 | 从阅读队列接着读，把随记中的问题整理为研究想法 |

## AI 对话

在「设置 → Pinakes → AI 对话」中选择已配置的本机 **Codex CLI**，或填写 **OpenAI 兼容 API** 的地址、密钥和模型。完成连接检查后，打开论文，点「问 AI」。

**对话跟着论文走。** 同一篇论文的卡片、Markdown 笔记和关联 PDF 共用对话。切换论文时，侧栏跟随最后操作的内容窗口。想对照另一篇原文又保留当前讨论，可以点图钉固定。对话和草稿默认保存在本机，重启后可以继续。

直接提问即可。输入 `/` 选择技能，输入 `@` 搜索并加入其他论文、研究方向或专题。

| 你可以这样试 | 用途 |
| --- | --- |
| `/速览` | 先判断这篇论文是否值得精读 |
| `/精读 重点解释公式 4，逐一说明符号` | 拆解方法和实验 |
| `/审稿 哪个结论缺少消融实验支持？` | 核对论文主张与证据 |
| 选 `/对比`，用 `@` 加入另一篇论文 | 比较数据集、基线和指标，检查结果能否直接比较 |
| `/完善 只补充论文细节中的实验部分，保留我的随记` | 生成可审阅的笔记修改建议 |

**先核对，再写入。** 在「查看本轮资料」中检查摘录和页码。关联 PDF 的全文检索需要单次授权。收到笔记修改建议后，点「查看修改」核对原文、改动和依据，点「应用修改」才会写入。Pinakes 会保留本地备份。

PDF 文字检索需要 Poppler 的 `pdftotext`，也可以手动加入选中文字。支持自定义 Markdown 技能，保存在库内的 `_pinakes/skills/`。详见[聊天技能](docs/guide.md#聊天技能)和[在对话中修改笔记](docs/guide.md#在对话中修改笔记)。

<details>
<summary>使用外部 AI agent 批量整理知识库</summary>

在源码工作区，或已导入 AI 协作指南的知识库中，让具备文件读写与 PDF 阅读能力的 agent 先读 `AGENTS.md`，再交给它录入任务。

```text
ingest /path/to/paper.pdf
```

`ingest` 是外部 agent 的任务约定。也可在命令面板运行「高级：复制论文收录指令」，按[录入流程](docs/wiki-conventions.md#7-录入流程)查重、阅读原文、补全笔记、维护关系和校验索引。

</details>

## 备份与分享

从首页「⋯ → 导入与导出」创建 `.pinakes.zip`。跨设备迁移时，将压缩包传到目标设备再导入。导入前可以查看差异，冲突默认保留本地文件。

- **备份或迁移**可以包含 PDF、附件和 AI 协作指南。导出前请查看文件范围，尤其是混有其他笔记的知识库。
- **分享论文**可选择单篇或整个方向，包含题录、综述和论文细节，排除私人随记和研究想法。PDF 需手动勾选。分享前请核对正文和附件。

## 数据与网络

- **本地文件**　论文、关系和阅读属性保存在 Markdown 中。停用插件后仍可打开笔记和 PDF。聊天记录位于插件目录的 `ai-chats/`，不随迁移包导出。卸载前请另行备份需要的插件数据。
- **联网查询**　识别到 arXiv 编号时可向 arXiv 查询题录，主动读取 DOI 时会向 Crossref 查询。Pinakes 不收集遥测数据。
- **模型服务**　发送消息时，所选服务可能收到问题、相关历史、笔记摘录和授权范围内的 PDF 文字或页面图像。临时对话关闭本地历史保存。API 密钥保存在本机插件设置中，请勿公开分享设置文件。

更多细节见[隐私与本地数据](docs/privacy.md)和[迁移指南](docs/guide.md#同步打包与接入论文库)。

## 文档与交流

[使用指南](docs/guide.md) · [文档目录](docs/README.md) · [开发指南](docs/development.md) · [发布规范](docs/releasing.md) · [贡献指南](CONTRIBUTING.md)

论文 Wiki 的组织方式参考了 Andrej Karpathy 的 [LLM Wiki](docs/llm-wiki.md)（[上游原文](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）。Pinakes 的论文结构和协作流程见[知识库约定](docs/wiki-conventions.md)。

欢迎在 [Issues](https://github.com/iWuji/Pinakes/issues) 提交建议或报告问题。请附上 Obsidian 和 Pinakes 版本、操作系统与复现步骤，并隐去个人资料和密钥。
