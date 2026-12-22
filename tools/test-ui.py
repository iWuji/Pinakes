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
            assert not page.locator(".pnx-chat-slash-menu > input").is_visible()
            assert page.get_by_role("option", name=re.compile("深度精读")).count() == 1
            assert page.get_by_role("button", name="管理技能").is_visible()
            assert page.locator(".pnx-chat-composer").evaluate("el => el.scrollWidth <= el.clientWidth")
            page.screenshot(path=output / f"chat-composer-{theme}-360.png")
            show("skills", theme)
            assert page.get_by_role("searchbox", name="搜索技能").is_visible()
            assert page.get_by_role("button", name="使用 快速了解").first.is_visible()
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
