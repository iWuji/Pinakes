#!/usr/bin/env python3
"""从 wiki/ 生成空库模板 installer/template/ —— 新用户一键复刻的起点。

模板来自仓库中的库结构、插件构建产物与 installer/defaults/，不带个人内容:
  * 骨架笔记:模板专用空库版(根笔记 / papers 入口 / _unfiled / deep-research / ideas),
    不复制 wiki/ 里的真笔记 —— 那里面全是真实域的链接,新库里全是断链
  * .obsidian/:app 配置 + 已启用的全部插件(含 Pinakes)+ snippets + graph.json
  * _schema/:kinds.yml + fields.yml + .compiled.json(实体模型真源)
  * _templates/ + _dashboards/:Templater 模板与 Dataview 看板

用法(wiki 变了重新生成;幂等,清空 installer/template/ 后重建):
  python3 tools/make_template.py [--wiki-dir wiki/]

生成后新用户的安装:
  双击 installer/install.command(macOS)/ install.bat(Windows),或 ./installer/install.sh。
"""

from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

# ------------------------------------------------------------------
# 骨架笔记的**模板专用**内容(不是 wiki/ 的真笔记 —— 真笔记链接真实域,模板里全是断链)
# 层级链接与真库同一套:根 `## 大类别` → papers `## 大类别`+`## 待归档` → (空)。
# ------------------------------------------------------------------

ROOT_NOTE = """---
title: "【索引】研究总览"
---

我的研究笔记库。**每篇论文一份 canonical 深度笔记**——它在所属方向下 `【年份】slug/`
文件夹里,文件名与文件夹同名,PDF 与它同处一处;涉及多个方向时只链接到这份笔记、不复制正文。

库按**大类别(域)**组织:域是一张索引笔记,域下平铺各个方向(方向名带域前缀)。

> [!tip] 第一次使用
> 在 Pinakes 首页选择「添加第一篇论文」，填写自己的大类别和研究方向，再选择 PDF 或先建笔记。
> 从论文库的「分类索引」可以按大类别和方向回到已收录的论文。
> 命令面板里有「欢迎与功能介绍」;Python 工具链(lint / rebuild-index,依赖只有 PyYAML)
> 在仓库根的 `tools/`,用法见 `AGENTS.md`。
>
> **推荐搭配 AI agent 使用**(Codex / Claude Code 等):给 AI 的规范已写在 `AGENTS.md`
> (工具/命令)与 `wiki/AGENTS.md`(内容/frontmatter)——读 PDF、写笔记、跑 lint 校验
> 都可以交给它。人和 AI 读写的是同一套 frontmatter,两边都方便。

## 大类别

- [【索引】papers](papers/【索引】papers.md):论文库 —— 域(大类别)→ 方向 → 论文。
- [Deep Research](deep-research/【索引】深度调研专题总览.md):跨域的多论文专题调研。
- [Ideas](ideas/【索引】Ideas.md):在研的想法与研究课题(`stage` 标进度)。
"""

PAPERS_NOTE = """---
title: "【索引】papers"
---

按 **大类别 → 研究方向 → 论文** 浏览。第一次从 Pinakes 首页添加论文时，填写自己的大类别和研究方向。保存时会创建对应索引，把论文放入该方向。

也可以先在论文库点击「新建分类」，或在命令面板执行「新建论文分类」。大类别用索引笔记表示，方向各有一个文件夹和一张论文索引。

## 大类别

## 待归档

- [[【索引】_unfiled]]
"""

UNFILED_NOTE = """---
title: "【索引】_unfiled"
---

> 已有论文暂时找不到合适的方向时，可放在这里。确定方向后，在论文库或关系图谱中归档。

## 论文

- (还没有待归档的论文)
"""

DEEP_RESEARCH_NOTE = """---
title: "【索引】深度调研专题总览"
---

每个专题一个子目录，主文档为 `【Deep Research】<topic>.md`。专题只写公开文献、通用分析和开放问题，
用相对链接引用 `papers/` 里的论文笔记。自己或团队的工作只放在 `ideas/`，从想法笔记链接上游专题。

## 当前专题

- (还没有专题)
"""

