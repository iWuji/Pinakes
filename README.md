<div align="center">

<img src="docs/showcase/mark.svg" width="72" alt="">

# Pinakes

**Your knowledge, experience, and intelligence.**

让思想在你与AI之间生长。

[下载 Mac 预览版](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.7)　·　[让 AI 安装](#让-ai-安装)　·　[Obsidian 插件](#obsidian-桌面插件)　·　[移动端](#在不同设备上继续研究)　·　[English](README.en.md)

[![Pinakes 桌面版演示，科研、工作与 AI 协作，点击观看完整版](docs/showcase/desktop-preview.gif)](docs/showcase/Pinakes-Desktop.mp4?raw=true)

**[▶ 2 分钟完整演示](docs/showcase/Pinakes-Desktop.mp4?raw=true)**　·　[30 秒短片](docs/showcase/Pinakes-Desktop-30s.mp4?raw=true)　·　[按时间看操作](docs/demo.md)

</div>

Pinakes 是一款本地优先的 AI 原生桌面应用，提供**科研和工作两大模块**。你和 AI 可以读写同一份 Markdown。离线时仍能阅读、搜索和编辑。

- **Pinakes Research · 科研**　并排阅读 PDF 和笔记，从图谱引用论文，把专题、想法和实验记录连起来。
- **Pinakes Work · 工作**　按自己的流程组织项目，把流程图、表格和清单保存为可复用的工作流。
- **AI 协作**　把资料拖进侧栏，或选中一段文字、一格表格直接评论。核对差异，再决定是否写回。
- **自定义应用**　在工作库告诉 AI 需要哪些字段和视图，预览配置，确认安装后直接使用。

> [Mac alpha.7](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.7) 已包含科研库、工作库、自定义应用和多轮评论修改。视频使用示例库和预设 AI 回复。移动端仍在开发。

[Obsidian 插件源码](https://github.com/iWuji/Pinakes/tree/obsidian) · [Desktop 扩展示例](desktop/extensions)

## Pinakes Research · 从阅读到自己的研究

打开「对照」，并排查看 PDF 和笔记。选中原文就能提问、翻译或写批注。输入 `/annotate` 让 AI 找出相关原句，逐条核对后再添加。你可以继续编辑批注，PDF 原文保持不变。

![对照阅读 PDF 和 Markdown 笔记](docs/showcase/desktop-reading.jpg)

在关系图谱里查看论文、专题和自己的研究想法。点论文节点可以编辑关联，把多篇论文拖进 AI 侧栏就能一起提问。点击回答中的引用编号，回到原文核对。

让 AI 起草专题，给整版提意见，或点选新增的一句话继续追问。确认追加后，直接在笔记里补上自己的判断。把关键条件留在研究记忆里，下次讨论时接着用。

[观看 80 秒科研案例](docs/showcase/Pinakes-Research.mp4?raw=true) · [示例论文与许可](docs/showcase/credits.md)

## Pinakes Work · 让 AI 搭建你的工作应用

打开「我的空间」旁的扩展入口，点「用 AI 设计」。描述你要记录什么、怎么分组、在哪些视图里编辑。点「预览扩展」，核对记录类型和分组，再点「安装扩展」。

![在工作库侧栏打开刚安装的自定义看板](docs/showcase/desktop-app.jpg)

应用会出现在当前库的侧栏。看板和台账使用同一批记录，在看板改状态，在台账改字段。已有记录来自示例库。

AI 对话可以生成无代码扩展。含 JavaScript 的应用需从本地导入。科研库也可运行只读扩展，例如从当前笔记提取提纲。详见[桌面扩展开发指南](docs/work-extensions.md)。

工作流可以保存流程图、负责人表格和检查清单。点「用此流程新建待办」，每次执行单独记录进度。复盘时，把项目和关联待办一起引用到对话里。

## AI 协作 · 从你的草稿开始，改到你满意

1. **引用草稿**　在编辑器中引用当前正文，让 AI 在你写好的内容上接着改。
2. **评论局部**　点选变更中的一段话或一个单元格，选择「评论选文」。输入框会带上原文和位置，你只需写下意见。
3. **再改一轮**　对比两个版本，继续评论或亲自修改。满意后替换编辑中的正文，再保存。

![单元格引用出现在对话输入框上方，写下「改成周五」继续修改](docs/showcase/desktop-comments.jpg)

正在编辑的正文、表格和流程图也能引用。AI 读到你点击引用时的版本，你可以先把建议替换到编辑器里，再动手调整。科研库的专题、想法和精读笔记支持在确认追加前评论，对比上一版和本版。PDF 原句批注保留原文。

| 想做什么 | 在对话框中试试 |
| --- | --- |
| 精读论文 | 用 `/annotate` 定位原句，或用 `/ingest` 生成带页码的笔记草稿 |
| 推敲想法 | 用 `/grillme` 让 AI 一次追问一个问题，把关键实验条件置顶到研究记忆 |
| 查找文献 | 用 Deep Research 联网调研。检索结果可能只有摘要，请回到原文核实证据 |
| 推进项目 | 用 `/brief` 整理纪要，`/plan` 拟定计划，`/retro` 回顾实际结果和漏检步骤 |

## 同一套操作，两种知识库

从「文件 → 新建知识库」选择模板和空文件夹，点左下角库名切换。资料、对话和同步配置按库分开。两种库共用搜索、编辑、图谱和 AI 侧栏，也支持[桌面扩展](docs/work-extensions.md)。

**⌘K** 搜索　·　**⌘N** 新建　·　**⌘J** AI 对话　·　**⌘O** 打开库　·　**⌘R** 刷新

### 用其他编辑器或 AI 助手打开资料

科研库的论文笔记、专题和想法保存在 `papers/`、`deep-research/`、`ideas/`。工作库的资料、项目和执行记录保存在 `knowledge/`、`projects/`、`practice/`。你可以用 Markdown 编辑器打开正文，也能授权本地 AI 助手直接整理这些文件。

外部工具直接写入会绕过应用内审阅。修改前请保存、备份，让助手先列出差异，保留文件头部、内部链接和工作库的 `.pinakes-template.json`。修改后按 ⌘R 刷新。[知识库约定](https://github.com/iWuji/Pinakes/blob/obsidian/docs/wiki-conventions.md) · [论文录入指引](https://github.com/iWuji/Pinakes/blob/obsidian/docs/ingest-prompt.md)

### 哪些内容会发给 AI？

- **按需接入。** 在设置中连接本机 Codex CLI 或 OpenAI 兼容 API。在「设置 → AI 对话」可以一键复制 Codex 配置命令，检查后粘贴到终端运行。使用 AI 功能需要可用的模型服务。未配置时仍能管理本地资料。
- **普通对话。** 发送前检查输入框附近的资料范围。模型可能收到问题、相关历史和资料节选。整篇解析会发送可提取的论文文字，联网检索会发送查询词。
- **按评论修改。** 发送当前 AI 草稿、选中的引文和评论。普通输入框里未发出的问题会保留。移除最后一条评论或收到新稿后，即可继续原来的提问。
- **完全访问。** 启用后，Codex 可以运行命令、联网并读写库外文件。按评论修改使用独立请求，不启用完全访问。

macOS 26 及以上的新用户默认使用系统翻译。也可在「设置 → 翻译 → 本机翻译」中一键部署 LibreTranslate。应用优先复用现有服务和 Python 3.11，支持卸载本机组件。

## 在不同设备上继续研究

Mac 可通过 Git、GitHub 或共享文件夹同步。在新 Mac 的欢迎页点击「从其他设备同步」，选择科研库或工作库及本机空文件夹，连接原同步位置，预览后确认。科研库和工作库请使用不同的同步位置。

- **研究记录**在 Git 和 GitHub 中默认关闭。个人换机时先更新两端，在原设备勾选「同步研究记录」并确认上传，再在新设备开启，即可合并研究足迹、最近阅读和新增日期。共享文件夹整库同步包含这些记录，请使用个人专用目录。关闭开关不会删除已合并的数据或 Git 历史，笔记中的阅读状态仍随正文同步。
- **科研库**可同步笔记和论文批注。使用 Git 时可将论文、专题和想法分到不同仓库。PDF 原文需要另行传输。
- **工作库**同步选定目录里的 Markdown 文件，附件请另行备份。聊天记录和服务密钥文件不随知识库同步。正文和批注里的私人内容会随文件传输，请核对仓库的可见性。
- **iPhone 和 iPad** 的科研阅读应用仍在开发。工作模板目前面向 Mac。

## 安装

### Mac 独立应用

1. 使用 Apple Silicon（M 系列）Mac 和 macOS 13 或更高版本。从 [Mac 预览版发布页](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.7)下载 DMG 并核对 SHA-256。无需安装 Obsidian。
2. 退出旧版，打开 DMG，把 Pinakes 拖到「应用程序」。首次使用可先试读示例库。打开自己的资料前建议备份。
3. 预览版使用临时签名，尚未通过 Apple 公证。如果系统无法验证开发者，确认来源和校验值后参考 [Apple 说明](https://support.apple.com/zh-cn/102445)。如提示文件损坏或含恶意软件，请停止安装。

### 让 AI 安装

把下面这句话交给能操作本机的助手。安装包和校验值见[安装指南](docs/ai-install.md)。只想使用 Obsidian 时，可以补充「只安装插件」。

```text
请帮我安装 Pinakes。先确认我的电脑适合哪个客户端，从 https://github.com/iWuji/Pinakes/releases 选择对应的官方安装包，按该版本发布说明校验文件。保留已有资料和系统安全设置，覆盖旧版前先问我。
```

### Obsidian 桌面插件

适用于 macOS、Windows 和 Linux 上的 Obsidian 1.7.0 或更高版本。已有研究库的用户可以继续在 Obsidian 中阅读、编辑和管理论文关系。

1. 从[插件 0.1.3 发布页](https://github.com/iWuji/Pinakes/releases/tag/0.1.3)下载同一版本的 [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.3/main.js)、[manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.3/manifest.json) 和 [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.3/styles.css)。
2. 将三个文件放进目标知识库的 `.obsidian/plugins/pinakes-explorer/`，重启 Obsidian，在「设置 → 第三方插件」启用 Pinakes。
3. 点左侧 Pinakes 图标打开首页。需要迁移或分享时，可用 `.pinakes.zip` 导入、导出选定资料。[插件演示](docs/demo.md#obsidian) · [使用指南](https://github.com/iWuji/Pinakes/blob/obsidian/docs/guide.md) · [隐私说明](docs/privacy.md)

## 如何更新

Mac 从 alpha.3 起可在「Pinakes → 检查更新…」确认下载并重启。Obsidian 插件从 0.1.2 起可在「设置 → Pinakes」检查更新。手动升级插件时，先停用插件，只替换上述三个文件，保留个人设置与对话。

## 仓库导航

[`main` 分支](https://github.com/iWuji/Pinakes/tree/main) 是 Pinakes 的统一产品入口，包含产品演示、安装指南和 [Desktop 扩展开发包](desktop/extensions)。macOS 独立应用通过 [Releases](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.7) 分发，主程序源码未开源。

Obsidian 插件开源，源码、测试、空库模板和发布流程均在 [`obsidian` 分支](https://github.com/iWuji/Pinakes/tree/obsidian)。开发和提交插件改动时请选择该分支。只想使用插件，直接[下载发行文件](https://github.com/iWuji/Pinakes/releases/tag/0.1.3)即可。

## 文档与交流

[文档目录](docs/README.md) · [开发指南](https://github.com/iWuji/Pinakes/blob/obsidian/docs/development.md) · [贡献指南](https://github.com/iWuji/Pinakes/blob/obsidian/CONTRIBUTING.md) · [反馈问题](https://github.com/iWuji/Pinakes/issues)

反馈时请注明客户端、版本、操作系统和复现步骤，并隐去私人笔记与密钥。

知识库的组织方式参考了 Andrej Karpathy 的 [LLM Wiki](docs/llm-wiki.md)（[上游原文](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)）。

---

<p align="center">Pinakes——<strong>Where thoughts grow together.</strong></p>
