<div align="center">

<img src="docs/showcase/mark.svg" width="72" alt="">

# Pinakes

**Your knowledge, experience, and intelligence.**

[Install with AI](#install-with-ai) · [Download for Mac](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.8) · [Install the Obsidian plugin](#obsidian-desktop-plugin) · [iPhone & iPad](#continue-on-another-device) · [简体中文](README.md)

[![Watch Pinakes in action, Research, Work and the AI sidebar](docs/showcase/desktop-preview.gif)](docs/showcase/Pinakes-Desktop.mp4?raw=true)

**[▶ Full film · 2 min](docs/showcase/Pinakes-Desktop.mp4?raw=true)** · [30-second cut](docs/showcase/Pinakes-Desktop-30s.mp4?raw=true) · [Scene guide](docs/demo.md#desktop-film)

</div>

Pinakes is a local-first desktop app with **Research and Work** libraries. You and AI can edit the same Markdown files. Reading, search and editing work offline.

- **Pinakes Research** — Read PDFs beside notes, cite papers from the graph and track ideas through experiments.
- **Pinakes Work** — Organize projects and reuse workflows with diagrams, tables and checklists.
- **AI collaboration** — Drag sources into the sidebar, comment on a passage or cell and review the changes before applying them.
- **Customization** — Use [desktop extensions](docs/work-extensions.md) to build a work board or extract an outline from a research note.

> Mac alpha.8 includes Research, Work, custom apps and revisions based on comments. The film uses sample libraries and scripted AI replies. The mobile apps are in development.

| Platform | What you can do | Availability |
| --- | --- | --- |
| **Mac app** | Read papers, build custom work apps and review AI edits | [Apple Silicon preview](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.8) · macOS 13+, ad-hoc signed, not notarized |
| **Obsidian desktop plugin** | Work in your existing vault with familiar links and editing tools | [0.1.3](https://github.com/iWuji/Pinakes/releases/tag/0.1.3) · macOS, Windows, Linux |
| **iPhone & iPad** | Capture questions on the go and annotate papers on a tablet | In development · no public build yet |

[Obsidian plugin source](https://github.com/iWuji/Pinakes/tree/obsidian) · [Desktop extension examples](desktop/extensions)

## Install with AI

Copy this into an assistant that can operate your computer, such as Codex. On supported Macs it chooses the standalone preview. For the plugin, add “Obsidian plugin only.”

```text
Choose the Pinakes client for my computer from https://github.com/iWuji/Pinakes/releases and verify the official files against that release before installing. Preserve my data and security settings. Ask before replacing an existing installation.
```

## Pinakes Research · From reading to research

Read the PDF beside your notes. Select a passage to ask a question, translate it or write a comment. Use `/annotate` to ask AI for margin notes grounded in the source. Review each suggestion before adding it. Edit annotations without changing the PDF.

![PDF and Markdown notes side by side](docs/showcase/desktop-reading.jpg)

Explore links between papers, topics and your own ideas. Select a paper to edit its relationships or drag several papers into the AI sidebar. Follow numbered citations back to the source.

Ask AI to draft a topic note, comment on the draft and select a revised sentence for another pass. Review the changes before appending them. Add your own interpretation directly in the note and keep key decisions in research memory for your next conversation.

## Pinakes Work · Build a custom app with AI

Open extensions next to **我的空间** and choose **用 AI 设计**. Describe the records, fields and views you need. Choose **预览扩展**, check the configuration, then choose **安装扩展**.

![A custom board installed in the Work sidebar](docs/showcase/desktop-app.jpg)

Open the app in the sidebar. Update a card’s status on the board and edit the same record in the table. The film uses existing records from the sample library. AI chat generates no-code extensions. Apps with JavaScript require a local import. See the [extension guide](docs/work-extensions.md).

You can also save reusable workflows with diagrams, tables and checklists. Each task tracks its own progress. Reference a project and its tasks together when asking AI for a review.

## Working with AI · Start with your own draft

1. Reference the text you are editing and ask AI to continue from there.
2. Click a passage or a cell in the proposed changes and choose **评论选文**. The input includes your selection and its location.
3. Compare revisions and comment again or edit the result yourself. Replace the draft in the editor when you are ready, then save it.

![A comment on the shipping date appears above the AI input](docs/showcase/desktop-comments.jpg)

Comment revisions send the current AI draft, selected quotes and feedback to the selected model. They run without full access. An external agent with file permissions can also edit Markdown directly, bypassing the in-app review. Save your edits and back up the library first.

## Continue on another device

<p align="center">
  <img src="docs/showcase/ipad.png" width="49%" alt="iPad development build with the library sidebar and research directions">
  &nbsp;&nbsp;
  <img src="docs/showcase/iphone.png" width="33%" alt="Full-screen paper graph on iPhone">
</p>

Organize and write on **Mac**, switch topics from the sidebar while reading on **iPad**, or check the graph and capture a question on **iPhone**. The screenshots show mobile development builds.

- **Choose what to sync.** Mac supports shared folders, Git, and private GitHub repositories. With Git, paper notes, Deep Research, and Ideas can each have a separate repository. Preview changes before applying them.
- **Resume on a new Mac.** Choose the sync option on the welcome screen and select an empty local folder. Git research activity sync is off by default. Update both Macs, enable it on the original Mac and sync first, then enable it on the new Mac to merge daily activity, recent reading and paper intake dates. Shared folder sync includes these records. Turning the option off preserves previously merged activity and Git history. Reading status inside notes still travels with them.
- **Manage PDFs separately.** Git sync carries notes and paper annotations. PDFs, translation caches, chat logs, and credential files stay local. Supply the PDFs separately on another device. Private text inside synced notes travels with them.
- **Choose your AI connection.** Mac and Obsidian support local Codex CLI or an OpenAI-compatible API. Mobile builds use an API and cannot reuse a Mac Codex login. Online searches send query terms. Model providers may receive prompts, history, and selected material. Codex full access on Mac can run commands and modify files outside the library.

In AI settings, copy the Codex setup command and review it before running it in Terminal. Fresh installations on macOS 26 or later default to Apple translation. You can also install or remove LibreTranslate in translation settings. Pinakes reuses an existing service or Python 3.11 when available.

## Updates

- **Mac** · From 0.1.0-alpha.3, choose **Pinakes → 检查更新…** (Check for Updates). Confirm to download, verify and restart. Keep the app in Applications. Preview builds are not notarized, so macOS may ask for confirmation again.
- **Obsidian** · From 0.1.2, open **Settings → Pinakes → 检查更新**, choose the new version, then restart Obsidian. The GitHub edition backs up and replaces only the three plugin files.

Older versions need one manual update using the instructions below. Only a manual check queries GitHub for public releases. It never sends library contents or installs updates automatically.

## Installation

### Standalone Mac app

1. [Download the DMG](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.8), open it, and drag Pinakes into Applications.
2. Launch Pinakes from Applications. Try the sample library or open your own. Back up important work before using a preview build.
3. If macOS cannot verify the developer, check the [source and SHA-256](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.8). Only if you trust the app, choose **Open Anyway** in System Settings → Privacy & Security. [Apple’s instructions](https://support.apple.com/en-us/102445)

### Obsidian desktop plugin

1. Use Obsidian desktop 1.7.0 or later. Download [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.3/main.js), [manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.3/manifest.json), and [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.3/styles.css) from the [same plugin release](https://github.com/iWuji/Pinakes/releases/tag/0.1.3).
2. Put the three files in `.obsidian/plugins/pinakes-explorer/` inside your vault. Restart Obsidian and enable Pinakes under Settings → Community plugins.
3. Open Pinakes from the ribbon. To update manually, disable the plugin and replace just those three files to keep your settings and conversations.

The plugin uses `.pinakes.zip` for backups, migration, and selective sharing. Features vary by client. See the [plugin walkthrough](docs/demo.md#english-walkthrough) and [user guide](https://github.com/iWuji/Pinakes/blob/obsidian/docs/guide.md).

## Repository guide

The [`main` branch](https://github.com/iWuji/Pinakes/tree/main) is the Pinakes product home, with demos, installation guides and the [Desktop extension SDK](desktop/extensions). The standalone macOS app is distributed via [Releases](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.8). Its core source is private.

The [`obsidian` branch](https://github.com/iWuji/Pinakes/tree/obsidian) hosts the open-source plugin, tests, starter vault and release workflows. Target that branch for plugin contributions. To install the plugin, [download the release files](https://github.com/iWuji/Pinakes/releases/tag/0.1.3).

## Documentation and feedback

[Mac installation guide](docs/ai-install.md) · [Plugin privacy](docs/privacy.md) · [Library conventions](https://github.com/iWuji/Pinakes/blob/obsidian/docs/wiki-conventions.md) · [Documentation](docs/README.md) · [Contributing](https://github.com/iWuji/Pinakes/blob/obsidian/CONTRIBUTING.md) · [Issues](https://github.com/iWuji/Pinakes/issues)

Most guides are in Chinese. The library structure draws on Andrej Karpathy’s [LLM Wiki](docs/llm-wiki.md) ([original](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). When reporting a problem, include your client, version, operating system, and steps to reproduce. Remove private notes and credentials.

---

<p align="center">Pinakes——<strong>Where thoughts grow together.</strong></p>
