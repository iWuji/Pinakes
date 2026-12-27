<div align="center">

<img src="docs/showcase/mark.svg" width="72" alt="">

# Pinakes

**From reading papers to doing research. Where thoughts grow together.**

[Install with AI](#install-with-ai) · [Download for Mac](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.3/Pinakes-0.1.0-alpha.3-macOS-arm64.dmg) · [Install the Obsidian plugin](#installation) · [iPhone & iPad](#continue-on-another-device) · [简体中文](README.md)

[![A question about a paper leads to a conversation with AI and a research outline. Download the full film.](docs/showcase/preview.gif)](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4)

**[▶ Full demo · 80s](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-Research.mp4)** · [Short film · 30s](https://github.com/iWuji/Pinakes/raw/refs/heads/main/docs/showcase/Pinakes-30s.mp4) · [English scene guide](docs/demo.md#film-guide)

</div>

Pinakes is a local-first research workspace. A question in the margin of a PDF can follow you into the next paper, a conversation with AI, and the outline of your own study. Papers, research topics, and ideas have editable Markdown notes. **Reading, annotating, and organizing a library work without AI or sync.**

| Platform | What you can do | Availability |
| --- | --- | --- |
| **Mac app** | Try four sample papers and read PDFs beside your notes | [Apple Silicon preview](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.3) · macOS 13+, ad-hoc signed, not notarized |
| **Obsidian desktop plugin** | Work in your existing vault with familiar links and editing tools | [0.1.2](https://github.com/iWuji/Pinakes/releases/tag/0.1.2) · macOS, Windows, Linux |
| **iPhone & iPad** | Capture questions on the go and annotate papers on a tablet | In development · no public build yet |

## Install with AI

Copy this into an assistant that can operate your computer, such as Codex. On supported Macs it chooses the standalone preview. For the plugin, add “Obsidian plugin only.”

```text
Verify and install Pinakes for my computer using https://raw.githubusercontent.com/iWuji/Pinakes/main/docs/ai-install.md
```

## How does a margin note become a research question?

> Given the same number of trainable parameters, would a language model write better summaries if we put them all at the input or spread them across layers?

Open the sample library on Mac to follow the two papers in the film.

### 01　Leave the question where it came up

Pick a paper from Shuffle or drag a PDF into a research direction. In **Prefix-Tuning**, highlight the passage about layer-wise prefixes and ask, “What if we changed only the input?” Select the annotation later to return to that page.

![The Mac reader showing the original Prefix-Tuning diagram and a highlight alongside Chinese Markdown notes](docs/showcase/reader.png)

Translate a selection or read a whole page alongside its translation. The Mac app caches translations locally and offers online, on-device, and AI translation. Apple’s on-device translation requires macOS 26.

### 02　Find out what the comparison leaves out

Follow the graph to **Prompt Tuning**, which puts learned vectors at the input. Collect both papers in one topic without moving them out of their original research directions.

Can we compare their scores? The film pairs a BART summarization result with a T5 language understanding result. Both the model and the task changed. Those scores alone cannot tell us where to put the parameters.

### 03　Ask AI to challenge the comparison

Type `/` in Mac chat to pick a research skill, or ask in your own words. Try these prompts in sequence.

| Goal | Prompt |
| --- | --- |
| Check the source | “Where does each paper define its trainable parameters? Show me the supporting passages.” |
| Test an assumption | “Ask one question at a time to help me identify uncontrolled variables. Hold off on proposing a solution.” |
| Look for missing evidence | “Find comparisons using the same model and dataset. Separate abstract-only leads from results checked against the paper.” |

Try `/annotate Which parameters are updated during training?` to get proposed margin notes. Jump to the source and save only the annotations you want. For a structured draft, `/ingest` sends extractable paper text to the selected model in batches. Check what you can share before sending.

**Deep Research** searches the literature and drafts a report with linked sources. Check the claims against the papers, then drag promising references into your library. Some sources only have abstracts available.

### 04　Keep the reasoning behind a decision

In **Ideas**, keep the original question and branch into different explanations. Save the reason you ruled out a direct score comparison in the idea’s research memory. Next time you can pick up with “What else should we hold constant?”

Keep the experiment plan, observations, and writing outline with that idea. When you start drafting, separate published findings from your interpretation and open questions. The film shows a proposed experiment, not a completed study.

## Continue on another device

<p align="center">
  <img src="docs/showcase/ipad.png" width="49%" alt="iPad development build with the library sidebar and research directions">
  &nbsp;&nbsp;
  <img src="docs/showcase/iphone.png" width="33%" alt="Full-screen paper graph on iPhone">
</p>

Organize and write on **Mac**, switch topics from the sidebar while reading on **iPad**, or check the graph and capture a question on **iPhone**. The screenshots show mobile development builds.

- **Choose what to sync.** Mac supports shared folders, Git, and private GitHub repositories. With Git, paper notes, Deep Research, and Ideas can each have a separate repository. Preview changes before applying them.
- **Manage PDFs separately.** Git sync carries notes and paper annotations. PDFs, translation caches, chat logs, and credential files stay local. Supply the PDFs separately on another device. Private text inside synced notes travels with them.
- **Choose your AI connection.** Mac and Obsidian support local Codex CLI or an OpenAI-compatible API. Mobile builds use an API and cannot reuse a Mac Codex login. Online searches send query terms. Model providers may receive prompts, history, and selected material. Codex full access on Mac can run commands and modify files outside the library.

## Updates

- **Mac** · From 0.1.0-alpha.3, choose **Pinakes → 检查更新…** (Check for Updates). Confirm to download, verify and restart. Keep the app in Applications. Preview builds are not notarized, so macOS may ask for confirmation again.
- **Obsidian** · From 0.1.2, open **Settings → Pinakes → 检查更新**, choose the new version, then restart Obsidian. The GitHub edition backs up and replaces only the three plugin files.

Older versions need one manual update using the instructions below. Optional daily checks query public GitHub releases without sending library contents. They are off by default and never install automatically.

## Installation

### Standalone Mac app

1. [Download the DMG](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.3/Pinakes-0.1.0-alpha.3-macOS-arm64.dmg), open it, and drag Pinakes into Applications.
2. Launch Pinakes from Applications. Try the sample library or open your own. Back up important work before using a preview build.
3. If macOS cannot verify the developer, check the [source and SHA-256](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.3). Only if you trust the app, choose **Open Anyway** in System Settings → Privacy & Security. [Apple’s instructions](https://support.apple.com/en-us/102445)

### Obsidian desktop plugin

1. Use Obsidian desktop 1.7.0 or later. Download [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.2/main.js), [manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.2/manifest.json), and [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.2/styles.css) from the [same plugin release](https://github.com/iWuji/Pinakes/releases/tag/0.1.2).
2. Put the three files in `.obsidian/plugins/pinakes-explorer/` inside your vault. Restart Obsidian and enable Pinakes under Settings → Community plugins.
3. Open Pinakes from the ribbon. To update manually, disable the plugin and replace just those three files to keep your settings and conversations.

The plugin uses `.pinakes.zip` for backups, migration, and selective sharing. Features vary by client. See the [36-second plugin walkthrough](docs/demo.md#english-walkthrough) and [user guide](docs/guide.md).

## Documentation and feedback

[Mac guide and build instructions](https://github.com/iWuji/Pinakes/blob/macos-0.1.0-alpha.3/desktop/README.md) · [Plugin privacy](docs/privacy.md) · [Library conventions](docs/wiki-conventions.md) · [Documentation](docs/README.md) · [Contributing](CONTRIBUTING.md) · [Issues](https://github.com/iWuji/Pinakes/issues)

Most guides are in Chinese. The library structure draws on Andrej Karpathy’s [LLM Wiki](docs/llm-wiki.md) ([original](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f)). When reporting a problem, include your client, version, operating system, and steps to reproduce. Remove private notes and credentials.
