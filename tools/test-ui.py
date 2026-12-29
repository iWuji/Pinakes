"""Capture layout snapshots from the plugin's rendered views using a synthetic vault."""
import argparse
import json
import re
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
HOST_CSS = """
:root { color-scheme: light; --background-primary: #fff; --background-secondary: #f5f5f5;
  --background-modifier-border: #dcdcdc; --background-modifier-hover: #eee;
  --text-normal: #222; --text-muted: #626262; --text-faint: #747474;
  --interactive-accent: #7656b5; --font-ui-small: 13px; --font-ui-smaller: 12px;
  --font-semibold: 600; --text-success: #39684b; }
.theme-dark { color-scheme: dark; --background-primary: #202020; --background-secondary: #272727;
  --background-modifier-border: #414141; --background-modifier-hover: #363636;
  --text-normal: #ddd; --text-muted: #aaa; --text-faint: #999; --text-success: #91bea2; }
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; font: 14px system-ui, sans-serif; color: var(--text-normal); background: var(--background-primary); }
body > .pnx { height: 100vh; }
button, input, textarea, select { font: inherit; color: inherit; }
button { min-height: 28px; height: auto; }
input, textarea, select { border: 1px solid var(--background-modifier-border); }
[hidden] { display: none !important; }
.modal { margin: 3vh auto; }
"""


