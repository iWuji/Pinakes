<div align="center">

**[简体中文](README.md) · English**

# Pinakes

For researchers who read papers in Obsidian. Keep PDFs, paper overviews, and personal reading notes in a local research library you can maintain with AI.

**[Install the standard plugin](#installation)** · Open Pinakes Home, click the document icon **「新建论文」**, create a category and research direction, then choose a PDF to start reading.

[![Obsidian Desktop](https://img.shields.io/badge/Obsidian-Desktop-705A92?style=flat-square&logo=obsidian&logoColor=white)](https://obsidian.md)
[![Release](https://img.shields.io/github/v/release/iWuji/Pinakes?style=flat-square&color=577662)](https://github.com/iWuji/Pinakes/releases)
[![Markdown](https://img.shields.io/badge/Storage-Markdown-B28763?style=flat-square)](#data-and-network)

**[Features](#features) · [Sync & bundles](#sync-bundles-and-migration) · [Get started](#get-started) · [Install](#installation) · [User guide](docs/guide.md)**

</div>

<br>

**Pinakes is an Obsidian desktop plugin and a personal research wiki shared by you and AI.** Papers, research notes, relationships, and your own ideas live in local files. You read, annotate, and organize them in Obsidian; an AI agent checks duplicates, fills in details, and maintains indexes using the same conventions.

**The paper wiki's organization draws on Andrej Karpathy's [LLM Wiki](docs/llm-wiki.md)** ([original source](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). Pinakes builds on its approach of turning source material into an evolving collection of linked notes, adding visual navigation, direct editing, single-file bundle migration, and explicit collaboration conventions for paper research. A complete copy of the original is included in this repository.


[Watch the walkthrough](docs/demo.md#english-walkthrough)

## Make AI-organized knowledge a place for your own thinking

AI can summarize a paper quickly. What deserves to stay with it is what you notice: a passage worth revisiting, a question left unanswered, or a connection to your current research.

In Pinakes, search or resume reading directly from Home, follow the topic tree to a paper, and explore the graph to see which work it builds on or borrows from. Open the paper card or full note to check the source, rewrite an explanation, and add your own reading notes. When you ask AI to continue, those edits and ideas remain in the same knowledge base as context for its next task.

| You interpret and decide | AI organizes and connects | The knowledge stays with you |
| --- | --- | --- |
| Read the source, refine explanations, and record questions and reading notes | Follow conventions to check duplicates, write notes, add supported relationships, and maintain indexes | Local Markdown and PDFs you can edit directly, back up, and move in one bundle |

**The graph reveals connections. Notes explain them. Editing makes them part of your own thinking.**

## Features

### Research Home

The three **+** icons at the top right open a form directly. From left to right, use the document for a paper, the book for a Deep Research topic, and the light bulb for an idea. Hover over an icon to see its name.

- **Browse by direction.** Home shows every category, up to four per row. Each card shows four directions first, prioritizing recent ones. Expand a card to see the rest, or select a direction to browse its papers.
- **Edit names.** Select a category or direction in the library and click **「编辑」** beside its title. You can use short names like `Earth`. Pinakes saves the display name in the index note’s `title` field.
- **Search and resume.** Search by title, author, keyword, or direction. Home also offers a shortcut back to your last reading position.
- **Shuffle.** Preview the opening lines of a paper’s overview. Click **「换一篇」** for another suggestion or **「读这一篇」** to open the paper card. Unread papers come first.
- **Shortcuts and activity.** Drag the five shortcuts to reorder them. The activity calendar tracks additions, status changes, and edits locally over the past year.

### Paper card and three-part notes
- **Structured reading**: open any paper in the Paper Card to read **Overview** and **Reading notes**. Open the full note for paper details.
- **Inline editing**: update reading status, importance, or note sections right inside the card; all changes write straight back to Markdown.
- **Seamless switching**: jump to the source PDF, the relationship graph, or the full note with one click. Moving from the card to the full note preserves scroll position and offers a quick “Back to paper card” return. Equations, images, and Mermaid diagrams render natively in Obsidian.

### Importing, archiving, and native lists
- **Frictionless paper import**: drag and drop or pick a PDF in “Add paper” to extract local metadata and query the arXiv API when an arXiv ID is detected; or create a note outline first and attach the PDF later.
- **Native high-density views**: the paper library, reading queue, topics, and research ideas all use native lists and work out of the box without companion dashboard plugins.
- **Safe batch workflows**: multi-select archiving with per-paper status reports, attaching or replacing PDFs with automatic backup, folder deletion with backup, form preservation on failed imports, and recovery of unfinished operations from Home.

### Relationship graph and topic tree
- **Visual connections**: browse and drag papers across the research topic tree, and inspect or edit extensions, reuse, competing approaches, and conflicting conclusions on the graph.
- **Direct editing** editing properties or relationships in the graph writes directly back to the underlying Markdown files, while keeping the graph view focused and uncluttered.

## Sync, bundles, and migration

To sync across devices, open **「⋯ → 导入与导出」** on Home. Export a `.pinakes.zip` file, transfer it to the other device, then import it into the destination vault. Each export creates a separate file.

- **Export a `.pinakes.zip` bundle** with a file list, a size estimate, and options for PDFs, attachments, and the AI guide.
- **Import a ZIP bundle** after reviewing additions and conflicts. Choose between keeping local files and replacing them after backup. Interrupted imports can resume.
- **AI collaboration** builds an `ingest` prompt with the vault and research direction.

See [Sync, bundles, and connecting a library (Chinese)](docs/guide.md#同步打包与接入论文库).

## Get started

The current plugin interface and detailed project guides are primarily in Chinese. The steps below include the Chinese labels you will see in Obsidian.

1. [Install Pinakes](#installation), open an Obsidian vault, and enable the plugin.
2. Click the **Pinakes icon** in the left sidebar or run **「打开首页」** (“Open Home”) from the command palette.
3. Click **「新建论文」** (“New paper”), drop in a PDF (or start with a note outline), review the extracted metadata, and save.
4. Choose a research topic or create one under your own category. Pinakes saves the paper there, and you can browse that direction on Home or in the library sidebar.
5. Click a paper to read in the Paper Card, update its status, and write your **「阅读随记」** (“Reading notes”). Use **「管理论文库 → 导入与导出」** from Home when moving across devices, or hand off to AI below.

Opening the graph or adding a paper in an empty vault automatically creates the research overview, paper library entry, and unfiled section.

### One line for your AI agent

In this project's source workspace (or after importing a `.pinakes.zip` that includes the AI guide), have an agent with local file access and PDF-reading capabilities read `AGENTS.md`. Then give it a simple instruction:

```text
ingest /path/to/paper.pdf
```

You can also provide a paper title or an arXiv link. Under the [ingestion conventions (Chinese)](docs/wiki-conventions.md#7-录入流程), the agent should check for duplicates, read the full paper, complete the note and metadata, add supported relationships, rebuild indexes, and run validation. If you have already imported the paper through Pinakes, it should complete the existing note while preserving your edits and ideas.

You can add your research priorities:

> Focus on whether its training objective could work in my approach. Keep the evidence, limitations, and my own ideas clearly separated.

The current wiki conventions use Chinese for note prose and retain original English paper titles. If you want a different writing language, specify it to your agent.

`ingest` is a task convention for an external agent. Reading and writing are handled by the AI tool you choose; Pinakes provides the browsing and editing interface, wiki conventions, and validation tools. First-time setup and instructions for a vault outside this repository are covered in the [AI collaboration guide (Chinese)](docs/guide.md#与-ai-协作).

## Installation

Supports **Obsidian desktop on macOS, Windows, and Linux**. Pinakes is not currently listed in the community plugin directory.

### Already have an Obsidian vault? Install the plugin

1. Download **`main.js`, `manifest.json`, and `styles.css`** from the same version on the [Releases page](https://github.com/iWuji/Pinakes/releases).
2. Create `.obsidian/plugins/pinakes-explorer/` inside your vault and place all three files there.
3. Restart Obsidian and enable **Pinakes** under **Settings → Community plugins**.

Pinakes itself requires **Obsidian 1.7.0 or later**. It does not require other community plugins, Python, or AI tools. To build from source, see the [development guide (Chinese)](docs/development.md).

To update, disable the plugin, replace the three files, and enable it again. Keep `data.json` to preserve your settings and Home card order. Uninstalling the plugin leaves your paper notes and PDFs in place.

### Starting fresh? Install the complete research vault

If your Release includes **`Pinakes-Installer.zip`**, download and extract it. Run `install.command` on macOS, `install.bat` on Windows, or `install.sh` on Linux. Open the installed directory in Obsidian and follow the prompts to trust and enable the plugins.

The complete vault includes the empty library structure, dashboards, note templates, and **Pinakes plus eight companion plugins**. It requires **Obsidian 1.13.3 or later**. Install it into a new directory; see the [full installation guide (Chinese)](docs/installation.md) for details.

Use Pinakes **“Add paper”** as the main import entry. QuickAdd is an optional template shortcut, PDF++ enhances annotations and references, and Dataview powers the reading dashboards. Enable the companions you need. Equations, images, and Mermaid rendering are built into Obsidian. See [companion plugins and dependencies (Chinese)](docs/plugins.md) for the full breakdown.

## Data and network

Paper notes, relationships, and reading properties are stored in Markdown files in your vault. Plugin settings, reading history, and Home card order live in `.obsidian/plugins/pinakes-explorer/data.json`, and activity history is stored locally. At your direction, Pinakes copies PDFs, moves paper folders, edits properties and links, and exports `.pinakes.zip` archives locally.

`.pinakes.zip` export, diffing, and merging run entirely locally with no external dependencies. PDF metadata extraction starts with local content and queries the arXiv API only when an arXiv identifier is detected. External resources open in the system's default application; SSH entries copy a connection command. Pinakes has no telemetry and does not upload paper text or your vault. When you use an external AI tool, its handling of your material depends on that tool and your settings.

## Documentation and feedback

The linked guides below are currently in Chinese; the included LLM Wiki source is in English.

| What you want to do | Start here |
| --- | --- |
| Home, paper cards, graph, sync & bundles, AI collaboration | [User guide](docs/guide.md) |
| Install the complete vault and choose companion plugins | [Installation](docs/installation.md) · [Companion plugins](docs/plugins.md) |
| Have AI follow consistent reading and writing conventions | [Wiki conventions](docs/wiki-conventions.md) · [Tool reference](docs/tools.md) |
| Build, develop, or release | [Development](docs/development.md) · [Releasing](docs/releasing.md) |
| Browse all guides and the original reference | [Documentation index](docs/README.md) |

Questions and suggestions are welcome through [Issues](https://github.com/iWuji/Pinakes/issues). For a bug report, include your Obsidian and Pinakes versions, operating system, and steps to reproduce. Remove personal information from any examples.

This repository publishes the plugin, tools, templates, and conventions. Personal paper PDFs, research notes, reviews, and idea documents are excluded from version control.

---

<p align="center"><sub>Pinakes · Let every shared reading become the beginning of your next idea.</sub></p>
