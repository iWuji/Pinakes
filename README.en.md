<div align="center">

**[简体中文](README.md) · English**

# Pinakes

**Organize your research in Obsidian and pick your next paper, one at a time.**

[![Obsidian Desktop](https://img.shields.io/badge/Obsidian-Desktop-705A92?style=flat-square&logo=obsidian&logoColor=white)](https://obsidian.md)
[![Release](https://img.shields.io/github/v/release/iWuji/Pinakes?style=flat-square&color=577662)](https://github.com/iWuji/Pinakes/releases)
[![Markdown](https://img.shields.io/badge/Storage-Markdown-B28763?style=flat-square)](#data-and-network)

[Install](#installation) · [Get started](#get-started) · [AI chat](#ai-chat) · [Backup and sharing](#backup-and-sharing) · [Demo](docs/demo.md#english-walkthrough)

</div>

Pinakes is a desktop plugin for Obsidian. Drop a PDF into a research direction and give it an editable Markdown note. Search when you know what you want, or browse one recommendation at a time when the backlog feels overwhelming. Return to the same paper later to pick up your reading and conversation.

You can organize, read and annotate papers locally. **AI is optional.** Pinakes supports a local Codex CLI installation or an OpenAI-compatible API.

[![Pinakes in 36 seconds, from Shuffle and paper cards to AI chat, note edits and the relationship graph](docs/pinakes-demo-v2.gif)](docs/pinakes-demo.mp4)

**[Watch the 36-second HD demo](docs/pinakes-demo.mp4)** · [English walkthrough](docs/demo.md#english-walkthrough) · [Full-size paper card](docs/pinakes-paper-card.jpg)

> The demo illustrates the workflow with public papers. This page describes the current source tree. Check [Releases](https://github.com/iWuji/Pinakes/releases) for features available in published builds.

## Installation

Use **Obsidian Desktop 1.7.0+** on macOS, Windows or Linux. The standalone plugin runs without Python or companion plugins. The interface uses Chinese labels, included below to help you find the controls.

1. Download `main.js`, `manifest.json` and `styles.css` from the same [GitHub release](https://github.com/iWuji/Pinakes/releases).
2. Create `.obsidian/plugins/pinakes-explorer/` inside your vault. Place all three files directly in that directory.
3. Restart Obsidian and enable **Pinakes** under **Settings → Community plugins**. Click the Pinakes ribbon icon or search for **打开首页** (Open Home) in the command palette.

**To update**, disable Pinakes, replace only those three files and enable it again. Keep the other files in the plugin directory to preserve settings, drafts and chat history.

To try unreleased features, [build from source](docs/development.md). For a separate vault with templates and companion plugins, see the [optional vault installer](docs/installation.md).

## Get started

### Choose a research direction

On Home, click **添加论文** (Add paper). Create a category and a direction, such as “Recommender systems → Generative retrieval”. Choose one or more PDFs, check the metadata and save. You can also look up a DOI or arXiv link, or start with a note and attach the PDF later.

Drop more PDFs onto a direction as your collection grows. Drag an existing paper to move it and use Undo if needed. To study papers from different directions together, add them to a **topic** while keeping their original locations.

### Find something to read

**刷一刷** (Shuffle) on Home shows one paper at a time and favors unread papers. Choose a direction, skim the preview and tags, then pick **换一篇** (Next) or **读这一篇** (Read). Use **上一篇** (Previous) to go back. Home and the paper card share your browsing position. Skipping a paper leaves its reading status unchanged.

### Read and take notes

| Goal | Where to start |
| --- | --- |
| Understand a paper | Read the overview on the paper card and expand the details for methods and experiments. |
| Capture a question | Type in the reading notes section or add a passage you selected. |
| Organize the library | Edit titles, authors, venues and tags in place. Click a star or reading status to change it. |
| Trace related work | Use the graph to record which papers extend, use, compete with or contradict one another. |
| Resume a project | Return to the reading queue or turn a question from your notes into a research idea. |

## AI chat

Under **Settings → Pinakes → AI 对话**, choose a configured **Codex CLI** installation or enter the base URL, API key and model for an **OpenAI-compatible API**. Check the connection, open a paper and click **问 AI** (Ask AI).

**Conversations follow the paper.** Its card, Markdown note and linked PDF share the same conversations. The sidebar follows the last content pane you used. Pin a conversation to keep it in view while you check another paper. Chats and drafts are saved locally by default and survive restarts.

Ask a question directly, type `/` to choose a skill, or type `@` to add another paper, direction or topic.

| Try this | What it does |
| --- | --- |
| `/skim` | Get a quick overview before deciding whether to read further. |
| `/deep Explain each symbol in Equation 4.` | Work through a method or experiment. |
| `/review Which claim needs another ablation?` | Examine the evidence behind a claim. |
| Choose `/compare`, then add another paper with `@` | Check whether the datasets, baselines and metrics support a direct comparison. |
| `/update Expand the experiment section and keep my reading notes intact.` | Propose changes to the current note. |

**Review the evidence before applying changes.** Open **查看本轮资料** to inspect the excerpts and page numbers. Searching the linked PDF in full requires permission for that message. For a proposed edit, choose **查看修改** to review the changes and sources. Pinakes writes to the note only when you click **应用修改** and keeps a local backup.

PDF text search uses Poppler’s `pdftotext`. You can also add selected text manually. Custom skills live in `_pinakes/skills/` as Markdown files. See [chat skills](docs/guide.md#聊天技能) and [editing notes in chat](docs/guide.md#在对话中修改笔记).

<details>
<summary>Organize papers with an external AI agent</summary>

In the source workspace or a vault with the AI collaboration guide imported, ask an agent with local file access and PDF reading capabilities to read `AGENTS.md` first. Then give it a task like this one.

```text
ingest /path/to/paper.pdf
```

`ingest` is a convention for external agents. The command **高级：复制论文收录指令** prepares instructions for an agent to check for duplicates, read the paper, update the note and relationships, and validate indexes. See the [ingestion workflow](docs/wiki-conventions.md#7-录入流程).

</details>

## Backup and sharing

Choose **⋯ → 导入与导出** on Home to create a `.pinakes.zip` file. To move a library between devices, transfer the archive and import it in the destination vault. Preview differences before importing. Conflicts keep the local version by default.

- **Backup and migration** can include PDFs, attachments and the AI collaboration guide. Check the file list first, especially if your vault contains unrelated notes.
- **Share papers** by selecting a direction or individual papers. The package includes metadata, overviews and paper details. It excludes personal reading notes and research ideas. PDFs are opt-in. Review the text and attachments before sharing.

## Data and network

- **Local files.** Papers, relationships and reading properties live in Markdown. Notes and PDFs remain accessible when you disable the plugin. Chats live in `ai-chats/` in the plugin directory and are excluded from migration bundles. Back up any plugin data you want to keep before uninstalling.
- **Metadata requests.** Pinakes can query arXiv with a detected identifier and Crossref when you request a DOI lookup. Pinakes collects no telemetry.
- **Model services.** Sending a message can share your question, relevant history, note excerpts and authorized PDF text or page images with the selected provider. Temporary chats skip local history storage. API keys are stored in local plugin settings. Keep those files private.

See [privacy and local data](docs/privacy.md) and the [migration guide](docs/guide.md#同步打包与接入论文库).

## Documentation and feedback

[User guide](docs/guide.md) · [Documentation index](docs/README.md) · [Development](docs/development.md) · [Releasing](docs/releasing.md) · [Contributing](CONTRIBUTING.md). Most guides are in Chinese.

The library draws on Andrej Karpathy’s [LLM Wiki](docs/llm-wiki.md) ([original](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). See the [wiki conventions](docs/wiki-conventions.md) for the paper structure and collaboration workflow.

We welcome feedback in [Issues](https://github.com/iWuji/Pinakes/issues). For bug reports, include your Obsidian and Pinakes versions, operating system and steps to reproduce. Remove private information and credentials from examples.
