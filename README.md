<div align="center">

<img src="docs/showcase/mark.svg" width="72" alt="">

# Pinakes

**从读论文到做研究，让想法在你与 AI 之间长出来。**

[让 AI 安装](#让-ai-安装)　·　[下载 Mac 版](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.3/Pinakes-0.1.0-alpha.3-macOS-arm64.dmg)　·　[安装 Obsidian 插件](#安装)　·　[iPhone 与 iPad](#在不同设备上继续研究)　·　[English](README.en.md)

[![Pinakes 演示节选，从论文原文、AI 追问到研究提纲。点击下载 80 秒完整影片。](docs/showcase/preview.gif)](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4)

**[▶ 80 秒完整演示](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4)**　·　[30 秒短片](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-30s.mp4)　·　[分镜与论文来源](docs/demo.md)

</div>

Pinakes 是一个本地优先的研究工作区。读 PDF 时随手记下的问题，可以带进下一篇论文、下一次 AI 对话，最后写进自己的研究提纲。论文笔记、专题和想法都是可直接编辑的 Markdown 文件。**不接 AI、不开同步，也可以读论文、做批注、整理资料。**

| 选择入口 | 使用场景 | 当前版本 |
| --- | --- | --- |
| **Mac 独立应用** | 打开就试读四篇经典论文，原文和笔记并排看 | [Apple Silicon 预览版](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.3) · macOS 13+，临时签名，未公证 |
| **Obsidian 桌面插件** | 在已有的知识库中继续研究，沿用双链和编辑习惯 | [0.1.2](https://github.com/iWuji/Pinakes/releases/tag/0.1.2) · macOS、Windows、Linux |
| **iPhone 与 iPad** | 在路上记下问题，在平板上读原文、做批注 | 开发中 · 尚无公开安装包 |

## 让 AI 安装

复制下面这句话，发给能操作你电脑的 AI 助手（如 Codex）。M 系列 Mac 优先安装独立预览版。要装插件，在句末加上「只装 Obsidian 插件」。

```text
请帮我安装 Pinakes，按这份指南选择版本并校验下载文件 https://raw.githubusercontent.com/iWuji/Pinakes/main/docs/ai-install.md
```

## 一条批注，怎么变成自己的研究？

> 给大语言模型同样多的可训练参数，把它们都放在输入端，还是分到每一层，哪种做法更适合写摘要？

打开 Mac 版的示例库，就能沿着演示里的两篇论文试一遍。

### 01　把问题留在原文旁边

从首页「刷一刷」挑一篇论文，或把自己的 PDF 拖进研究方向。打开 **Prefix-Tuning**，在方法图旁划出多层前缀的描述，写下「如果只改输入端呢？」。下次点这条批注，就能回到原文所在页。

![Mac 双栏阅读界面，左边是带高亮的 Prefix-Tuning 原文与方法图，右边是中文 Markdown 笔记](docs/showcase/reader.png)

读到难处，可以只翻译选中的段落，也可以整页对照。Mac 版提供联网、本机和 AI 翻译，译文缓存在本机。Apple 本机翻译需要 macOS 26。

### 02　两篇论文的分数，能直接比吗？

沿关系图谱找到 **Prompt Tuning**。它把一串可学习的向量放在输入端，正好回应了刚才的问题。把两篇论文放进同一份专题，保留各自的研究方向。

这时最容易犯的错是直接比较分数。演示选取的两组结果，一组用 BART 做摘要，另一组用 T5 做语言理解。模型和任务都变了，单看分数无法判断参数放在哪里更好。

### 03　让 AI 追问，自己判断

在 Mac 对话框输入 `/` 选择科研技能，也可以直接问。试着按顺序提出这三个问题。

| 你想弄清什么 | 可以这样问 |
| --- | --- |
| 原文到底说了什么 | “请指出两篇论文分别在哪一节定义可训练参数，附上原文依据。” |
| 哪一步推理站不住 | “先别给我方案。一次只问一个问题，帮我找出这个比较里没控制住的变量。” |
| 还缺什么证据 | “找用同一模型、同一数据集比较这两种方法的工作。区分只有摘要的线索和已核对的结果。” |

看论文时可以直接输入 `/annotate 训练时哪些参数参与更新？`，逐条回到 PDF 核对，再勾选要保留的旁注。想系统梳理一篇论文，用 `/ingest` 让模型分批阅读可提取的全文并起草笔记。发送前请确认资料适合交给所选模型。

**Deep Research** 可以联网检索文献，生成带来源的专题草稿。沿引用核对题录和原文，把值得精读的参考论文直接拖进论文库。检索结果可能只有摘要，引用仍需人工核实。

### 04　把判断和理由一起留下来

在 **Ideas** 里保留最初的问题，另开子想法记录不同解释。把「为什么放弃直接比分数」写进这条想法的研究记忆。下次讨论时，就能从「还要控制哪些变量」接着聊。

往后，实验计划、观察结果和写作提纲可以放在同一条想法下。成稿时回看，哪些是论文结论、哪些是自己的推测、哪些还缺证据，一目了然。片中的实验是待验证的设计示例。

## 在不同设备上继续研究

<p align="center">
  <img src="docs/showcase/ipad.png" width="49%" alt="iPad 开发版的侧栏、阅读队列和研究方向">
  &nbsp;&nbsp;
  <img src="docs/showcase/iphone.png" width="33%" alt="iPhone 开发版的全屏论文关系图谱">
</p>

**Mac** 适合集中整理和写作。**iPad** 用侧栏切换方向，留出大块空间看图表和标注原文。**iPhone** 可以翻阅队列、查看图谱、记下一闪而过的想法。上图为移动端开发版。

- **按内容同步。** Mac 可通过共享文件夹、Git 或 GitHub 私有仓库同步。使用 Git 时，可把论文与笔记、专题调研、研究想法分别放进不同仓库，先预览变更再确认。
- **原文单独管理。** Git 同步包含笔记和论文批注，PDF 原文、译文缓存、聊天记录和服务密钥文件不上传。换设备后需要另行补齐 PDF。笔记正文中的私人内容会随文件同步。
- **按设备选择 AI。** Mac 和插件可用本机 Codex CLI 或 OpenAI 兼容 API。移动开发版通过 API 接入，不复用 Mac 的 Codex 登录。联网检索会发送查询词，模型服务可能收到问题、历史和所选资料。Mac 的 Codex 完全访问允许执行命令和改写库外文件，请谨慎开启。

## 如何更新

- **Mac** · 从 0.1.0-alpha.3 起，在菜单「Pinakes → 检查更新…」中确认下载，校验通过后重启。请将 Pinakes.app 放在「应用程序」内。预览版未公证，系统可能再次要求确认。
- **Obsidian** · 从 0.1.2 起，在「设置 → Pinakes」点「检查更新」，选中新版后重启 Obsidian。GitHub 手动安装版只备份和替换三个插件文件，保留设置和对话。

更早版本需要先按下方说明手动升级一次。每日检查默认关闭，开启后只向 GitHub 查询公开版本，不发送库内容，也不会自动安装。

## 安装

### Mac 独立应用

1. [下载 DMG](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.3/Pinakes-0.1.0-alpha.3-macOS-arm64.dmg)，打开后将 Pinakes 拖到右侧「应用程序」文件夹。
2. 从「应用程序」启动，选择试读示例库，或打开自己的研究库。预览期间建议先备份重要资料。
3. 如果 macOS 提示无法验证开发者，请先核对[来源和 SHA-256](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.3)。确认信任后，可在「系统设置 → 隐私与安全性」选择「仍要打开」。[Apple 说明](https://support.apple.com/zh-cn/102445)

### Obsidian 桌面插件

1. 使用 Obsidian 桌面版 1.7.0 或更高版本。从[同一插件版本](https://github.com/iWuji/Pinakes/releases/tag/0.1.2)下载 [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.2/main.js)、[manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.2/manifest.json) 和 [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.2/styles.css)。
2. 将三个文件放入知识库的 `.obsidian/plugins/pinakes-explorer/`，重启 Obsidian，在「设置 → 第三方插件」启用 Pinakes。
3. 点击左侧图标打开首页。手动更新时先停用插件，只替换上述三个文件，保留个人设置和聊天记录。

插件可通过 `.pinakes.zip` 备份、迁移或分享选定资料。各端功能和版本独立，插件操作见[36 秒演示](docs/demo.md#obsidian)和[使用指南](docs/guide.md)。

## 文档与交流

[Mac 使用与构建](https://github.com/iWuji/Pinakes/blob/macos-0.1.0-alpha.3/desktop/README.md) · [插件隐私说明](docs/privacy.md) · [知识库约定](docs/wiki-conventions.md) · [文档目录](docs/README.md) · [贡献指南](CONTRIBUTING.md) · [反馈问题](https://github.com/iWuji/Pinakes/issues)

知识库的组织方式参考了 Andrej Karpathy 的 [LLM Wiki](docs/llm-wiki.md)（[上游原文](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）。反馈问题时请注明客户端、版本、操作系统和复现步骤，并隐去私人笔记与密钥。