def run(output, channel):
    output.mkdir(parents=True, exist_ok=True)
    views = json.loads(subprocess.check_output(["node", "tools/ui-fixture.cjs"], cwd=ROOT))
    css = HOST_CSS + (ROOT / "styles.css").read_text()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=channel)
        page = browser.new_page(reduced_motion="reduce")

        def show(view, theme):
            page.set_content(f'<body class="theme-{theme}">{views[view]}</body>')
            page.add_style_tag(content=css)
            page.evaluate("window.scrollTo(0, 0)")

        for theme in ("light", "dark"):
            for width, columns in ((480, 1), (760, 2), (1100, 3)):
                page.set_viewport_size({"width": width, "height": 1100})
                show("home", theme)
                grid = page.locator(".pnx-home-direction-grid")
                assert grid.locator(".pnx-home-domain").count() >= 4
                tracks = grid.evaluate("el => getComputedStyle(el).gridTemplateColumns")
                assert len(tracks.split()) == columns, (theme, width, tracks)
                discovery = page.locator(".pnx-home-featured")
                assert discovery.bounding_box()["y"] < grid.bounding_box()["y"]
                assert discovery.locator(".pnx-discovery-scope summary").is_visible()
                assert not discovery.get_by_role("searchbox", name="搜索研究方向").is_visible()
                assert discovery.get_by_role("button", name="上一篇").is_disabled()
                assert discovery.get_by_role("button", name="换一篇").is_enabled()
                assert not page.locator(".pnx-activity details").evaluate("el => el.open")
                assert page.locator(".pnx-home-continue-label").inner_text() == "上次阅读"
                assert page.locator(".pnx-home-all-papers").is_visible()
                page.screenshot(path=output / f"home-{theme}-{width}.png")

                show("homePalette", theme)
                palette = page.locator(".pnx-discovery-scope")
                primary = palette.locator(".pnx-direction-primary")
                secondary = palette.locator(".pnx-direction-secondary")
                assert primary.is_visible() and not secondary.is_visible()
                primary_box = primary.bounding_box()
                show("homeBranch", theme)
                assert secondary.is_visible() and secondary.bounding_box()["x"] < primary.bounding_box()["x"]
                assert abs(primary_box["x"] - primary.bounding_box()["x"]) <= 2
                assert secondary.get_by_role("button").count() > 0
                assert "整个「" not in secondary.inner_text()

                show("library", theme)
                rows = page.locator(".pnx-library-row")
                assert rows.count() >= 2
                assert rows.first.evaluate("el => getComputedStyle(el).paddingInlineStart") == "13px"
                assert rows.nth(1).evaluate("el => getComputedStyle(el).borderBlockStartWidth") == "1px"
                assert not rows.first.locator("input").is_visible()
                page.screenshot(path=output / f"library-{theme}-{width}.png")

            page.set_viewport_size({"width": 480, "height": 900})
            show("management", theme)
            assert page.locator(".pnx-library-nav").is_visible()
            assert page.get_by_role("button", name="新建研究方向").is_visible()
            page.screenshot(path=output / f"classification-{theme}.png")

            show("selection", theme)
            row = page.locator(".pnx-library-row").first
            assert row.locator("input").is_visible()
            assert row.evaluate("el => getComputedStyle(el).paddingInlineStart") == "36px"

            show("search", theme)
            assert page.locator(".pnx-search-option b").first.inner_text().startswith("Learning")
            field = page.locator(".pnx-home-search input")
            assert page.locator(".pnx-home-search-clear").is_visible()
            field.focus()
            assert field.evaluate("el => getComputedStyle(el).boxShadow") == "none"
            assert field.evaluate("el => getComputedStyle(el).borderColor") in ("rgb(69, 107, 85)", "rgb(145, 190, 162)")
            page.screenshot(path=output / f"search-{theme}.png")

            show("card", theme)
            assert page.locator(".pnx-browse-venue").inner_text() == "SIGIR 2026"
            assert page.locator(".pnx-paper-section-count").inner_text() == "1 个章节"
            assert page.locator(".pnx-browse-notes").evaluate("el => getComputedStyle(el).backgroundColor") == "rgba(0, 0, 0, 0)"
            page.screenshot(path=output / f"paper-{theme}.png")
            show("cardPalette", theme)
            first = page.locator(".pnx-paper-direction-picker .pnx-direction-primary")
            second = page.locator(".pnx-paper-direction-picker .pnx-direction-secondary")
            assert first.is_visible() and second.is_visible()
            assert first.bounding_box()["x"] < second.bounding_box()["x"]
            assert second.bounding_box()["x"] + second.bounding_box()["width"] <= 480
            page.screenshot(path=output / f"direction-palette-{theme}.png")

            for width in (360, 520, 1100):
                page.set_viewport_size({"width": width, "height": 760})
                show("research", theme)
                directory = page.locator(".pnx-library-nav")
                pane = page.locator(".pnx-library-pane")
                pane_width = pane.bounding_box()["width"]
                assert not directory.is_visible()
                assert not page.get_by_role("button", name="全部想法", exact=True).is_visible()
                assert page.get_by_role("button", name="研究目录").get_attribute("aria-expanded") == "false"
                assert not page.locator(".pnx-library-nav-toggle").is_visible()
                show("researchNav", theme)
                assert directory.is_visible()
                assert directory.evaluate("el => getComputedStyle(el).position") == "absolute"
                assert pane.bounding_box()["width"] == pane_width
                assert page.get_by_role("button", name="研究目录").get_attribute("aria-expanded") == "true"
                assert directory.get_by_role("button", name="全部想法", exact=False).is_visible()
                assert not page.locator(".pnx-library-nav-toggle").is_visible()
                show("researchOverview", theme)
                assert page.get_by_role("heading", name="全部想法", exact=True).is_visible()
                assert not directory.is_visible()
                grid = page.locator(".pnx-rw-grid").first
                cards = grid.locator(".pnx-rw-card")
                assert cards.count() >= 2
                assert grid.evaluate("el => getComputedStyle(el).gridTemplateColumns.split(' ').length") == (2 if width == 1100 else 1)
                assert cards.first.get_by_text("最新进展", exact=True).is_visible()
                assert page.locator(".pnx-library-list").evaluate("el => el.scrollWidth <= el.clientWidth")
                if width != 520:
                    page.screenshot(path=output / f"research-overview-{theme}-{width}.png")

                show("researchDetail", theme)
                assert page.get_by_role("heading", name="长序列记忆压缩").is_visible()
                assert page.get_by_role("heading", name="下一步", exact=True, level=3).is_visible()
                assert page.locator(".pnx-rw-disclosure-note").evaluate("el => el.open")
                assert not page.get_by_role("button", name="概览", exact=True).is_visible()
                assert not page.get_by_role("button", name="完整笔记", exact=True).is_visible()
                assert not page.get_by_role("button", name="记录想法", exact=True).is_visible()
                assert page.get_by_role("button", name="今天有什么进展？").is_visible()
                assert not page.locator(".pnx-rw-document-tree").is_visible()
                page.locator(".pnx-rw-disclosure-children > summary").click()
                tree = page.locator(".pnx-rw-document-tree")
                assert tree.get_by_role("button", name="压缩实验", exact=False).count() >= 1
                assert tree.locator(".pnx-rw-children").get_by_role("button", name="长序列消融").is_visible()
                assert page.get_by_role("button", name="补充不同序列长度的计算开销对比。").is_visible()
                if width != 520:
                    page.screenshot(path=output / f"research-detail-{theme}-{width}.png")

                show("topic", theme)
                assert not page.get_by_role("button", name="全部专题", exact=False).is_visible()
                assert page.get_by_text("如何在有限预算下保留长期兴趣？").is_visible()
                assert page.get_by_text("不同方法在保留历史行为和计算开销之间有不同取舍。").is_visible()

                show("topicDetail", theme)
                body = page.locator(".pnx-rw-body")
                assert body.get_by_role("heading", name="核心问题").is_visible()
                assert body.get_by_role("link", name="阅读长序列推荐的示例论文").is_visible()
                assert page.get_by_text("关联论文", exact=False).count() == 0
                assert page.locator(".pnx-library-list").evaluate("el => el.scrollWidth <= el.clientWidth")
                if width != 520:
                    page.screenshot(path=output / f"topic-detail-{theme}-{width}.png")
                page.evaluate("""fn => {
                    const list = document.querySelector(".pnx-library-list");
                    const body = list.querySelector(".pnx-rw-body");
                    for (let i = 1; i <= 24; i++) {
                        const section = document.createElement("h2");
                        section.textContent = "章节 " + i;
                        section.style.height = "520px";
                        body.append(section);
                    }
                    const bind = eval("(" + fn + ")");
                    bind(list, list.querySelector("article"), list.querySelector(".pnx-rw-crumbs"), { register() {} });
                    list.scrollTop = 7200;
                }""", views["chapterNavigation"])
                crumbs = page.locator(".pnx-rw-crumbs")
                assert abs(crumbs.bounding_box()["y"] - page.locator(".pnx-library-list").bounding_box()["y"]) <= 1
                page.locator(".pnx-rw-chapters summary").click()
                page.keyboard.press("ArrowDown")
                assert page.locator(".pnx-rw-chapters button:focus").count() == 1
                page.keyboard.press("Escape")
                assert page.locator(".pnx-rw-chapters summary:focus").count() == 1
                assert not page.locator(".pnx-rw-chapters nav").is_visible()
                page.locator(".pnx-rw-chapters summary").click()
                page.get_by_role("button", name="章节 20", exact=True).click()
                assert page.locator(".pnx-rw-chapters summary").inner_text() == "章节 20"

                show("graph", theme)
                top = page.locator(".pnx-graph .pnx-top")
                assert top.evaluate("el => el.scrollWidth <= el.clientWidth")
                assert top.get_by_role("button", name="知识结构").get_attribute("aria-pressed") == "true"
                preview = page.locator(".pnx-card")
                assert preview.locator(".pnx-card-acts button").all_inner_texts() == ["聚焦", "打开卡片"]
                assert preview.locator(".pnx-graph-card-intro").is_visible()
                assert preview.locator(".pnx-card-body button, .pnx-card-body details").count() == 0
                assert preview.locator(".pnx-card-resize").count() == 8
                ask = page.get_by_role("button", name="问 AI", exact=True).bounding_box()
                stage = page.locator(".pnx-stage").bounding_box()
                assert 0 < ask["x"] - stage["x"] < 22
                assert 0 < stage["y"] + stage["height"] - ask["y"] - ask["height"] < 22
                head = preview.locator(".pnx-card-head").bounding_box()
                card = preview.bounding_box()
                assert abs(head["x"] + head["width"] / 2 - card["x"] - card["width"] / 2) < 2
                assert page.get_by_role("button", name="收起研究目录").inner_text() == "−"
                assert page.get_by_role("button", name="收起论文卡片").inner_text() == "−"
                assert not page.locator(".pnx-directory-panel").is_visible()
                page.screenshot(path=output / f"graph-{theme}-{width}.png")
                show("graphDirectory", theme)
                fan = page.locator(".pnx-directory-panel")
                columns = fan.locator(".pnx-directory-column")
                assert columns.count() == 2
                assert columns.first.bounding_box()["x"] < columns.last.bounding_box()["x"]
                box = fan.bounding_box()
                assert box["x"] >= 0 and box["x"] + box["width"] <= width
                page.screenshot(path=output / f"graph-directory-{theme}-{width}.png")
                show("graphFolded", theme)
                assert page.get_by_role("button", name="展开研究目录").inner_text() == "+"
                assert page.get_by_role("button", name="展开论文卡片").inner_text() == "+"
                assert not page.locator(".pnx-directory-current").is_visible()
                assert not page.get_by_role("button", name="打开卡片", exact=True).is_visible()
                show("graphPalette", theme)
                palette = page.locator(".pnx-graph-location .pnx-direction-options")
                assert palette.is_visible() and palette.locator(".pnx-direction-secondary").is_visible()
                box = palette.bounding_box()
                assert box["x"] >= 0 and box["x"] + box["width"] <= width

            page.set_viewport_size({"width": 360, "height": 760})
            show("composer", theme)
            assert page.get_by_role("button", name="开启完全访问", exact=True).get_attribute("aria-pressed") == "false"
            assert not page.locator(".pnx-chat-slash-menu > input").is_visible()
            assert page.get_by_role("listbox", name="聊天操作").get_by_role("option").count() == 4
            assert page.get_by_role("option", name=re.compile("新对话.*new")).is_visible()
            assert page.get_by_role("option", name=re.compile("清空当前对话.*clear")).is_visible()
            assert page.get_by_role("button", name="聊天技能").count() == 0
            assert page.locator(".pnx-chat-composer").evaluate("el => el.scrollWidth <= el.clientWidth")
            page.screenshot(path=output / f"chat-composer-{theme}-360.png")
            page.evaluate("""fn => {
                const body = document.createElement("div");
                body.className = "pnx-chat-message-body markdown-rendered";
                document.querySelector(".pnx-chat").prepend(body);
                body.innerHTML = "<p>要排除哪种因素？</p><ul><li>候选数量</li><li>计算资源</li></ul>";
                window.resetInterview = eval("(" + fn + ")")(body, answer => { window.choice = answer; });
            }""", views["interviewChoices"])
            choices = page.locator(".pnx-chat-interview button")
            assert choices.count() == 2
            choices.last.focus()
            page.keyboard.press("Enter")
            assert page.evaluate("window.choice") == "计算资源"
            page.evaluate("window.resetInterview()")
            assert choices.count() == 0
            page.locator(".pnx-chat-message-body").first.evaluate("el => el.remove()")
            page.set_viewport_size({"width": 1024, "height": 800})
            page.evaluate("""fn => {
                const root = document.querySelector(".pnx-chat");
                root.classList.add("view-content");
                const host = document.createElement("div");
                host.className = "workspace-leaf-content";
                host.dataset.type = "pinakes-ai-chat";
                host.style.cssText = "position:fixed;right:0;bottom:0;width:360px;height:100vh";
                root.style.height = "100%";
                document.body.append(host);
                host.append(root);
                const bar = document.createElement("div");
                bar.className = "status-bar";
                bar.style.cssText = "position:fixed;bottom:0;right:0;width:400px;height:27px;z-index:100";
                document.body.append(bar);
                const chat = { contentEl: root };
                eval("({" + fn + "})").watchStatusBar.call(chat);
            }""", views["watchStatusBar"])
            send = page.locator(".pnx-chat-send")
            for height in (27, 42, 0):
                page.locator(".status-bar").evaluate("(el, height) => el.style.height = height + 'px'", height)
                page.wait_for_function("height => document.querySelector('.pnx-chat').style.getPropertyValue('--pnx-status-inset') === height + 'px'", arg=height)
                assert send.evaluate("""el => {
                    const box = el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(box.left + box.width / 2, box.bottom - 1));
                }""")
            page.set_viewport_size({"width": 360, "height": 760})
            show("clearChat", theme)
            assert page.get_by_role("button", name="取消").is_visible()
            assert page.get_by_role("button", name="清空对话").evaluate("el => el.classList.contains('mod-warning')")
            show("skills", theme)
            assert page.get_by_role("searchbox", name="搜索技能").is_visible()
            assert page.get_by_text("快速了解", exact=True).is_visible()
            assert page.locator(".pnx-skills-use").count() == 0
            assert page.locator(".pnx-skills-list").evaluate("el => el.scrollWidth <= el.clientWidth")
            page.screenshot(path=output / f"skills-{theme}-360.png")

        browser.close()
    print(f"Layout assertions passed. Screenshots saved to {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="screenshot directory")
    parser.add_argument("--channel", help="use an installed Chromium channel such as chrome")
    args = parser.parse_args()
    run(args.output.resolve(), args.channel)