IDEAS_NOTE = """---
title: "【索引】Ideas"
---

研究想法 / 草稿区。每个想法一个子目录(含 `【索引】<名字> 方案包.md` 作入口),
方案稿前缀 `【idea】`;进度写在 frontmatter 的 `stage`(待做/在做/已成稿/已投稿/已发表/废弃)。

## 方案包

- (还没有想法)
"""

SKELETON_NOTES = {
    "【索引】研究总览.md": ROOT_NOTE,
    "papers/【索引】papers.md": PAPERS_NOTE,
    "papers/_unfiled/【索引】_unfiled.md": UNFILED_NOTE,
    "deep-research/【索引】深度调研专题总览.md": DEEP_RESEARCH_NOTE,
    "ideas/【索引】Ideas.md": IDEAS_NOTE,
}

OBSIDIAN_FILES = ("app.json", "appearance.json", "types.json", "core-plugins.json", "graph.json")
COPY_DIRS = ("_schema", "_templates", "_dashboards")
PLUGIN_ASSETS = ("main.js", "manifest.json", "styles.css")
# True means the plugin has a repository-owned release configuration.
PLUGINS = {
    "pinakes-explorer": True,
    "dataview": False,
    "templater-obsidian": True,
    "obsidian-front-matter-title-plugin": False,
    "pdf-plus": True,
    "quickadd": True,
    "omnisearch": True,
    "table-editor-obsidian": True,
    "obsidian-latex-suite": False,
}


def make_template(wiki: Path, out: Path) -> None:
    repo = Path(__file__).resolve().parent.parent
    defaults = repo / "installer" / "defaults"
    if any(out == source or out in source.parents or source in out.parents for source in (wiki, defaults)):
        raise ValueError("模板输出不能与来源目录重叠")
    obs = wiki / ".obsidian"
    plugin_sources = {plugin: repo if plugin == "pinakes-explorer" else obs / "plugins" / plugin for plugin in PLUGINS}
    required = [defaults / name for name in OBSIDIAN_FILES]
    required += [defaults / "plugins" / f"{plugin}.json" for plugin, configured in PLUGINS.items() if configured]
    required += [source / name for source in plugin_sources.values() for name in PLUGIN_ASSETS]
    missing = [str(file) for file in required if not file.is_file()]
    if missing:
        raise FileNotFoundError("模板输入缺失（请先构建插件并检查仓库文件）：" + ", ".join(missing))
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    # 1) 骨架笔记(模板专用内容,不是 wiki/ 的真笔记)
    for rel, text in SKELETON_NOTES.items():
        target = out / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")

    for directory in COPY_DIRS:
        shutil.copytree(wiki / directory, out / directory, ignore=shutil.ignore_patterns(".DS_Store"))

    t_obs = out / ".obsidian"
    t_obs.mkdir()
    for name in OBSIDIAN_FILES:
        shutil.copy2(defaults / name, t_obs / name)
    shutil.copytree(obs / "snippets", t_obs / "snippets", ignore=shutil.ignore_patterns(".DS_Store"))
    t_plugins = t_obs / "plugins"
    t_plugins.mkdir()
    for plugin, source in plugin_sources.items():
        target = t_plugins / plugin
        target.mkdir()
        for name in PLUGIN_ASSETS:
            shutil.copy2(source / name, target / name)
        if PLUGINS[plugin]:
            shutil.copy2(defaults / "plugins" / f"{plugin}.json", target / "data.json")
    (t_obs / "community-plugins.json").write_text(
        json.dumps(list(PLUGINS), ensure_ascii=False, indent=2) + "\n", encoding="utf-8",
    )

    # 6) 重建 _unfiled 的索引段落(lint 的 index-stale 要 0 error)
    import subprocess
    import sys
    script = Path(__file__).resolve().parent / "research_wiki.py"
    subprocess.run([sys.executable, str(script), "rebuild-index", str(out), "--apply"],
                   check=True, capture_output=True)

    n_notes = sum(1 for _ in out.rglob("*.md"))
    n_plugins = len([p for p in t_plugins.iterdir() if p.is_dir()])
    print(f"[make_template] 已生成 {out}(骨架笔记 {n_notes} 篇,插件 {n_plugins} 个)")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--wiki-dir", default="wiki")
    ap.add_argument("--out", default="installer/template")
    args = ap.parse_args()
    make_template(Path(args.wiki_dir).resolve(), Path(args.out).resolve())


if __name__ == "__main__":
    main()
